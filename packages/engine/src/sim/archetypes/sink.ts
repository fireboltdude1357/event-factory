import { Tick, type EntityId, type IdempotencyKey } from "../../ids.js";
import type { SinkKind } from "../../pack/model.js";
import type { EventRecord, Parcel } from "../event-log.js";
import type { Behaviour, Intent, TickContext } from "./index.js";

export interface SinkState {
  readonly busyUntil: Tick;
  /** Every sink remembers keys, even with dedupe "none", so it can label a duplicate as applied. */
  readonly seen: ReadonlySet<IdempotencyKey>;
  /** Highest root seq seen per source entity, for outOfOrder. */
  readonly lastSeq: ReadonlyMap<EntityId, number>;
  /** Highest root seq seen per source entity and order key (`${source}:${orderKey}`), for keyOutOfOrder. */
  readonly lastKeySeq: ReadonlyMap<string, number>;
  /** The parcel being applied. */
  readonly current: Parcel | null;
  /** deadLetter sinks keep what they took so the inspector can list it. */
  readonly kept: readonly Parcel[];
}

export const sink: Behaviour<SinkKind, SinkState> = {
  init: () => ({ busyUntil: Tick(0), seen: new Set(), lastSeq: new Map(), lastKeySeq: new Map(), current: null, kept: [] }),

  // Refusing a wrong type blocks the belt. Sinks never drop.
  accept: (kind, state, parcel, event, ctx) =>
    state.current !== null || (kind.accepts !== "all" && !kind.accepts.has(event.type))
      ? { kind: "refuse" }
      : { kind: "take", state: { ...state, current: parcel, busyUntil: Tick(ctx.tick + kind.ticksPerEvent) } },

  tick: (kind, state, ctx) => {
    const parcel = state.current;
    if (parcel === null || ctx.tick < state.busyUntil) return { state, intents: [], stalled: false };
    const done = { ...state, current: null };
    if (kind.role.kind === "deadLetter") {
      return { state: { ...done, kept: [...state.kept, parcel] }, intents: [{ kind: "deliver", parcel, outcome: "deadLettered" }], stalled: false };
    }

    const event = ctx.log.get(parcel.event);
    const key = event.idempotencyKey;
    const intents: Intent[] = [];
    const seen = state.seen.has(key);
    const outcome = !seen ? "delivered" : kind.role.dedupe === "idempotencyKey" ? "duplicateIgnored" : "duplicateApplied";
    intents.push({ kind: "deliver", parcel, outcome });

    // Order is checked on the root of the event's chain, against two
    // watermarks: one per source entity, and one per source entity and
    // partition key value. An ignored duplicate applies nothing, so neither
    // reads it.
    let { lastSeq, lastKeySeq } = state;
    const root = ctx.log.get(event.correlation);
    if (outcome !== "duplicateIgnored" && root.origin.kind === "root") {
      const { source, seq } = root.origin;
      const watch = <K>(marks: ReadonlyMap<K, number>, group: K, per: "source" | "partitionKey"): ReadonlyMap<K, number> => {
        const last = marks.get(group);
        if (last !== undefined && seq < last) intents.push({ kind: "outOfOrder", per, parcel, expectedAfter: last, seq });
        return last === undefined || seq > last ? new Map(marks).set(group, seq) : marks;
      };
      lastSeq = watch(lastSeq, source, "source");
      lastKeySeq = watch(lastKeySeq, `${source}:${orderKey(event, ctx)}`, "partitionKey");
    }
    return { state: { ...done, seen: seen ? state.seen : new Set(state.seen).add(key), lastSeq, lastKeySeq }, intents, stalled: false };
  },

  holding: (state) => (state.current === null ? [] : [state.current]),
  done: () => true,
};

/**
 * The JSON of the partition key value nearest the event on its causal chain:
 * its own type's, else its cause's, up to the root. Empty when no event on the
 * chain has one. So an unkeyed event produced after a partitioned broker is
 * checked by the key the broker routed its cause by, and a type that declares
 * its own partition key is checked by that one.
 */
function orderKey(event: EventRecord, ctx: TickContext): string {
  for (let at: EventRecord | null = event; at !== null; at = at.origin.kind === "caused" ? ctx.log.get(at.origin.by) : null) {
    const field = ctx.pack.events.get(at.type)?.partitionKey ?? null;
    if (field !== null) return JSON.stringify(at.payload[field] ?? null);
  }
  return "";
}
