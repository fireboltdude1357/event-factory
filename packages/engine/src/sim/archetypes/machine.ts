import { Tick } from "../../ids.js";
import type { Fault, FieldValue, MachineKind, OutSide, Recipe } from "../../pack/model.js";
import type { EventRecord, Parcel } from "../event-log.js";
import { matches, type Behaviour, type Intent, type TickContext } from "./index.js";

/** `partner` is a join's second half, which shares the slot's work, retries and fate. Null outside a join. */
type Backoff = { readonly phase: "backoff"; readonly parcel: Parcel; readonly partner: Parcel | null; readonly recipe: number; readonly attempt: number; readonly resumeAt: Tick };

/**
 * A worker slot moves through these states. The union is the retry state
 * machine; there is no `isRetrying` flag to get out of sync with `doneAt`.
 */
export type Slot =
  | { readonly phase: "idle" }
  | { readonly phase: "working"; readonly parcel: Parcel; readonly partner: Parcel | null; readonly recipe: number; readonly attempt: number; readonly doneAt: Tick }
  | Backoff
  /**
   * Outputs waiting for their sides: emits, a parcel bound for the DLQ port,
   * or both. Already-minted outputs are never re-minted. `then` is where the
   * slot goes once the outbox is empty: a pending retry, or idle.
   */
  | { readonly phase: "sending"; readonly outbox: readonly Outgoing[]; readonly then: Backoff | null };

interface Outgoing {
  readonly side: OutSide;
  readonly parcel: Parcel;
}

/** A join half waiting for its partner. `half` says which of the recipe's two types it is, and `on` is its join value. */
export interface Waiting {
  readonly parcel: Parcel;
  readonly recipe: number;
  readonly half: "consume" | "join";
  readonly on: FieldValue;
  /** The tick its window runs out, unless a partner arrived by then. */
  readonly expiresAt: Tick;
}

/** Two halves that met and wait for a free worker. `parcel` is the consumed half. */
export interface Pair {
  readonly parcel: Parcel;
  readonly partner: Parcel;
  readonly recipe: number;
}

/**
 * Join halves wait beside the slots, not in them, so a machine never refuses
 * a half. Every building has one input belt, and a half held in a slot would
 * fill the machine and refuse the partner it waits for.
 */
export interface MachineState {
  readonly slots: readonly Slot[];
  readonly window: readonly Waiting[];
  readonly paired: readonly Pair[];
  /** Expired halves on their way out of the expired port. */
  readonly outbox: readonly Outgoing[];
}

const idle: Slot = { phase: "idle" };

/** First recipe whose type and predicate match, or whose join takes this type, or none. Pure; shared with the inspector. */
export function matchRecipe(kind: MachineKind, event: EventRecord): Recipe | null {
  return kind.recipes.find((r) => (r.consume === event.type && matches(r.where, event)) || r.join?.type === event.type) ?? null;
}

export const machine: Behaviour<MachineKind, MachineState> = {
  init: (kind) => ({ slots: Array.from({ length: kind.workers }, () => idle), window: [], paired: [], outbox: [] }),

  accept: (kind, state, parcel, event, ctx) => {
    const recipe = matchRecipe(kind, event);
    // Refusing leaves the parcel at the belt head and blocks the line, which
    // is what an unhandled message type does to a strict consumer.
    if (recipe === null && kind.unmatched.kind === "refuse") return { kind: "refuse" };
    if (recipe === null && kind.unmatched.kind === "drop") return { kind: "discard", reason: "unmatched" };
    if (recipe !== null && recipe.join !== null) {
      const half: Waiting = {
        parcel,
        recipe: recipe.index,
        half: event.type === recipe.consume ? "consume" : "join",
        on: event.payload[recipe.join.on] ?? "",
        expiresAt: Tick(ctx.tick + recipe.join.within + 1),
      };
      return { kind: "take", state: { ...state, window: [...state.window, half] } };
    }
    const free = state.slots.findIndex((s) => s.phase === "idle");
    if (free < 0) return { kind: "refuse" };
    const slot: Slot =
      recipe !== null
        ? { phase: "working", parcel, partner: null, recipe: recipe.index, attempt: 1, doneAt: Tick(ctx.tick + recipe.ticks) }
        : { phase: "sending", outbox: kind.unmatched.kind === "route" ? [{ side: kind.unmatched.port.side, parcel }] : [], then: null };
    return { kind: "take", state: { ...state, slots: state.slots.map((s, i) => (i === free ? slot : s)) } };
  },

  tick: (kind, state, ctx, claim) => {
    const intents: Intent[] = [];
    let stalled = false;

    const send = (outbox: readonly Outgoing[]): readonly Outgoing[] => {
      const left = outbox.filter((o) => {
        if (!claim(o.side)) return true;
        intents.push({ kind: "send", parcel: o.parcel, side: o.side });
        return false;
      });
      if (left.length > 0) stalled = true;
      return left;
    };

    const flush = (outbox: readonly Outgoing[], then: Backoff | null): Slot => {
      const left = send(outbox);
      return left.length > 0 ? { phase: "sending", outbox: left, then } : (then ?? idle);
    };

    // An exhausted pair disposes of both halves.
    const exhaust = (parcels: readonly Parcel[], outbox: readonly Outgoing[]): Slot => {
      const exhausted = kind.failures.exhausted;
      if (exhausted.kind === "drop") {
        for (const parcel of parcels) intents.push({ kind: "drop", parcel, reason: "exhausted" });
        return flush(outbox, null);
      }
      return flush([...outbox, ...parcels.map((parcel) => ({ side: exhausted.port.side, parcel }))], null);
    };

    const complete = (slot: Extract<Slot, { phase: "working" }>): Slot => {
      const event = ctx.log.get(slot.parcel.event);
      const joined = slot.partner === null ? null : ctx.log.get(slot.partner.event);
      const recipe = kind.recipes[slot.recipe];
      if (recipe === undefined) return idle;
      const parcels = slot.partner === null ? [slot.parcel] : [slot.parcel, slot.partner];
      // Before any fault roll. A schema failure can never succeed, so it skips
      // retries, mints nothing, and is not a fault a breaker counts (D9).
      const missing = missingField(recipe, event, joined);
      if (missing !== null) {
        intents.push({ kind: "fail", parcel: slot.parcel, partner: slot.partner, attempt: slot.attempt, cause: { reason: "schema", timing: "beforeEffect", field: missing } });
        return exhaust(parcels, []);
      }
      const fault = faultFor(kind, event, slot.attempt, ctx);
      if (fault === null) {
        if (!recipe.emit.some((e) => e.kind === "forward")) for (const parcel of parcels) intents.push({ kind: "consume", parcel });
        return flush(outputs(kind, recipe, slot.parcel, event, joined, ctx, true), null);
      }

      intents.push({ kind: "fail", parcel: slot.parcel, partner: slot.partner, attempt: slot.attempt, cause: { reason: "fault", timing: fault.timing } });
      // After the effect, the outputs already happened. The retry will make them
      // again: new event ids, same idempotency keys.
      const outbox = fault.timing === "afterEffect" ? outputs(kind, recipe, slot.parcel, event, joined, ctx, false) : [];
      if (slot.attempt < kind.failures.maxAttempts) {
        const resumeAt = Tick(ctx.tick + delay(kind, slot.attempt));
        intents.push({ kind: "retry", parcel: slot.parcel, partner: slot.partner, attempt: slot.attempt + 1, at: resumeAt });
        return flush(outbox, { phase: "backoff", parcel: slot.parcel, partner: slot.partner, recipe: slot.recipe, attempt: slot.attempt + 1, resumeAt });
      }
      return exhaust(parcels, outbox);
    };

    // Halves meet before windows close, so a partner that arrived on a window's last tick still pairs.
    // Each half pairs with the oldest waiting half of the other type with the same join value,
    // found through queues keyed by recipe and half, then by value, so a large window costs one pass.
    const queues = new Map<string, Map<FieldValue, Waiting[]>>();
    const queue = (recipe: number, half: Waiting["half"]) => {
      const key = `${recipe}:${half}`;
      const byValue = queues.get(key) ?? new Map<FieldValue, Waiting[]>();
      queues.set(key, byValue);
      return byValue;
    };
    const met = new Set<Waiting>();
    const paired: Pair[] = [...state.paired];
    for (const half of state.window) {
      const other = queue(half.recipe, half.half === "consume" ? "join" : "consume").get(half.on)?.shift();
      if (other === undefined) {
        const mine = queue(half.recipe, half.half);
        const waiting = mine.get(half.on);
        if (waiting === undefined) mine.set(half.on, [half]);
        else waiting.push(half);
        continue;
      }
      met.add(half).add(other);
      const [consumed, partner] = half.half === "consume" ? [half, other] : [other, half];
      paired.push({ parcel: consumed.parcel, partner: partner.parcel, recipe: half.recipe });
      intents.push({ kind: "joined", parcel: consumed.parcel, partner: partner.parcel });
    }
    const expired: Outgoing[] = [];
    const window = state.window.filter((w) => {
      if (met.has(w)) return false;
      if (ctx.tick < w.expiresAt) return true;
      intents.push({ kind: "expired", parcel: w.parcel });
      const disposal = kind.recipes[w.recipe]?.join?.expired;
      if (disposal?.kind === "route") expired.push({ side: disposal.port.side, parcel: w.parcel });
      else intents.push({ kind: "drop", parcel: w.parcel, reason: "expired" });
      return false;
    });

    // The slot stays occupied during backoff. Retries cost throughput, on purpose.
    const worked = state.slots.map((slot): Slot => {
      switch (slot.phase) {
        case "idle":
          return slot;
        case "working":
          return ctx.tick >= slot.doneAt ? complete(slot) : slot;
        case "backoff": {
          if (ctx.tick < slot.resumeAt) return slot;
          const ticks = kind.recipes[slot.recipe]?.ticks ?? 0;
          return { phase: "working", parcel: slot.parcel, partner: slot.partner, recipe: slot.recipe, attempt: slot.attempt, doneAt: Tick(ctx.tick + ticks) };
        }
        case "sending":
          return flush(slot.outbox, slot.then);
      }
    });
    const outbox = send([...state.outbox, ...expired]);

    // A pair's clock stopped when it met. Now it waits for a worker, oldest first.
    let started = 0;
    const slots = worked.map((slot): Slot => {
      const pair = paired[started];
      if (slot.phase !== "idle" || pair === undefined) return slot;
      started++;
      const ticks = kind.recipes[pair.recipe]?.ticks ?? 0;
      return { phase: "working", parcel: pair.parcel, partner: pair.partner, recipe: pair.recipe, attempt: 1, doneAt: Tick(ctx.tick + ticks) };
    });
    return { state: { slots, window, paired: paired.slice(started), outbox }, intents, stalled };
  },

  holding: (state) => [
    ...state.slots.flatMap((slot) => {
      switch (slot.phase) {
        case "idle":
          return [];
        case "working":
        case "backoff":
          return slot.partner === null ? [slot.parcel] : [slot.parcel, slot.partner];
        case "sending": {
          const then = slot.then === null ? [] : slot.then.partner === null ? [slot.then.parcel] : [slot.then.parcel, slot.then.partner];
          return [...slot.outbox.map((o) => o.parcel), ...then];
        }
      }
    }),
    ...state.window.map((w) => w.parcel),
    ...state.paired.flatMap((p) => [p.parcel, p.partner]),
    ...state.outbox.map((o) => o.parcel),
  ],
  done: () => true,
};

function delay(kind: MachineKind, attempt: number): number {
  const { backoff } = kind.failures;
  return backoff.kind === "fixed" ? backoff.ticks : backoff.ticks * 2 ** (attempt - 1);
}

/**
 * The first field a recipe copies that neither the event nor a join's partner
 * has, or null. A payload holds exactly its own version's fields, and a join
 * copies from the partner what the consumed event lacks.
 */
function missingField(recipe: Recipe, event: EventRecord, joined: EventRecord | null): string | null {
  for (const emit of recipe.emit) {
    if (emit.kind !== "produce") continue;
    for (const field of emit.copy) if (copySource(field, event, joined) === null) return field;
  }
  return null;
}

/** The payload a copied field comes from: the consumed event's own field first, then the partner's. Own fields only, so `constructor` is never inherited. */
function copySource(field: string, event: EventRecord, joined: EventRecord | null): EventRecord["payload"] | null {
  if (Object.hasOwn(event.payload, field)) return event.payload;
  return joined !== null && Object.hasOwn(joined.payload, field) ? joined.payload : null;
}

/** The first scenario fault that applies to this attempt. Rolls hash the event's key, never its position. */
function faultFor(kind: MachineKind, event: EventRecord, attempt: number, ctx: TickContext): Fault | null {
  for (const [index, fault] of ctx.scenario.faults.entries()) {
    if (!fault.kinds.has(kind.id) || (fault.event !== "any" && fault.event !== event.type) || !matches(fault.where, event)) continue;
    if (ctx.roll("fault", index, event.idempotencyKey, attempt) < fault.chance) return fault;
  }
  return null;
}

/**
 * The recipe's emits as parcels. On success the input parcel itself goes out
 * on the first forward. After an afterEffect fault the input stays for the
 * retry, so every forward is a fresh copy. A join copies each field from the
 * consumed event, or from `joined` when the consumed event lacks it.
 */
function outputs(kind: MachineKind, recipe: Recipe, input: Parcel, event: EventRecord, joined: EventRecord | null, ctx: TickContext, reuseInput: boolean): Outgoing[] {
  let inputUsed = !reuseInput;
  return recipe.emit.map((emit, index): Outgoing => {
    if (emit.kind === "forward") {
      const parcel = inputUsed ? ctx.copy(event.id, reuseInput ? "fanout" : "duplicate") : input;
      inputUsed = true;
      return { side: emit.port.side, parcel };
    }
    const payload = { ...Object.fromEntries(emit.copy.map((f) => [f, copySource(f, event, joined)?.[f] ?? ""])), ...emit.set };
    const version = ctx.pack.events.get(emit.type)?.version ?? 1;
    const origin = { kind: "caused", by: event.id, ...(joined === null ? {} : { joined: joined.id }), machineKind: kind.id, recipe: recipe.index, emit: index } as const;
    const parcel = ctx.mint({ type: emit.type, version, payload, origin });
    return { side: emit.port.side, parcel };
  });
}
