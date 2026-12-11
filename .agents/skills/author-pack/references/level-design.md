# Level design

A level teaches one lesson, and it proves the lesson with counterexamples. A **loophole** is a wrong layout that still wins. Your job on every level is to find each loophole a player is likely to try, write it as a counterexample, and make the level's rules beat it.

Field and constraint semantics are in [`docs/pack-authoring.md`](../../../../docs/pack-authoring.md). This file covers the design moves the five packs in `packs/` use.

## Anatomy

- **One decision.** Fix everything but the lesson on the map. Locked map buildings set the topology, so the player chooses only the part that teaches. `settlement` `halves-must-meet` puts both reconcilers, the posting service and the ledger on the map and unlocks only the two brokers. Walls (`#`) block a belt that would skip the building under test (`realtime-messaging` `push-when-offline`).
- **The wrong tool is in the palette.** A counterexample can only use `unlocked` kinds within `budget`, so a mistake the player cannot build cannot be proved. Unlock the naive kind beside the right one and budget both: `{ SlowEndpoint: 1, FastEndpoint: 1 }`, `{ RetryingClient: 1, BreakerClient: 1 }`, `{ InsertBalanceCache: 1, UpsertBalanceCache: 1 }`, `MessageLog2` beside `MessageLog3`.
- **Budget the solution tight.** If two workers win, budget two, so "add more of the same" is not a way out unless that is the lesson. An unlocked kind with no `budget` entry has no limit, which suits brokers and belts.
- **The brief states the goal and the rule in the player's terms**, with the numbers they need: "within 55 ticks of its payment", "send no order to the DLQ". It names the problem, not the answer.
- **The debrief names the lesson in the company's words** and says why the wrong answer fails. It is the line a player remembers.
- **Hints fire on the failure a counterexample shows.** Use the tag that the wrong layout raises (`keyOutOfOrder`, `expired`, `breakerOpened`, `deadLettered`, `stalled` with `kind`), plus one early `tick` hint that points at the inspector.

## Hunting loopholes

For each level, write a counterexample for every entry on this list that a player could build with the palette. Each one must lose to the constraint its `why` names.

1. **The naive tool.** The first thing a player tries: a queue where a topic or partitioned log belongs, the handler without retries, the plain insert.
2. **More of the same.** One consumer where two are needed, or one bigger buffer. It usually keeps order or correctness and loses on time, so the level needs `maxLatency` or a tight `maxTicks`.
3. **The timing trick.** A long belt or a detour that waits out an outage or a slow partner. Only `maxLatency` beats it.
4. **The right tool in the wrong place.** A topic in front of the router instead of behind it, or a queue in front of an endpoint that replies last.
5. **The side door.** Routing the failure somewhere it is not counted: sending v1 events from a DLQ port to an old handler, or dropping unmatched halves instead of routing them to exceptions.

Then run `losses.ts` and read each loss. A counterexample that loses to "out of time" when its `why` describes a broken rule means the rule is not doing the work. Read its last record. A `stalled` record long before the limit is a stall, which can be the lesson, as with a missing DLQ. Deliveries up to the limit mean the line was only slow, and the level needs the constraint that names the mistake. Prefer a named constraint, because the player's loss card shows it.

## Calibration

- Start with a solution that wins with room to spare, then tighten the constraint until each counterexample loses. Read the solution's `metrics.maxLatency` in `pack:check --json` and keep the limit above it with slack: `payment-webhooks` `fulfillment-outage` wins at 47 against a limit of 55.
- A player's correct layout is rarely the reference layout. Before you settle a number, commit the pack, lengthen the solution's belts by a few tiles, confirm it still wins, and `git restore` the file. This matters most for outage windows and traffic spikes, where the layout changes which events the schedule hits.
- If the solution loses to bad luck, change `seed` before you weaken the lesson.
- List faults with always-on faults first. The first fault whose roll hits applies, so a poison event must not get a lucky `afterEffect` success.
- Give work a cost that varies, so a competing queue really does reorder. Order levels use a slow recipe picked by `where` on a field: large balances in `cdc-ledger`, photos in `realtime-messaging`. With equal work, a queue can keep order by accident.
- Choose partition key values with `pnpm exec tsx .agents/skills/author-pack/scripts/partitions.ts <partitions> <value>...`, which runs the engine's own hash. Write the spread in a comment, as `realtime-messaging` does at the top of its file.
- `maxLatency` counts from the root event's creation, so a queue placed ahead of a slow step only moves the wait. For a join it counts from the consumed side's root.

## Recipes by lesson

Each recipe gives the mechanic, the rule that bites, the counterexamples to write, and a level that does it.

### Topic or queue

- Mechanic: `fanout` beside `competing` in the palette, two sinks.
- Bites: a goal at each sink for the full count.
- Counterexamples: the queue, which splits events between the sinks.
- See: `order-processing` `queue-or-topic`, `realtime-messaging` `every-device`.

### Content routing

- Mechanic: a router (`ticks: 0`, `forward` only, `where` on a field). Make each downstream lossy for the wrong events with `unmatched: "drop"`, so a misroute breaks `noLoss`.
- Bites: a goal per sink, `noLoss`.
- Counterexamples: no router, everything down the other path, a queue, a topic that copies to both paths, a topic in front of the router.
- See: `realtime-messaging` `push-when-offline`, `order-processing` `route-by-region`.

### Retries and dead letters

- Mechanic: faults with a poison rule first (no `chance`, `where` on a field), then chance faults. `failures.exhausted: { route }` to a `deadLetter` sink.
- Bites: `noLoss`, and `maxDeadLettered` set to the number of poison events.
- Counterexamples: no DLQ, so the machine stalls.
- See: `order-processing` `when-payments-fail`.

### Duplicates and idempotency

- Mechanic: `duplicateChance` on the source or an `afterEffect` fault, `key` on the event, two sink kinds (`dedupe: "none"` and `"idempotencyKey"`).
- Bites: `noDuplicateEffects`.
- Counterexamples: the plain insert.
- See: `payment-webhooks` `same-event-twice`, `cdc-ledger` `apply-once`.

### Outbox instead of a dual write

- Mechanic: a dual-write kind with a `beforeEffect` fault, `maxAttempts: 1` and `exhausted: "drop"`. An outbox kind plus a relay with an `afterEffect` fault, into a deduping sink.
- Bites: `noLoss`, `noDuplicateEffects`.
- Counterexamples: the dual write.
- See: `cdc-ledger` `outbox`.

### Reply fast, work later

- Mechanic: an endpoint kind that replies first and one that replies last, a queue, an acknowledgement sink.
- Bites: `maxLatency` on the acknowledgement type.
- Counterexamples: reply last, reply first with no queue, a longer belt as the buffer, a queue in front of the endpoint that replies last.
- See: `payment-webhooks` `reply-first`.

### Capacity and traffic spikes

- Mechanic: `traffic`, a source with `whenBlocked: "drop"`, a queue and a worker budget. For an endless run, `endless: true`, no `count` on any source stream, and `growth` above 0.
- Bites: `noLoss` and `maxLatency`.
- Counterexamples: one consumer.
- See: `order-processing` `sale-day`.

### Per-key order with parallel consumers

- Mechanic: `partitionKey` on the event types, a `partitioned` broker beside a `competing` one, consumers with `workers: 1`, varied work cost, or a chance fault so retries reorder.
- Bites: `inOrder` with `per: "partitionKey"`, plus `maxLatency` or a tight `maxTicks` so one consumer is too slow.
- Counterexamples: the queue (reorders a key), one consumer (too slow).
- See: `cdc-ledger` `one-row-in-order`, `realtime-messaging` `one-chat-in-order`, `settlement` `post-in-account-order`.

### Partitions and worker count

- Mechanic: two partitioned kinds with different `partitions`, more workers in the budget than the smaller log has partitions.
- Bites: `maxLatency`, `inOrder` per partition key.
- Counterexamples: the smaller log (a worker sits idle), the queue (reorders).
- See: `realtime-messaging` `idle-worker`.

### Schema evolution with an upcaster

Use this when old events can be converted to the current shape.

- Mechanic: `versions` on the event type, a source mixing `version: 1` payloads with current ones, an old consumer that copies a dropped field, a new one that copies an added field, and an upcaster.
- Bites: `maxDeadLettered: 0`, and goals on the current output type only, so the old consumer's output does not count.
- Counterexamples: old consumer alone, new consumer alone, old consumer kept for old events, old events routed from the DLQ port to the old consumer.
- See: `cdc-ledger` `new-column-old-rows`.

### Schema evolution with a version router

Use this when old events still need behavior of their own.

- Mechanic: `versions` on the event type, a router with `where: { version: 1 }`, a v1 handler with an output only v1 events need, and a v2 handler.
- Bites: `maxDeadLettered: 0`, a goal on the v1-only output and one on the shared output.
- Counterexamples: v1 handler alone, v2 handler alone.
- See: `payment-webhooks` `api-upgrade`.

### Events out of order, joins

- Mechanic: a join recipe, with two kinds that differ only in `within`. The patient window must exceed the slowest partner's delay, such as a batch file modeled as a forwarding machine with long `ticks` and many `workers`.
- Bites: `maxDeadLettered: 0`, or a goal at the main sink that the expired halves cannot meet.
- Counterexamples: the short window.
- See: `payment-webhooks` `payment-before-checkout`, `settlement` `nightly-file`.

### Exceptions for unmatched records

- Mechanic: `expired: { route }` to an external exceptions sink, and a dropping kind beside it.
- Bites: a goal at the exceptions sink, `noLoss`.
- Counterexamples: nothing on the exceptions side (the machine stalls), the dropping reconciler.
- See: `settlement` `exceptions`.

### Co-partitioning

- Mechanic: both join types share the join field as `partitionKey`, joiners locked on the map, a queue and a partitioned log in the palette.
- Bites: `maxLatency`, so feeding one joiner is too slow.
- Counterexamples: the queue (splits pairs), one joiner.
- See: `settlement` `halves-must-meet`.

### Outage and circuit breaker

- Mechanic: a fault with `during` on both client kinds, one kind with `failures.breaker` (`opensAfter` below `maxAttempts`) and one without, a queue in front.
- Bites: `maxDeadLettered: 0` and `maxLatency`.
- Counterexamples: no breaker (dead letters), and a detour long enough to wait out the outage (late). Leave room on the map for the detour so you can write it.
- See: `payment-webhooks` `fulfillment-outage`.

### Tombstones and strict consumers

- Mechanic: a consumer with `unmatched: "refuse"` that blocks on an unknown type, a type router, a second handler.
- Bites: goals for both outputs, `inOrder` per partition key.
- Counterexamples: no router (the line blocks), branches of very different length (a key's events arrive out of order).
- See: `cdc-ledger` `tombstones`.

### Low-value traffic in its own lane

- Mechanic: a type router that splits cheap, frequent events from the ones that matter.
- Bites: `maxLatency` on the important type only.
- Counterexamples: shared workers, in each arrangement the palette allows.
- See: `realtime-messaging` `typing-lane`.
