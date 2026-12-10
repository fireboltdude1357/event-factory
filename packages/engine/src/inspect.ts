// Docs and live facts for anything the player clicks. Docs text comes only
// from the pack, so a ported game documents the company's real system.

import type { EntityId, EventId, EventTypeId, KindId } from "./ids.js";
import type { BrokerKind, EventType, Kind, Point } from "./pack/model.js";
import { broker, partitionOwners } from "./sim/archetypes/broker.js";
import type { EntityState } from "./sim/archetypes/index.js";
import type { BreakerState } from "./sim/archetypes/machine.js";
import type { EventRecord } from "./sim/event-log.js";
import { trace, type SimView, type Trace } from "./sim/sim.js";
import { cellOf, sideDirection } from "./sim/world.js";

export type InspectTarget =
  | { readonly kind: "cell"; readonly at: Point } //       whatever is there: building, belt, parcel
  | { readonly kind: "entity"; readonly entity: EntityId }
  | { readonly kind: "event"; readonly event: EventId }
  | { readonly kind: "kind"; readonly id: KindId } //      palette tooltip
  | { readonly kind: "eventType"; readonly id: EventTypeId };

export type Fact =
  | { readonly kind: "text"; readonly label: string; readonly value: string }
  | { readonly kind: "count"; readonly label: string; readonly value: number }
  | { readonly kind: "event"; readonly label: string; readonly event: EventId } //  clickable
  /** The event type at the version one event was stamped with. Clickable: it opens the type's fields and versions. */
  | { readonly kind: "eventType"; readonly label: string; readonly id: EventTypeId; readonly version: number }
  | { readonly kind: "payload"; readonly fields: readonly { readonly name: string; readonly value: string }[] }
  /** Schema history, oldest first. The last entry is the current version. `added` and `dropped` compare with the version before. */
  | { readonly kind: "versions"; readonly versions: readonly VersionDiff[] };

export interface VersionDiff {
  readonly version: number;
  readonly fields: readonly string[];
  readonly added: readonly string[];
  readonly dropped: readonly string[];
}

export interface Inspection {
  readonly title: string;
  /** Markdown from the pack. */
  readonly doc: string;
  /** e.g. "Handler", "Queue", "Topic", "Dead-letter queue": the engine's name for the archetype config. */
  readonly role: string;
  readonly facts: readonly Fact[];
  /** Present when the target is an event, or a cell holding one. */
  readonly trace: Trace | null;
}

/** What a kind does, one step finer than its archetype. The map draws a building from this. */
export type BuildingShape = "producer" | "queue" | "topic" | "partitioned" | "handler" | "router" | "external" | "deadLetter";

const brokerShapes: Readonly<Record<BrokerKind["delivery"], BuildingShape>> = { competing: "queue", fanout: "topic", partitioned: "partitioned" };

/** Derived, never declared, so the shape always matches what the kind does. */
export function shapeOf(kind: Kind): BuildingShape {
  switch (kind.archetype) {
    case "source":
      return "producer";
    case "broker":
      return brokerShapes[kind.delivery];
    case "machine":
      return kind.recipes.length > 0 && kind.recipes.every((r) => r.ticks === 0 && r.emit.every((e) => e.kind === "forward")) ? "router" : "handler";
    case "sink":
      return kind.role.kind === "deadLetter" ? "deadLetter" : "external";
  }
}

const roleNames: Readonly<Record<BuildingShape, string>> = {
  producer: "Producer",
  queue: "Queue",
  topic: "Topic",
  partitioned: "Partitioned queue",
  handler: "Handler",
  router: "Router",
  external: "External system",
  deadLetter: "Dead-letter queue",
};

export const roleOf = (kind: Kind): string => roleNames[shapeOf(kind)];

/** A probability in whole percent that never rounds a possible outcome to 0% or a possible miss to 100%. */
function percent(p: number): string {
  const rounded = Math.round(p * 100);
  return rounded === 0 && p > 0 ? "<1%" : rounded === 100 && p < 1 ? ">99%" : `${rounded}%`;
}

function kindFacts(kind: Kind): Fact[] {
  switch (kind.archetype) {
    case "source":
      return kind.emits.map((s) => ({
        kind: "text",
        label: "Publishes",
        value: `${s.type} every ${s.every} ticks${s.count === "endless" ? "" : `, ${s.count} total`}${s.duplicateChance > 0 ? `, ${percent(s.duplicateChance)} sent twice` : ""}`,
      }));
    case "broker":
      return [
        { kind: "text", label: "Delivery", value: deliveryText[kind.delivery] },
        ...(kind.delivery === "partitioned" ? [{ kind: "count" as const, label: "Partitions", value: kind.partitions }] : []),
        { kind: "count", label: kind.delivery === "partitioned" ? "Capacity (shared)" : "Capacity", value: kind.capacity },
        { kind: "text", label: "When full", value: kind.whenFull === "block" ? "pushes back" : "drops" },
      ];
    case "machine":
      return [
        ...kind.recipes.map((r): Fact => {
          const emits = r.emit.map((e) => (e.kind === "forward" ? `forwards to ${e.port.id}` : `produces ${e.type} on ${e.port.id}`)).join(", ") + ` (${r.ticks} ticks)`;
          if (r.join === null) return { kind: "text", label: `Consumes ${r.consume}`, value: emits };
          const expired = r.join.expired.kind === "drop" ? "drops" : `sends to ${r.join.expired.port.id}`;
          return {
            kind: "text",
            label: `Consumes ${r.consume}`,
            value: `joins ${r.join.type} on ${r.join.on} within ${r.join.within} ticks, ${emits}. It ${expired} a half left unpaired.`,
          };
        }),
        { kind: "count", label: "Workers", value: kind.workers },
        { kind: "count", label: "Max attempts", value: kind.failures.maxAttempts },
        { kind: "text", label: "When retries run out", value: kind.failures.exhausted.kind === "drop" ? "drops the event" : `sends it to ${kind.failures.exhausted.port.id}` },
        ...(kind.failures.breaker === null
          ? []
          : [
              {
                kind: "text" as const,
                label: "Circuit breaker",
                value: `opens after ${kind.failures.breaker.opensAfter} failures in a row, then tries one probe every ${kind.failures.breaker.cooldown} ticks until one succeeds`,
              },
            ]),
      ];
    case "sink":
      return [
        { kind: "text", label: "Accepts", value: kind.accepts === "all" ? "everything" : [...kind.accepts].join(", ") },
        ...(kind.role.kind === "external" ? [{ kind: "text" as const, label: "Dedupe", value: kind.role.dedupe === "idempotencyKey" ? "by idempotency key" : "none" }] : []),
        { kind: "count", label: "Ticks per event", value: kind.ticksPerEvent },
      ];
  }
}

const deliveryText: Readonly<Record<BrokerKind["delivery"], string>> = {
  competing: "each event to one consumer",
  fanout: "each event to every linked consumer",
  partitioned: "each partition to one consumer, in order",
};

/** Which linked consumer owns which partitions, by the direction it sits in. */
function ownershipFacts(sim: SimView, entity: EntityId, partitions: number): Fact[] {
  const linked = sim.layout.topology.linkedSides.get(entity) ?? [];
  const facing = sim.layout.placements.get(entity)?.facing;
  if (linked.length === 0 || facing === undefined) return [{ kind: "text", label: "Consumers", value: "none linked: holding events" }];
  const owners = partitionOwners(partitions, linked);
  return linked.map((side): Fact => {
    const owned = owners.flatMap((owner, p) => (owner === side ? [p] : []));
    return {
      kind: "text",
      label: `Consumer (${sideDirection(facing, side)})`,
      value: owned.length === 0 ? "idle: more consumers than partitions" : `partition${owned.length > 1 ? "s" : ""} ${owned.join(", ")}`,
    };
  });
}

function liveFacts(sim: SimView, entity: EntityId, kind: Kind, state: EntityState): Fact[] {
  const facts: Fact[] = [];
  if (sim.stalled.has(entity)) facts.push({ kind: "text", label: "Status", value: "stalled: cannot hand off" });
  switch (state.archetype) {
    case "source":
      facts.push({ kind: "count", label: "Published", value: state.state.streams.reduce((n, s) => n + s.sent, 0) });
      break;
    case "broker":
      facts.push({ kind: "count", label: "Buffered", value: broker.holding(state.state).length });
      if (state.state.delivery === "partitioned") facts.push(...ownershipFacts(sim, entity, state.state.partitions));
      break;
    case "machine": {
      if (kind.archetype === "machine" && kind.failures.breaker !== null) facts.push(breakerFact(state.state.breaker, kind.failures.breaker.opensAfter));
      state.state.slots.forEach((slot, i) => {
        if (slot.phase === "idle") return;
        const worker = `Worker ${i + 1}`;
        const sending = slot.phase === "sending" ? slot.outbox[0] : undefined;
        if (sending !== undefined) facts.push({ kind: "event", label: `${worker}: sending`, event: sending.parcel.event });
        // A sending slot can still hold the inputs of the retry it goes to next.
        const held = slot.phase === "sending" ? slot.then : slot;
        if (held === null) return;
        // "held" and "probing" name what the breaker does with the slot; the Breaker row says why.
        const probing = state.state.breaker.state === "halfOpen" && state.state.breaker.probe === i && slot.phase === "working";
        const phase = probing ? "probing" : slot.phase === "backoff" && slot.held ? "held" : slot.phase;
        const label = slot.phase === "sending" ? `held for attempt ${held.attempt}` : `${phase} (attempt ${held.attempt})`;
        facts.push({ kind: "event", label: `${worker}: ${label}`, event: held.parcel.event });
        if (held.partner !== null) facts.push({ kind: "event", label: `${worker}: joined with`, event: held.partner.event });
      });
      for (const pair of state.state.paired) {
        facts.push({ kind: "event", label: "Paired, waiting for a worker", event: pair.parcel.event });
        facts.push({ kind: "event", label: "Paired with", event: pair.partner.event });
      }
      for (const half of state.state.window) facts.push({ kind: "event", label: `Waiting until t${half.expiresAt - 1}`, event: half.parcel.event });
      for (const half of state.state.outbox) facts.push({ kind: "event", label: "Expired, waiting to send", event: half.parcel.event });
      break;
    }
    case "sink":
      if (state.state.current !== null) facts.push({ kind: "event", label: "Applying", event: state.state.current.event });
      facts.push({ kind: "count", label: "Keys seen", value: state.state.seen.size });
      state.state.kept.slice(-5).forEach((p) => facts.push({ kind: "event", label: "Parked", event: p.event }));
      break;
  }
  return facts;
}

function breakerFact(breaker: BreakerState, opensAfter: number): Fact {
  switch (breaker.state) {
    case "closed":
      return { kind: "text", label: "Breaker", value: `closed, ${breaker.failures} of ${opensAfter} failures in a row` };
    case "open":
      return { kind: "text", label: "Breaker", value: `open: refusing work until t${breaker.until}` };
    case "halfOpen":
      return { kind: "text", label: "Breaker", value: breaker.probe === null ? "half-open: the next job is its probe" : "half-open: one probe running, the rest wait" };
  }
}

/** Every declared version with its diff from the one before, or nothing for an event with a single field set. */
function versionFacts(type: EventType): Fact[] {
  const sets = [...type.versions];
  if (sets.length < 2) return [];
  const versions = sets.map(([version, fields], i): VersionDiff => {
    const before = sets[i - 1]?.[1];
    const names = [...fields.keys()];
    return {
      version,
      fields: names,
      added: before === undefined ? [] : names.filter((f) => !before.has(f)),
      dropped: before === undefined ? [] : [...before.keys()].filter((f) => !fields.has(f)),
    };
  });
  return [{ kind: "versions", versions }];
}

function eventInspection(sim: SimView, record: EventRecord): Inspection {
  const type = sim.pack.events.get(record.type);
  const t = trace(sim, record.id);
  return {
    title: `${record.type} v${record.version}`,
    doc: type?.doc ?? "",
    role: "Event",
    facts: [
      { kind: "payload", fields: Object.entries(record.payload).map(([name, value]) => ({ name, value: String(value) })) },
      { kind: "eventType", label: "Schema", id: record.type, version: record.version },
      { kind: "text", label: "Idempotency key", value: record.idempotencyKey },
      { kind: "event", label: "Correlation (root)", event: record.correlation },
      ...(record.origin.kind === "caused" && record.origin.joined !== undefined ? [{ kind: "event" as const, label: "Joined with", event: record.origin.joined }] : []),
      { kind: "text", label: "Produced by", value: sim.labelOf(record.producer) },
      { kind: "count", label: "Created at tick", value: record.createdAt },
    ],
    trace: t,
  };
}

export function inspect(sim: SimView, target: InspectTarget): Inspection | null {
  switch (target.kind) {
    case "kind": {
      const kind = sim.pack.kinds.get(target.id);
      return kind === undefined ? null : { title: kind.title, doc: kind.doc, role: roleOf(kind), facts: kindFacts(kind), trace: null };
    }
    case "eventType": {
      const type = sim.pack.events.get(target.id);
      if (type === undefined) return null;
      const fields = [...type.fields].map(([name, t]): Fact => ({ kind: "text", label: name, value: typeof t === "string" ? t : t.join(" | ") }));
      const key: Fact[] = type.key.length > 0 ? [{ kind: "text", label: "Business key", value: type.key.join(", ") }] : [];
      const partitionKey: Fact[] = type.partitionKey === null ? [] : [{ kind: "text", label: "Partition key", value: type.partitionKey }];
      return { title: type.id, doc: type.doc, role: "Event type", facts: [...fields, ...key, ...partitionKey, ...versionFacts(type)], trace: null };
    }
    case "event":
      return target.event >= 0 && target.event < sim.log.size ? eventInspection(sim, sim.log.get(target.event)) : null;
    case "entity": {
      const placed = sim.layout.placements.get(target.entity);
      if (placed === undefined) return null;
      if (placed.build.kind === "belt") return beltInspection(sim, cellOf(sim.scenario, placed.at));
      const kind = sim.pack.kinds.get(placed.build.id);
      const state = sim.entities.get(target.entity);
      if (kind === undefined || state === undefined) return null;
      return { title: kind.title, doc: kind.doc, role: roleOf(kind), facts: [...liveFacts(sim, target.entity, kind, state), ...kindFacts(kind)], trace: null };
    }
    case "cell": {
      const { x, y } = target.at;
      if (x < 0 || y < 0 || x >= sim.scenario.width || y >= sim.scenario.height) return null;
      const entity = sim.layout.byCell.get(cellOf(sim.scenario, target.at));
      return entity === undefined ? null : inspect(sim, { kind: "entity", entity });
    }
  }
}

/** A belt shows the event on it, if any; otherwise the pack's belt doc. */
function beltInspection(sim: SimView, cell: number): Inspection {
  const slot = sim.belts[cell];
  if (slot?.kind === "full") {
    const inspection = eventInspection(sim, sim.log.get(slot.parcel.event));
    return sim.duplicates.has(slot.parcel.id) ? { ...inspection, facts: [{ kind: "text", label: "Delivery", value: "redelivery of an earlier copy" }, ...inspection.facts] } : inspection;
  }
  return { title: sim.pack.belt.title, doc: sim.pack.belt.doc, role: "Channel", facts: [{ kind: "count", label: "Ticks per tile", value: sim.pack.belt.ticksPerTile }], trace: null };
}
