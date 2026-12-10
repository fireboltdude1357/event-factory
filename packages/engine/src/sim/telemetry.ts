// The one stream of facts about a run. Objectives, hints, the UI's counters,
// tutorials, and traces all read this stream; none of them inspects sim state
// to decide what happened. A new metric is a new fold over telemetry, never a
// new hook in an archetype.

import type { EntityId, EventId, ParcelId, Tick } from "../ids.js";

/**
 * Tags of what happens on the factory floor. A hint's `on` names one of
 * these. The run's own records (`objectiveProgress`, `hint`, `finished`) are
 * appended after hints are checked, so a hint on them could never fire.
 */
export const hintTags = [
  "emitted", //         source created a root event
  "accepted", //        a building took a parcel off its input
  "produced", //        a machine minted a caused event
  "failed", //          a work attempt failed; on a join, `partner` is the other half
  "retrying", //        a failed attempt was rescheduled, or a retry a breaker held resumed; on a join, `partner` is the other half
  "deadLettered", //    a deadLetter sink took a parcel
  "dropped", //         a parcel left the factory without arriving anywhere
  "delivered", //       an external sink applied an effect (first time for its key)
  "duplicateApplied", //external sink without dedupe applied a key it had seen
  "duplicateIgnored", //external sink with dedupe skipped a key it had seen
  "outOfOrder", //      a sink saw a root seq lower than one it already saw from that source
  "keyOutOfOrder", //   a sink saw a root seq lower than one it already saw from that source with the same partition key value
  "joined", //          a join paired two halves; `event` is the consumed half, `partner` the other
  "expired", //         a join half's window ran out before its partner arrived
  "breakerOpened", //   a machine's circuit breaker opened; `event` is the one whose failed attempt opened it
  "breakerClosed", //   a half-open breaker's probe succeeded; `event` is the probe
  "stalled", //         an entity could not hand off; once per stall episode
  "unstalled",
] as const;

export type HintTag = (typeof hintTags)[number];

/** Every tag. `TelemetryTag` derives from it. */
export const telemetryTags = [...hintTags, "objectiveProgress", "hint", "finished"] as const;

export type TelemetryTag = (typeof telemetryTags)[number];

export type DropReason =
  | "sourceBlocked" //  source with whenBlocked "drop" had nowhere to put an event
  | "brokerFull"
  | "noSubscribers" //  fanout broker with no linked consumers
  | "unmatched" //      machine with unmatched "drop"
  | "exhausted" //      retries ran out with exhausted "drop"
  | "expired" //        a join half's window ran out with expired "drop"
  | "removed"; //       player removed the tile or building holding it

interface Base {
  readonly tick: Tick;
  readonly entity: EntityId;
}

interface OfParcel extends Base {
  readonly parcel: ParcelId;
  readonly event: EventId;
}

export type Telemetry =
  | (OfParcel & { readonly tag: "emitted" | "accepted" | "deadLettered" | "delivered" | "duplicateApplied" | "duplicateIgnored" | "expired" | "breakerOpened" | "breakerClosed" })
  | (OfParcel & { readonly tag: "joined"; readonly partner: EventId })
  | (OfParcel & { readonly tag: "produced"; readonly cause: EventId })
  | (OfParcel & { readonly tag: "failed"; readonly partner?: EventId; readonly attempt: number } & FailCause)
  /**
   * Scheduled when the attempt fails, with `held: false` and the planned tick.
   * A retry a breaker kept waiting past that tick is recorded again when it
   * resumes, with `held: true` and the real tick.
   */
  | (OfParcel & { readonly tag: "retrying"; readonly partner?: EventId; readonly attempt: number; readonly at: Tick; readonly held: boolean })
  | (OfParcel & { readonly tag: "dropped"; readonly reason: DropReason })
  | (OfParcel & { readonly tag: "outOfOrder" | "keyOutOfOrder"; readonly expectedAfter: number; readonly seq: number })
  | (Base & { readonly tag: "stalled" | "unstalled" })
  | { readonly tag: "objectiveProgress"; readonly tick: Tick; readonly goal: number; readonly count: number; readonly target: number }
  | { readonly tag: "hint"; readonly tick: Tick; readonly hint: number; readonly text: string }
  | { readonly tag: "finished"; readonly tick: Tick; readonly outcome: Outcome };

/**
 * Why a work attempt failed. A scenario fault may hit before or after the
 * effect. A schema failure means the consumed event's own version lacks a
 * field the recipe copies. It can never succeed, so it skips retries, and a
 * breaker must not count it (D9): bad data should not stop the line.
 */
export type FailCause =
  | { readonly reason: "fault"; readonly timing: "beforeEffect" | "afterEffect" }
  | { readonly reason: "schema"; readonly timing: "beforeEffect"; readonly field: string };

export type Outcome =
  | { readonly kind: "won" }
  | { readonly kind: "lost"; readonly reason: { readonly kind: "constraint"; readonly index: number } | { readonly kind: "outOfTime" } };

/** The record for one tag. Several tags share a union member, so this narrows that member's tag rather than using Extract. */
export type TelemetryOf<T extends TelemetryTag> = Telemetry extends infer U
  ? U extends { readonly tag: infer G }
    ? T extends G
      ? U & { readonly tag: T }
      : never
    : never
  : never;
