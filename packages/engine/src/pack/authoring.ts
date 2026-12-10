// What a pack author (usually an agent) writes. Published as
// `@event-factory/engine/author`.
//
// The three define* functions return their argument unchanged. They exist so
// `const` inference can check cross-references in the editor: a recipe that
// consumes an undeclared event type, a goal that names a machine as a sink, a
// machine that emits on a port it never declared, a produced event missing a
// field neither `copy` nor `set` supplies. pack/load.ts re-checks every
// one of these at runtime, so a pack that was never type-checked still fails
// `pack:check` with the same messages. The types are editor feedback, the
// loader is the gate.

// ---------- events ----------

/** A payload field. A tuple of strings is an enum. */
export type FieldType = "string" | "number" | "boolean" | readonly [string, ...string[]];

export type FieldValue<F extends FieldType> = F extends "string"
  ? string
  : F extends "number"
    ? number
    : F extends "boolean"
      ? boolean
      : F extends readonly (infer L)[]
        ? L
        : never;

export type FieldDecls = { readonly [name: string]: FieldType };

export interface EventDecl {
  /** Markdown shown in the inspector. Write it in the company's own words. */
  readonly doc: string;
  /** The current version's fields. */
  readonly fields: FieldDecls;
  /**
   * Fields that identify the business operation, e.g. `["orderId"]`. The
   * idempotency key becomes `OrderPlaced:"ord-14"`, the type and the JSON of
   * the value (an array of values for several fields), which is what real
   * systems dedupe on. Omit it and the key is derived from causation instead.
   */
  readonly key?: readonly string[];
  /**
   * The field whose order matters, such as `accountId`. A partitioned broker
   * keeps events with one value of it in order. Separate from `key`, which
   * names one business operation.
   */
  readonly partitionKey?: string;
  /** Schema version producers stamp on new events. Default 1. */
  readonly version?: number;
  /**
   * The full field set of each older version, keyed by version number below
   * `version`, e.g. `{ 1: { id: "string", phone: "string" } }`. A field keeps
   * one type in every version, and every `key` and `partitionKey` field is in
   * every version. A type with `versions` needs a `key`.
   */
  readonly versions?: { readonly [version: number]: FieldDecls };
  readonly color?: `#${string}`;
}

export type EventDecls = { readonly [type: string]: EventDecl };

type FieldName<E extends EventDecl> = keyof E["fields"] & string;

/** Every field any version declares. `copy` and `where` read these, so an old consumer that copies a dropped field still type-checks. */
type AnyVersionFields<E extends EventDecl> = E extends { readonly versions: infer V } ? E["fields"] & OlderFields<V> : E["fields"];
type OlderFields<V> = {
  readonly [F in { [N in keyof V]: keyof V[N] }[keyof V]]: { [N in keyof V]: F extends keyof V[N] ? V[N][F] : never }[keyof V];
};

export type Payload<E extends EventDecl> = {
  readonly [F in FieldName<E>]: FieldValue<E["fields"][F]>;
};

/** A source payload value. `{ seq: "ord-" }` becomes "ord-1", "ord-2", ... per emitted event. */
export type FieldTemplate<F extends FieldType> = FieldValue<F> | (F extends "string" ? { readonly seq: string } : never);

export type PayloadTemplate<Fs extends FieldDecls> = {
  readonly [F in keyof Fs & string]: FieldTemplate<Fs[F]>;
};

type SourcePayload<Fs extends FieldDecls, Version> = {
  readonly weight?: number;
  readonly values: PayloadTemplate<Fs>;
  readonly version?: Version;
};

/**
 * A payload at an older version with exactly that version's fields, or with
 * the current fields at the current version or a version `versions` leaves
 * out, which is only a tag. An event with no `versions` keeps `version` as a
 * bare tag.
 */
type SourcePayloadOf<E extends EventDecl> = E extends { readonly versions: infer V }
  ?
      | SourcePayload<E["fields"], E extends { readonly version: infer C extends number } ? C | Exclude<Below<C>, VersionOf<keyof V>> : 1>
      | { [N in keyof V]: SourcePayload<Extract<V[N], FieldDecls>, VersionOf<N>> & { readonly version: VersionOf<N> } }[keyof V]
  : SourcePayload<E["fields"], number>;

/** A `versions` key as a number, so `{ "1": ... }` and `{ 1: ... }` both mean version 1. */
type VersionOf<N> = N extends number ? N : N extends `${infer K extends number}` ? K : never;

/**
 * The whole numbers from 1 up to N - 1. Past 64 it widens to every number, so
 * the recursion stays short and the loader checks the rest.
 */
type Below<N extends number, Counted extends unknown[] = [unknown], Out = never> = number extends N
  ? number
  : N extends 0 | 1
    ? Out
    : Counted["length"] extends N
      ? Out
      : Counted["length"] extends 64
        ? number
        : Below<N, [...Counted, unknown], Out | Counted["length"]>;

/** Content predicate over one event type's payload, at any of its versions. Plain data, so the inspector can print it. */
export type Where<E extends EventDecl> = WhereOn<AnyVersionFields<E>>;

type WhereOn<Fs extends FieldDecls> =
  | {
      [F in keyof Fs & string]:
        | { readonly field: F; readonly is: FieldValue<Fs[F]> }
        | { readonly field: F; readonly oneOf: readonly FieldValue<Fs[F]>[] }
        // Written this way round so a generic FieldType (which includes "number") keeps the range form.
        | ("number" extends Fs[F] ? { readonly field: F; readonly above: number; readonly below?: number } | { readonly field: F; readonly below: number } : never);
    }[keyof Fs & string]
  | { readonly version: number }
  | { readonly all: readonly WhereOn<Fs>[] }
  | { readonly any: readonly WhereOn<Fs>[] }
  | { readonly not: WhereOn<Fs> };

// ---------- kinds ----------

/** Relative to the building's facing. Input is always "back". */
export type Side = "front" | "back" | "left" | "right";
export type OutSide = Exclude<Side, "back">;
export type Facing = "north" | "east" | "south" | "west";

/** The one belt every pack has: the wire between buildings. Packs rename and document it. */
export interface BeltDecl {
  readonly title: string;
  readonly doc: string;
  readonly ticksPerTile: number;
}

interface KindBase {
  readonly title: string;
  readonly doc: string;
  /** One character drawn on the building. */
  readonly glyph?: string;
  /** Accent color for the building. Omit it and the game colors the building by what it does. */
  readonly color?: `#${string}`;
}

type EventName<Es extends EventDecls> = keyof Es & string;

export interface SourceDecl<Es extends EventDecls> extends KindBase {
  readonly archetype: "source";
  readonly emits: readonly {
    [T in EventName<Es>]: {
      readonly type: T;
      /** Ticks between emissions. */
      readonly every: number;
      /** Total to emit. Omit for an endless stream. */
      readonly count?: number;
      /** `version` defaults to the event's current version. Mix versions to teach a version gate or an upcaster. */
      readonly payloads: readonly SourcePayloadOf<Es[T]>[];
      /** At-least-once publisher: chance the same event is sent twice. */
      readonly duplicateChance?: number;
    };
  }[EventName<Es>][];
  /** What happens when the front link is full. "drop" loses events; "wait" pushes back. */
  readonly whenBlocked: "wait" | "drop";
}

/**
 * Queue ("competing"), topic ("fanout") or partitioned queue ("partitioned").
 * Input on back, consumers on any linked out side. A partitioned broker sends
 * all events of one partition key value to the same consumer, in order.
 */
export type BrokerDecl = KindBase & {
  readonly archetype: "broker";
  /** Buffered parcels. For fanout, per consumer. For partitioned, shared by every partition. */
  readonly capacity: number;
  readonly whenFull: "block" | "drop";
} & ({ readonly delivery: "competing" | "fanout"; readonly partitions?: never } | { readonly delivery: "partitioned"; readonly partitions: number });

type SameType<A extends FieldType, B extends FieldType> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** Fields present in both field sets with the same FieldType. */
type CopyableField<From extends FieldDecls, To extends FieldDecls> = {
  [F in keyof From & keyof To & string]: SameType<From[F], To[F]> extends true ? F : never;
}[keyof From & keyof To & string];

type Disposal<P extends string> = "drop" | { readonly route: P };

type Produce<Es extends EventDecls, P extends string> = {
  [Out in EventName<Es>]: {
    readonly port: P;
    readonly produce: Out;
    /** Fields copied from the consumed event, or from a join's other event. Must exist with the same type (checked by CheckKinds). */
    readonly copy?: readonly FieldName<Es[Out]>[];
    readonly set?: Partial<Payload<Es[Out]>>;
  };
}[EventName<Es>];

type Emit<Es extends EventDecls, P extends string> = { readonly forward: P } | Produce<Es, P>;

/**
 * Pairs each consumed event with an event of `type` that has the same `on`
 * value. A half waits at most `within` ticks, then leaves through `expired`.
 */
export interface JoinDecl<T extends string, F extends string, P extends string> {
  readonly type: T;
  /** A field both events have, with the same type. */
  readonly on: F;
  readonly within: number;
  readonly expired: Disposal<P>;
}

type Recipe<Es extends EventDecls, P extends string> = {
  [T in EventName<Es>]: {
    readonly consume: T;
    readonly where?: Where<Es[T]>;
    /** A windowed join. A join recipe has no `where`, and its emits only produce. */
    readonly join?: JoinDecl<EventName<Es>, string, P>;
    /** Work time. 0 makes the machine a router or filter. */
    readonly ticks: number;
    readonly emit: readonly Emit<Es, P>[];
  };
}[EventName<Es>];

export interface MachineDecl<Es extends EventDecls, P extends string> extends KindBase {
  readonly archetype: "machine";
  readonly outputs: { readonly [port in P]: OutSide };
  /** Parallel work slots. */
  readonly workers: number;
  /** First match wins. A recipe with `ticks: 0` and only `forward` emits is a router. */
  readonly recipes: readonly Recipe<Es, P>[];
  /** An input no recipe matches. "refuse" leaves it on the belt and blocks the line. */
  readonly unmatched: "refuse" | Disposal<P>;
  readonly failures: {
    /** 1 means no retry. */
    readonly maxAttempts: number;
    readonly backoff?: { readonly fixed: number } | { readonly doubling: number };
    readonly exhausted: Disposal<P>;
    /**
     * A circuit breaker. After `opensAfter` fault failures in a row it opens:
     * it refuses parcels and holds retries for `cooldown` ticks, then lets one
     * probe through. `opensAfter` must be below `maxAttempts`. Schema failures never count.
     */
    readonly breaker?: { readonly opensAfter: number; readonly cooldown: number };
  };
}

export interface SinkDecl<Es extends EventDecls> extends KindBase {
  readonly archetype: "sink";
  /** Omit to accept every type. Others are refused. */
  readonly accepts?: readonly EventName<Es>[];
  readonly ticksPerEvent: number;
  readonly role:
    | { readonly kind: "external"; readonly dedupe: "none" | "idempotencyKey" }
    | { readonly kind: "deadLetter" };
}

export type KindDecl<Es extends EventDecls> =
  | SourceDecl<Es>
  | BrokerDecl
  | MachineDecl<Es, string>
  | SinkDecl<Es>;

export type Archetype = KindDecl<EventDecls>["archetype"];

/**
 * Narrows each machine's port names to the keys of its own `outputs`, and
 * each `copy` to fields both events declare with the same type. The copy
 * check maps over the recipes actually written rather than every pair of
 * event types, so editor time grows with the pack, not with events squared.
 */
type CheckKinds<Es extends EventDecls, Ks> = {
  readonly [K in keyof Ks]: Ks[K] extends { readonly archetype: "machine"; readonly outputs: infer O; readonly recipes: infer Rs }
    ? Omit<MachineDecl<Es, keyof O & string>, "recipes"> & { readonly recipes: CheckRecipes<Es, keyof O & string, Rs> }
    : Ks[K];
};

type CheckRecipes<Es extends EventDecls, P extends string, Rs> = {
  readonly [I in keyof Rs]: Rs[I] extends {
    readonly consume: infer In extends EventName<Es>;
    readonly join: { readonly type: infer J extends EventName<Es> };
    readonly emit: infer Em;
  }
    ? {
        readonly consume: In;
        readonly where?: never;
        readonly join: JoinDecl<Exclude<J, In>, CopyableField<Es[In]["fields"], Es[J]["fields"]>, P>;
        readonly ticks: number;
        readonly emit: { readonly [K in keyof Em]: CheckEmit<Es, Joined<Es[In], Es[J]>, P, Em[K], Produce<Es, P>> };
      }
    : Rs[I] extends { readonly consume: infer In extends EventName<Es>; readonly emit: infer Em }
      ? {
          readonly consume: In;
          readonly where?: Where<Es[In]>;
          readonly ticks: number;
          readonly emit: { readonly [J in keyof Em]: CheckEmit<Es, AnyVersionFields<Es[In]>, P, Em[J], Emit<Es, P>> };
        }
      : Recipe<Es, P>;
};

/** What a join's `copy` reads: the consumed event's fields, then the joined event's for the names the consumed event lacks, each over all its versions. */
type Joined<In extends EventDecl, J extends EventDecl> = AnyVersionFields<In> & Omit<AnyVersionFields<J>, keyof AnyVersionFields<In>>;

type CheckEmit<Es extends EventDecls, From extends FieldDecls, P extends string, E, Else> = E extends { readonly produce: infer Out extends EventName<Es> }
  ? {
      readonly port: P;
      readonly produce: Out;
      // From any version of the consumed event (and of a join's other event), to the produced event at the version it is stamped with.
      readonly copy?: readonly CopyableField<From, Es[Out]["fields"]>[];
    } & CoveringSet<Es[Out], Exclude<FieldName<Es[Out]>, CopiedField<E> | SetField<E>>>
  : Else;

type CopiedField<E> = E extends { readonly copy: readonly (infer F)[] } ? F : never;
type SetField<E> = E extends { readonly set: infer S } ? RequiredKey<S> : never;
type RequiredKey<S> = { [K in keyof S]-?: {} extends Pick<S, K> ? never : K }[keyof S];

/** `set` becomes required, with every field that `copy` leaves out. */
type CoveringSet<Out extends EventDecl, Missing extends string> = [Missing] extends [never]
  ? { readonly set?: Partial<Payload<Out>> }
  : { readonly set: Partial<Payload<Out>> & Pick<Payload<Out>, Missing> };

export interface CatalogDecl<Es extends EventDecls, Ks extends { readonly [id: string]: KindDecl<Es> }> {
  readonly belt: BeltDecl;
  readonly events: Es;
  readonly kinds: Ks;
}

export type AnyCatalog = CatalogDecl<EventDecls, { readonly [id: string]: KindDecl<EventDecls> }>;

/** Narrows each event's `key` and `partitionKey` to its own field names, and requires a `key` on a versioned event so an upcast keeps its input's idempotency key. */
type CheckEvents<Es extends EventDecls> = {
  readonly [T in keyof Es]: { readonly partitionKey?: FieldName<Es[T]> } & (Es[T] extends { readonly versions: object }
    ? { readonly key: readonly [FieldName<Es[T]>, ...FieldName<Es[T]>[]] }
    : { readonly key?: readonly FieldName<Es[T]>[] });
};

export function defineCatalog<
  const Es extends EventDecls,
  const Ks extends { readonly [id: string]: KindDecl<NoInfer<Es>> },
>(catalog: {
  readonly belt: BeltDecl;
  readonly events: Es & CheckEvents<NoInfer<Es>>;
  readonly kinds: Ks & CheckKinds<NoInfer<Es>, Ks>;
}): CatalogDecl<Es, Ks> {
  return catalog;
}

// ---------- scenarios ----------

type EventsOf<C> = C extends CatalogDecl<infer Es, infer _> ? Es : never;
type KindsOf<C> = C extends CatalogDecl<infer _, infer Ks> ? Ks : never;

export type KindName<C, A extends Archetype = Archetype> = {
  [K in keyof KindsOf<C>]: KindsOf<C>[K] extends { readonly archetype: A } ? K : never;
}[keyof KindsOf<C>] &
  string;

/** Sinks with `role: { kind: "external" }`. Goals and `inOrder` count only what these apply. */
export type ExternalSinkName<C> = {
  [K in keyof KindsOf<C>]: KindsOf<C>[K] extends { readonly archetype: "sink"; readonly role: { readonly kind: "external" } } ? K : never;
}[keyof KindsOf<C>] &
  string;

export interface LegendEntry<C> {
  readonly kind: KindName<C>;
  readonly facing: Facing;
  /** Map entries default to locked (the player cannot move them). Ignored in solution and counterexample overlays. */
  readonly locked?: boolean;
}

/**
 * Map rows. `.` floor, `#` wall, `> < ^ v` belt, any other character is looked up in `legend`.
 * All rows have the same length.
 */
export type AsciiMap = readonly string[];

export type Goal<C> = {
  readonly deliver: number;
  readonly type?: keyof EventsOf<C> & string;
  readonly at?: ExternalSinkName<C>;
};

/** Constraints are monotone counts: once violated, violated for good. */
export type Constraint<C> =
  | { readonly kind: "noLoss" }
  | { readonly kind: "noDuplicateEffects" }
  | { readonly kind: "maxDeadLettered"; readonly n: number }
  | { readonly kind: "maxLatency"; readonly ticks: number; readonly type?: keyof EventsOf<C> & string }
  /** `per: "partitionKey"` checks order within each partition key value; the default checks it per source building. */
  | { readonly kind: "inOrder"; readonly at?: ExternalSinkName<C>; readonly per?: "source" | "partitionKey" };

/** Scenario-level chaos. Kinds describe the code; faults describe the environment. */
export type Fault<C> = {
  [T in keyof EventsOf<C> & string]: {
    readonly kinds: readonly [KindName<C, "machine">, ...KindName<C, "machine">[]];
    readonly event?: T;
    readonly where?: Where<EventsOf<C>[T]>;
    /** Omit for "always" (a poison message). */
    readonly chance?: number;
    /** "afterEffect" emits the outputs and then fails, so a retry duplicates them. */
    readonly timing: "beforeEffect" | "afterEffect";
    /** An outage: only attempts that finish at a tick from `from` up to, not including, `until`. Omit for the whole level. */
    readonly during?: { readonly from: number; readonly until: number };
  };
}[keyof EventsOf<C> & string];

export type { HintTag } from "../sim/telemetry.js";
import type { HintTag } from "../sim/telemetry.js";

export interface Hint<C> {
  readonly text: string;
  /** Shown the first time this happens. */
  readonly when: { readonly on: HintTag; readonly kind?: KindName<C> } | { readonly tick: number };
}

export interface ScenarioDecl<C> {
  readonly id: string;
  readonly title: string;
  /** Markdown shown before the level starts. */
  readonly brief: string;
  /** Markdown shown when the level is won: the lesson in one or two sentences. */
  readonly debrief?: string;
  /** An integer from 0 to 2^32 - 1. Changing it changes the level's luck. */
  readonly seed: number;
  readonly maxTicks: number;
  readonly map: AsciiMap;
  readonly legend: { readonly [char: string]: LegendEntry<C> };
  readonly unlocked: readonly (KindName<C> | "belt")[];
  readonly budget?: { readonly [K in KindName<C>]?: number };
  readonly faults?: readonly Fault<C>[];
  /**
   * Traffic spikes on every source. Spike k (from 0) starts at tick
   * `every * (k + 1)` and lasts `length` ticks, and sources emit
   * `factor + k * growth` times as often during it. `length < every`.
   */
  readonly traffic?: { readonly every: number; readonly length: number; readonly factor: number; readonly growth: number };
  /**
   * Offers an endless run: the same level with no `maxTicks`, scored by ticks
   * survived. The solution must still win at `maxTicks`. Its sources omit `count`.
   */
  readonly endless?: boolean;
  readonly goals: readonly [Goal<C>, ...Goal<C>[]];
  readonly constraints?: readonly Constraint<C>[];
  readonly hints?: readonly Hint<C>[];
  /** Overlay of the same size as `map`. `.` keeps the map cell. Must win. */
  readonly solution: { readonly map: AsciiMap; readonly legend: { readonly [char: string]: LegendEntry<C> } };
  /**
   * Layouts that must NOT win, each with the lesson it proves. pack:check
   * always adds the bare map (nothing placed) as an implicit counterexample.
   * A level whose wrong answer also wins teaches nothing; this is how the
   * check catches that.
   */
  readonly counterexamples?: readonly {
    readonly why: string;
    readonly map: AsciiMap;
    readonly legend: { readonly [char: string]: LegendEntry<C> };
  }[];
}

/** For levels in their own files. `catalog` is only used for inference. */
export function defineScenario<const C extends AnyCatalog>(_catalog: C, scenario: ScenarioDecl<C>): ScenarioDecl<C> {
  return scenario;
}

export interface PackDecl<C> {
  readonly id: string;
  readonly title: string;
  readonly doc: string;
  readonly catalog: C;
  /** Play order. */
  readonly scenarios: readonly [ScenarioDecl<C>, ...ScenarioDecl<C>[]];
}

export function definePack<const C extends AnyCatalog>(pack: PackDecl<C>): PackDecl<C> {
  return pack;
}
