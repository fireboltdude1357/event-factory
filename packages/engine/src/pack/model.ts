// The resolved pack the engine trusts. Only pack/load.ts builds these.
// Every reference is resolved: ports are already sides, event types and
// kinds are branded ids that exist, predicates are tagged unions.

import type { EventTypeId, KindId, PortId, ScenarioId } from "../ids.js";
import type { Facing, FieldType, OutSide } from "./authoring.js";
import type { HintTag } from "../sim/telemetry.js";

export type { Facing, OutSide, Side } from "./authoring.js";

export type FieldValue = string | number | boolean;
export type Payload = Readonly<Record<string, FieldValue>>;

export type Fields = ReadonlyMap<string, FieldType>;

export interface EventType {
  readonly id: EventTypeId;
  readonly doc: string;
  /** The current version, which producers stamp. `fields` is its field set. */
  readonly version: number;
  readonly fields: Fields;
  /** Every declared field set by version, ascending, ending with the current one. */
  readonly versions: ReadonlyMap<number, Fields>;
  /** Every field any version declares, with its one type. `copy` and `where` are checked against these. */
  readonly anyVersionFields: Fields;
  /** Business key fields. Empty means the key is derived from causation. */
  readonly key: readonly string[];
  /** The field whose order matters, or null. A partitioned broker hashes it; without it the broker hashes the idempotency key. */
  readonly partitionKey: string | null;
  readonly color: `#${string}`;
}

/** The field set of one version. A version with no field set of its own is only a tag and carries the current fields. */
export const fieldsAt = (type: EventType, version: number): Fields => type.versions.get(version) ?? type.fields;

export type Predicate =
  | { readonly kind: "is"; readonly field: string; readonly value: FieldValue }
  | { readonly kind: "oneOf"; readonly field: string; readonly values: readonly FieldValue[] }
  | { readonly kind: "range"; readonly field: string; readonly above?: number; readonly below?: number }
  | { readonly kind: "version"; readonly version: number }
  | { readonly kind: "all"; readonly of: readonly Predicate[] }
  | { readonly kind: "any"; readonly of: readonly Predicate[] }
  | { readonly kind: "not"; readonly of: Predicate };

/** An output port, kept by name for the inspector and by side for the sim. */
export interface Port {
  readonly id: PortId;
  readonly side: OutSide;
}

export type Disposal = { readonly kind: "drop" } | { readonly kind: "route"; readonly port: Port };

export type Emit =
  | { readonly kind: "forward"; readonly port: Port }
  | {
      readonly kind: "produce";
      readonly port: Port;
      readonly type: EventTypeId;
      readonly copy: readonly string[];
      readonly set: Payload;
    };

/**
 * A windowed join: each consumed event waits for an event of `type` with the
 * same `on` value, for at most `within` ticks. A half whose window runs out
 * leaves through `expired`.
 */
export interface Join {
  readonly type: EventTypeId;
  readonly on: string;
  readonly within: number;
  readonly expired: Disposal;
}

/** `index` is stable within its kind and feeds idempotency keys. A join recipe has no `where` and only produces. */
export interface Recipe {
  readonly index: number;
  readonly consume: EventTypeId;
  readonly where: Predicate | null;
  readonly join: Join | null;
  readonly ticks: number;
  readonly emit: readonly Emit[];
}

interface KindBase {
  readonly id: KindId;
  readonly title: string;
  readonly doc: string;
  readonly glyph: string;
  /** The pack's accent for this kind, or null to let the game pick one from what the kind does. */
  readonly color: `#${string}` | null;
}

export interface SourceKind extends KindBase {
  readonly archetype: "source";
  readonly emits: readonly {
    readonly type: EventTypeId;
    readonly every: number;
    readonly count: number | "endless";
    readonly payloads: readonly { readonly weight: number; readonly values: Readonly<Record<string, FieldValue | { readonly seq: string }>>; readonly version: number }[];
    readonly duplicateChance: number;
  }[];
  readonly whenBlocked: "wait" | "drop";
}

/** A partitioned broker's `capacity` is one buffer shared by its partitions. */
export type BrokerKind = KindBase & {
  readonly archetype: "broker";
  readonly capacity: number;
  readonly whenFull: "block" | "drop";
} & ({ readonly delivery: "competing" | "fanout" } | { readonly delivery: "partitioned"; readonly partitions: number });

export interface MachineKind extends KindBase {
  readonly archetype: "machine";
  readonly ports: readonly Port[];
  readonly workers: number;
  readonly recipes: readonly Recipe[];
  readonly unmatched: { readonly kind: "refuse" } | Disposal;
  readonly failures: {
    readonly maxAttempts: number;
    readonly backoff: { readonly kind: "fixed" | "doubling"; readonly ticks: number };
    readonly exhausted: Disposal;
    /** Stops calling a failing downstream. Null means the machine keeps trying every parcel. */
    readonly breaker: Breaker | null;
  };
}

/**
 * Opens after `opensAfter` fault failures in a row, refuses work for
 * `cooldown` ticks, then lets one probe through. `opensAfter < maxAttempts`,
 * so an event whose attempts fail in a row opens it with attempts to spare.
 * The count is the machine's, not the event's: with several workers another
 * event's success can reset it between one event's failures, so the failure
 * that opens the breaker can be its event's last. Then another held retry, or
 * the next event a recipe takes, is the probe.
 */
export interface Breaker {
  readonly opensAfter: number;
  readonly cooldown: number;
}

export interface SinkKind extends KindBase {
  readonly archetype: "sink";
  readonly accepts: ReadonlySet<EventTypeId> | "all";
  readonly ticksPerEvent: number;
  readonly role:
    | { readonly kind: "external"; readonly dedupe: "none" | "idempotencyKey" }
    | { readonly kind: "deadLetter" };
}

export type Kind = SourceKind | BrokerKind | MachineKind | SinkKind;

export interface Belt {
  readonly title: string;
  readonly doc: string;
  readonly ticksPerTile: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type Placeable = { readonly kind: "belt" } | { readonly kind: "building"; readonly id: KindId };

export interface Placement {
  readonly at: Point;
  readonly facing: Facing;
  readonly build: Placeable;
  readonly locked: boolean;
}

/**
 * Buildings of one kind that count against the budget: every unlocked one,
 * whether the map put it there with `locked: false` or the player placed it.
 * The loader checks overlays with this and the engine checks place commands
 * with it, so the two cannot disagree.
 */
export function countPlaced(placements: Iterable<Placement>, kind: KindId): number {
  let n = 0;
  for (const p of placements) if (!p.locked && p.build.kind === "building" && p.build.id === kind) n++;
  return n;
}

export type Terrain = "floor" | "wall";

export interface Fault {
  readonly kinds: ReadonlySet<KindId>;
  readonly event: EventTypeId | "any";
  readonly where: Predicate | null;
  readonly chance: number;
  readonly timing: "beforeEffect" | "afterEffect";
  /**
   * An outage: the fault applies only to attempts that finish at a tick `t`
   * with `from <= t < until`. Null means always. The window is scheduled by
   * tick, so which events fall inside it depends on the layout (ADR 0003).
   */
  readonly during: { readonly from: number; readonly until: number } | null;
}

export type Goal = { readonly deliver: number; readonly type: EventTypeId | "any"; readonly at: KindId | "anyExternal" };

export type Constraint =
  | { readonly kind: "noLoss" }
  | { readonly kind: "noDuplicateEffects" }
  | { readonly kind: "maxDeadLettered"; readonly n: number }
  | { readonly kind: "maxLatency"; readonly ticks: number; readonly type: EventTypeId | "any" }
  | { readonly kind: "inOrder"; readonly at: KindId | "anyExternal"; readonly per: "source" | "partitionKey" };

export interface Hint {
  readonly text: string;
  readonly when:
    | { readonly kind: "telemetry"; readonly on: HintTag; readonly kindId: KindId | "any" }
    | { readonly kind: "tick"; readonly tick: number };
}

/**
 * Traffic spikes, scheduled by tick like an outage window. Spike k (from 0)
 * starts at tick `every * (k + 1)` and lasts `length` ticks. During it every
 * source emits `factor + k * growth` times as often. `length < every`, so
 * spikes never touch.
 */
export interface Traffic {
  readonly every: number;
  readonly length: number;
  readonly factor: number;
  readonly growth: number;
}

/** The spike running at `tick` and how many times as often sources emit in it, or null between spikes. Pure in the tick. */
export function spikeAt(traffic: Traffic | null, tick: number): { readonly index: number; readonly factor: number } | null {
  if (traffic === null || tick < traffic.every) return null;
  const index = Math.floor(tick / traffic.every) - 1;
  if (tick - traffic.every * (index + 1) >= traffic.length) return null;
  return { index, factor: traffic.factor + index * traffic.growth };
}

/**
 * The most times a stream can come due in one tick. Past one a tick the extra events drop or wait anyway, and the cap
 * keeps a huge factor, or one that growth has raised over a long endless run, from minting without end in one tick.
 */
export const maxDuePerTick = 16;

/** Ticks, possibly fractional, from an emission at `tick` to the stream's next one, for a stream that emits every `every` ticks. */
export function emitInterval(traffic: Traffic | null, every: number, tick: number): number {
  const spike = spikeAt(traffic, tick);
  return spike === null ? every : Math.max(every / spike.factor, 1 / maxDuePerTick);
}

export interface Scenario {
  readonly id: ScenarioId;
  readonly title: string;
  readonly brief: string;
  /** Shown when the level is won, or null. */
  readonly debrief: string | null;
  readonly seed: number;
  readonly maxTicks: number;
  readonly width: number;
  readonly height: number;
  /** Row-major, length width * height. */
  readonly terrain: readonly Terrain[];
  readonly preplaced: readonly Placement[];
  readonly unlocked: ReadonlySet<KindId | "belt">;
  readonly budget: ReadonlyMap<KindId, number>;
  readonly faults: readonly Fault[];
  /** Traffic spikes on every source, or null for steady traffic. */
  readonly traffic: Traffic | null;
  /** The level offers an endless run: the same level with no `maxTicks`, scored by ticks survived. Its sources never run out. */
  readonly endless: boolean;
  readonly goals: readonly [Goal, ...Goal[]];
  readonly constraints: readonly Constraint[];
  readonly hints: readonly Hint[];
  /** Derived from the solution overlay at load time. */
  readonly solution: readonly Placement[];
  /** Bare map first, then the pack's own. */
  readonly counterexamples: readonly { readonly why: string; readonly placements: readonly Placement[] }[];
}

/**
 * Set only by pack/load.ts, so a caller cannot hand-build a Pack and skip
 * validation. Not exported from the package entry.
 */
export const packBrand: unique symbol = Symbol("event-factory/Pack");

export interface Pack {
  readonly [packBrand]: true;
  readonly id: string;
  readonly title: string;
  readonly doc: string;
  readonly belt: Belt;
  readonly events: ReadonlyMap<EventTypeId, EventType>;
  readonly kinds: ReadonlyMap<KindId, Kind>;
  readonly scenarios: readonly Scenario[];
}
