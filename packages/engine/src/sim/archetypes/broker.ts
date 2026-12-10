import type { BrokerKind, OutSide } from "../../pack/model.js";
import type { EventRecord, Parcel } from "../event-log.js";
import { roll } from "../rng.js";
import type { Behaviour, Intent } from "./index.js";

/**
 * Queue, topic and partitioned queue share one archetype because they share
 * everything except who gets a parcel. The state union keeps the buffer
 * shapes apart.
 */
export type BrokerState =
  | { readonly delivery: "competing"; readonly buffer: readonly Parcel[]; readonly cursor: number }
  /** One FIFO buffer shared by every partition, so a hot key cannot reserve room the others need. */
  | { readonly delivery: "partitioned"; readonly partitions: number; readonly buffer: readonly { readonly parcel: Parcel; readonly partition: number }[] }
  | {
      readonly delivery: "fanout";
      readonly buffers: ReadonlyMap<OutSide, readonly Parcel[]>;
      /** Copies a full subscriber missed under whenFull "drop"; dropped on the next tick. */
      readonly missed: readonly Parcel[];
    };

const sides: readonly OutSide[] = ["front", "left", "right"];

/**
 * An event's partition: a stable hash of the JSON of its partition key value,
 * or of its idempotency key when its type declares none. The type is left
 * out, so two types keyed on the same field and value share a partition.
 */
export function partitionOf(event: EventRecord, partitionKey: string | null, partitions: number): number {
  const value = partitionKey === null ? event.idempotencyKey : JSON.stringify(event.payload[partitionKey] ?? null);
  return Math.floor(roll(0, value) * partitions);
}

/**
 * The linked side that owns each partition: partition `p` goes to
 * `linked[p mod linked.length]`, with `linked` in front, left, right order as
 * the topology lists it. Null when nothing is linked. Linking or unlinking a
 * consumer reassigns partitions, which is a rebalance.
 */
export function partitionOwners(partitions: number, linked: readonly OutSide[]): readonly (OutSide | null)[] {
  return Array.from({ length: partitions }, (_, p) => linked[p % Math.max(1, linked.length)] ?? null);
}

export const broker: Behaviour<BrokerKind, BrokerState> = {
  init: (kind) => {
    switch (kind.delivery) {
      case "competing":
        return { delivery: "competing", buffer: [], cursor: 0 };
      case "partitioned":
        return { delivery: "partitioned", partitions: kind.partitions, buffer: [] };
      case "fanout":
        return { delivery: "fanout", buffers: new Map(), missed: [] };
    }
  },

  accept: (kind, state, parcel, event, ctx) => {
    if (state.delivery === "partitioned") {
      if (state.buffer.length >= kind.capacity) return kind.whenFull === "block" ? { kind: "refuse" } : { kind: "discard", reason: "brokerFull" };
      const partition = partitionOf(event, ctx.pack.events.get(event.type)?.partitionKey ?? null, state.partitions);
      return { kind: "take", state: { ...state, buffer: [...state.buffer, { parcel, partition }] } };
    }
    if (state.delivery === "competing") {
      // A queue with no consumer yet holds messages until one arrives.
      if (state.buffer.length < kind.capacity) return { kind: "take", state: { ...state, buffer: [...state.buffer, parcel] } };
      return kind.whenFull === "block" ? { kind: "refuse" } : { kind: "discard", reason: "brokerFull" };
    }

    // A subscriber linked later sees only events published after it linked.
    const subscribers = ctx.linked;
    if (subscribers.length === 0) return { kind: "discard", reason: "noSubscribers" };
    const hasRoom = (side: OutSide) => (state.buffers.get(side)?.length ?? 0) < kind.capacity;
    if (kind.whenFull === "block" && !subscribers.every(hasRoom)) return { kind: "refuse" };

    const buffers = new Map(state.buffers);
    const missed = [...state.missed];
    subscribers.forEach((side, i) => {
      const copy = i === 0 ? parcel : ctx.copy(event.id, "fanout");
      if (hasRoom(side)) buffers.set(side, [...(buffers.get(side) ?? []), copy]);
      else missed.push(copy);
    });
    return { kind: "take", state: { delivery: "fanout", buffers, missed } };
  },

  tick: (_kind, state, ctx, claim) => {
    const intents: Intent[] = [];
    if (state.delivery === "competing") {
      // One parcel per consumer side per tick. A slow consumer's side is full
      // more often, so it gets fewer: load balancing emerges.
      const buffer = [...state.buffer];
      let cursor = state.cursor;
      for (let i = 0; i < sides.length && buffer.length > 0; i++) {
        const at = (state.cursor + i) % sides.length;
        const side = sides[at];
        if (side === undefined || !claim(side)) continue;
        const parcel = buffer.shift();
        if (parcel !== undefined) intents.push({ kind: "send", parcel, side });
        cursor = (at + 1) % sides.length;
      }
      return { state: { ...state, buffer, cursor }, intents, stalled: buffer.length > 0 && intents.length === 0 };
    }

    if (state.delivery === "partitioned") {
      // Each side sends the earliest parcel of a partition it owns, so one key leaves in publish order.
      const owners = partitionOwners(state.partitions, ctx.linked);
      let buffer = state.buffer;
      for (const side of ctx.linked) {
        const at = buffer.findIndex((b) => owners[b.partition] === side);
        const next = buffer[at];
        if (next === undefined || !claim(side)) continue;
        intents.push({ kind: "send", parcel: next.parcel, side });
        buffer = buffer.filter((_, i) => i !== at);
      }
      return { state: { ...state, buffer }, intents, stalled: buffer.length > 0 && intents.length === 0 };
    }

    const buffers = new Map<OutSide, readonly Parcel[]>();
    for (const [side, queue] of state.buffers) {
      const [head, ...rest] = queue;
      if (head !== undefined && claim(side)) {
        intents.push({ kind: "send", parcel: head, side });
        buffers.set(side, rest);
      } else buffers.set(side, queue);
    }
    for (const parcel of state.missed) intents.push({ kind: "drop", parcel, reason: "brokerFull" });
    const holding = [...buffers.values()].some((q) => q.length > 0);
    return { state: { delivery: "fanout", buffers, missed: [] }, intents, stalled: holding && intents.length === 0 };
  },

  holding: (state) => {
    switch (state.delivery) {
      case "competing":
        return state.buffer;
      case "partitioned":
        return state.buffer.map((b) => b.parcel);
      case "fanout":
        return [...[...state.buffers.values()].flat(), ...state.missed];
    }
  },
  done: () => true,
};
