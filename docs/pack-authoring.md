# Writing a domain pack

A pack describes one company's event system as game data: its events, its services and queues, and a few levels that teach how they fit together. The engine has no company knowledge. A new pack needs no engine changes.

`packs/order-processing/pack.ts` is the worked example. Copy it and replace its contents.

## The loop

1. Create `packs/<your-pack>/pack.ts`. Its default export is `definePack({...})`, imported from `@event-factory/engine/author`.
2. Run `pnpm pack:check packs/<your-pack>`.
3. Fix what it reports and run it again. Repeat until it exits 0.

`pack:check` loads the pack, then for every level runs the reference solution, which must win, and every counterexample, which must lose. The bare map with nothing placed is always checked as a counterexample.

| Exit | Meaning | What to do |
| --- | --- | --- |
| 0 | Every solution wins and every counterexample loses. | Done. |
| 1 | A solution lost, or a counterexample won. | Read the reason and the last telemetry lines. Tune the level's numbers, its layout, or its constraints. |
| 2 | The pack did not load. | Every issue is printed with its path, such as `catalog.kinds.Payments.recipes[0].emit[0].produce: unknown event "PaymentCapture"`. Fix all of them in one pass. Loading has two stages. Structural issues come first, such as a missing key or a string where a number belongs, and all of them print at once. References (unknown events, kinds and ports, budgets, map cells) are checked only once the structure is valid, so a second run can print new issues. A placement the engine refuses after load also exits 2, at the overlay's path. |

`--scenario <id>` checks one level. `--json` prints the full result, including each run's metrics and last 50 telemetry records.

The editor catches most mistakes before `pack:check` does: an unknown event in a recipe, an emit on a port that is not in `outputs`, a `copy` field that is missing or has a different type on the produced event, a produced event field that neither `copy` nor `set` supplies, a `key` or `partitionKey` field the event lacks, a partitioned broker without `partitions`, a source payload of the wrong type, a goal or `inOrder` `at` that is not an external sink, a hint on a tag that cannot fire it, and an unknown kind in a legend. `pnpm typecheck` shows them. The loader repeats every check, so a pack written as plain JSON fails with the same paths. The loader is the gate. The editor misses a few cases, and `pack:check` still reports them. Examples are a `set` built by a helper that sometimes leaves a field out, a field whose type changes between versions, and an old version that lacks a `key` or `partitionKey` field.

## Mapping your system onto the four archetypes

Every building is one of four archetypes. Everything else is configuration of one of them. A belt is only the wire between buildings. Rename it with `catalog.belt` (for example "Kafka partition"), but model your transports as brokers.

| Your system has | Model it as |
| --- | --- |
| Kafka topic, SNS topic, event bus with subscriptions | `broker` with `delivery: "fanout"`. Each linked out side is one subscriber. |
| Service Bus queue, SQS queue, RabbitMQ work queue | `broker` with `delivery: "competing"`. Each event goes to one linked consumer. |
| Kafka topic read by one consumer group, Kinesis stream, SQS FIFO with message groups | `broker` with `delivery: "partitioned"` and `partitions`, plus `partitionKey` on the event types. Each partition goes to one linked consumer, in order. Linking or unlinking a consumer is a rebalance. |
| Consumer service that reacts to an event and publishes another | `machine` with a recipe that `consume`s one type and emits `produce`. |
| Batch job | `machine` with a long `ticks` and several `workers`. If the job runs on a schedule and publishes, model it as a `source` with `every`. |
| Inbound webhook, UI, partner feed | `source`. |
| Outbound webhook, partner API, email provider | `sink` with `role: { kind: "external", dedupe: "none" }`. |
| Database write | `sink` with `role: { kind: "external" }`. Use `dedupe: "idempotencyKey"` for an upsert on a business key and `"none"` for a plain insert. |
| Idempotent API (accepts an idempotency key) | `sink` with `dedupe: "idempotencyKey"`, and declare `key` on the event type it receives. |
| Dead-letter queue | `sink` with `role: { kind: "deadLetter" }`, fed from a machine port named in `failures.exhausted: { route }`. |
| Schema registry version gate | A machine recipe with `where: { version: 2 }`. Use `unmatched: "refuse"` to model a strict consumer that blocks on the old version, or `unmatched: { route: "port" }` to send it elsewhere. |
| Schema evolution (an added or a dropped field) | Declare the older field sets in the event type's `versions`. A consumer that copies a field the event's version lacks dead-letters it. See [Schema versions](#schema-versions). |
| Upcaster | A machine recipe that consumes the old version with `where: { version: 1 }` and produces the same event type, with `set` filling the new fields. |
| Content-based router, filter | `machine` whose recipes have `ticks: 0` and only `forward` emits, picked by `where`. The inspector calls it "Router". |
| Retry policy | `machine.failures`: `maxAttempts`, `backoff`, and `exhausted`. |
| Circuit breaker (resilience4j, Polly, Hystrix, a webhook sender that pauses a failing endpoint) | `machine.failures.breaker`: `opensAfter` failures in a row and a `cooldown` in ticks. Declare a second kind without it for the naive version. See [Circuit breakers](#circuit-breakers). |
| Reconciliation, matching a record from one stream with its partner from another | `machine` with a recipe that `consume`s one type and declares a `join` on the other, keyed by the shared id. Route `expired` to an exceptions sink. See [Joins](#joins). |
| Timeouts, poison messages, crashes after a write | Scenario `faults`, not kinds. See [Faults](#faults). |
| A downstream outage (a merchant endpoint or partner API down for a while) | A scenario fault with `during: { from, until }` on the machine that calls it. See [Faults](#faults). |

A kind describes code. One kind behaves the same in every level. If your company has "PaymentService with retries" and "PaymentService without", declare two kinds.

Not modeled: aggregation across events, and a field whose type changes between versions (a field keeps one type in every version).

## Events

```ts
events: {
  OrderPlaced: {
    doc: "A customer checked out. `total` is in cents.",
    fields: { orderId: "string", region: ["us", "eu"], total: "number" },
    key: ["orderId"],
  },
}
```

- An event type name is any text without `:`, such as `OrderPlaced`, `orders.v1.placed` or `Order Placed`. Business keys use `:` after the type. The name `any` is reserved, because a goal or fault without `type` means every event type.
- `fields` types are `"string"`, `"number"`, `"boolean"`, or a tuple of strings, which is an enum. Numbers must be finite.
- `doc` is Markdown the player reads in the inspector. Write it in your company's words. The game is documentation.
- `key` names the fields that identify the business operation. The idempotency key is the type, `:`, and the JSON of the value, such as `OrderPlaced:"ord-14"`. With several fields it is the JSON array of their values, such as `Transfer:["acct-1","op-7"]`. JSON keeps a value such as `ord-14/Billing.0.0` from spelling a key derived from causation. Declare it on any event an idempotent sink receives, so a retry that re-creates the event dedupes the way your real system does. Without `key`, the engine derives one from causation: the root event's source kind, stream and count, plus `/Kind.recipe.emit` for each machine step, such as `Storefront#0.3/PaymentService.0.0`. Two kinds that handle the same event produce different keys. Two buildings of one kind on two fanout branches produce the same key, because they perform the same operation.
- `partitionKey` names the one field whose order matters, such as `accountId` or `conversationId`. A partitioned broker keeps events with the same value of it in order, and `inOrder` with `per: "partitionKey"` checks order per value. It is separate from `key`: `key` names one business operation, `partitionKey` names the stream of operations that must stay in order. Give two event types the same `partitionKey` field when their events must land in the same partition.
- `version` (default 1) is stamped on new events. A source payload can override it to mix versions.
- `versions` lists the full field set of each older version. See [Schema versions](#schema-versions).
- `color` is optional and is a hex color, `"#f97316"` or `"#f93"`. The loader picks one from a palette when it is missing. The game also gives each event type a silhouette by its position in `events`, so the first five types never differ by color alone.

### Schema versions

An event type's `fields` and `version` are its current schema, the one producers stamp. To teach schema evolution, list each older version's full field set in `versions`:

```ts
CustomerUpdated: {
  doc: "v2 replaced `phone` with `email`.",
  version: 2,
  fields: { customerId: "string", email: "string" },
  versions: { 1: { customerId: "string", phone: "string" } },
  key: ["customerId"],
}
```

- Every key in `versions` is a whole number below `version`. A version with no entry is only a tag and carries the current fields.
- A field keeps one type in every version, and every `key` and `partitionKey` field is in every version. A type with `versions` declares `key`. The loader rejects anything else.
- A source payload with `version: 1` supplies exactly v1's fields. The editor types it against that version too.
- `copy` and `where` may name a field from any version, so an old consumer that copies `phone` loads. The produced event must still get every field of its current version.
- At run time a machine checks the consumed event's own version before any fault roll. If a field the recipe copies is missing, the attempt fails with reason `schema` and the field name. That failure can never succeed, so the machine skips retries and sends the event straight to `failures.exhausted`. It produces nothing.
- An upcaster consumes the old version and produces the same type at the current version. Its output keeps the input's idempotency key. The input is its parent, so the game does not draw the upcast as a duplicate. A second upcast of the same input, such as from a publisher's redelivery, is a duplicate, and an idempotent sink skips it.

Adding a field is safe for old consumers, because they never copy it. Dropping a field breaks every consumer that copies it. The inspector shows each version of an event type with the fields it added and dropped.

## Kinds

Every kind has `archetype`, `title`, `doc`, an optional one-character `glyph`, and an optional `color` such as `"#f97316"`. The game draws a building from what its kind does (producer, queue, topic, handler, router, external system, dead-letter queue) and colors it to match. Set `color` only when a building should carry a team or system color of its own. A kind's name starts with a letter and uses letters, digits, `_` and `-`. The names `belt`, `any` and `anyExternal` are reserved. Put spaces and punctuation in `title`. Orientation matters for every building. Input is always the back side. `front`, `left` and `right` are relative to the building's facing, so a building facing east has its left side to the north.

### source

```ts
Storefront: {
  archetype: "source", title: "Storefront", doc: "...",
  emits: [{ type: "OrderPlaced", every: 6, count: 12, duplicateChance: 0.1,
            payloads: [{ weight: 3, values: { orderId: { seq: "ord-" }, region: "us", total: 4200 } }] }],
  whenBlocked: "wait",
}
```

- Each `emits` entry is a stream. It emits every `every` ticks, `count` times. Omit `count` for an endless stream. A level with an endless source is decided at `maxTicks`. A level's [traffic spikes](#traffic-spikes-and-endless-runs) shorten `every` while they last.
- `payloads` are picked by `weight`. `{ seq: "ord-" }` becomes `ord-1`, `ord-2` and so on, counted per stream.
- The source sends from its front side. `whenBlocked: "wait"` holds the event and slips the schedule, which is backpressure. `"drop"` loses the event, which fails `noLoss`.
- `duplicateChance` sends the same event twice, as an at-least-once publisher does after a timeout.
- Two buildings of the same source kind emit identical streams, with the same payloads and keys. Declare a second kind for a second producer.

### broker

```ts
OrdersQueue: { archetype: "broker", delivery: "competing", capacity: 8, whenFull: "block", title: "...", doc: "..." }
```

- `competing` gives each event to one consumer, round-robin over linked sides. A slow consumer gets fewer events. With no consumer linked, events wait in the buffer.
- `fanout` gives each event to every linked side, as the same event. Its subscribers are the out sides that have a belt or building attached, up to three. A subscriber linked later sees only later events. With no subscriber linked, events are dropped.
- `partitioned` needs `partitions: n`. An event's partition comes from a stable hash of the JSON of its `partitionKey` value, which splits the values into `n` equal ranges. It is not a modulo you can work out by hand, so check where a value lands before you build a level on it. The event type is not part of the hash, so two types with the same partition key field and value share a partition. An event type without `partitionKey` is partitioned by its idempotency key. Partition `p` belongs to linked side number `p mod linked` of the linked out sides, counted in the order front, left, right. Each tick, every linked side whose link is free takes the earliest buffered event of a partition it owns, so events with one key leave the broker in publish order. With more consumers than partitions, the extra consumers stay idle. With no consumer linked, events wait in the buffer. Linking or unlinking a consumer mid-run moves partitions, and events already sent to the old owner can then be overtaken.
- `capacity` is the buffer size. For fanout it is per subscriber. For partitioned it is one buffer shared by every partition. `whenFull: "block"` refuses new events, which pushes back. `"drop"` loses them.
- Order can still break after a partitioned broker. A consumer with `workers > 1`, or one that retries an event while another worker finishes the next event of the same key, reorders that key. A partition consumer in a level that checks per-key order should run `workers: 1`.

### machine

```ts
PaymentService: {
  archetype: "machine", title: "PaymentService", doc: "...",
  outputs: { out: "front", dlq: "right" },
  workers: 1,
  recipes: [{ consume: "OrderPlaced", ticks: 6, emit: [{ port: "out", produce: "PaymentCaptured", copy: ["orderId", "total"] }] }],
  unmatched: "refuse",
  failures: { maxAttempts: 4, backoff: { doubling: 2 }, exhausted: { route: "dlq" } },
}
```

- `outputs` names ports and puts each on a side. Two ports cannot share a side.
- The first recipe whose `consume` and `where` match an event wins. A recipe works for `ticks`, one event per worker.
- `forward: "port"` passes the event on unchanged. `produce` creates a new event: `copy` takes fields from the consumed event, and `set` fixes the rest. Between them they must cover every field of the produced event.
- `unmatched` handles an event no recipe matches. `"refuse"` leaves it at the head of the input belt, which blocks the line, as a strict consumer does. `"drop"` loses it. `{ route: "port" }` sends it out a port.
- `failures.maxAttempts` counts the first try. `backoff` is `{ fixed: n }` or `{ doubling: n }` ticks (n, 2n, 4n...), and a worker stays busy while it waits. When attempts run out, `exhausted` drops the event or routes it to a port. If that port has nothing linked, the machine stalls.
- `failures.breaker` adds a circuit breaker. See [Circuit breakers](#circuit-breakers).
- `where` is plain data: `{ field, is }`, `{ field, oneOf }`, `{ field, above, below }` for numbers (at least one bound, both exclusive, and `above` less than `below`), `{ version }` with a whole version number, and `{ all }`, `{ any }`, `{ not }`.

### Joins

A recipe with `join` pairs two event types, as reconciliation does.

```ts
Reconciler: {
  archetype: "machine", title: "Reconciler", doc: "...",
  outputs: { out: "front", exceptions: "right" },
  workers: 1,
  recipes: [{
    consume: "CardCapture",
    join: { type: "SettlementLine", on: "paymentId", within: 40, expired: { route: "exceptions" } },
    ticks: 2,
    emit: [{ port: "out", produce: "Reconciled", copy: ["paymentId", "amount", "settledAmount"] }],
  }],
  unmatched: "refuse",
  failures: { maxAttempts: 3, exhausted: { route: "exceptions" } },
}
```

- The machine takes events of both `consume` and `join.type`. Each one waits in the machine's window until an event of the other type with the same `on` value arrives. It pairs with the oldest such event. `on` must be a field both types have in every version, with the same type, and the two types must differ.
- A half waits at most `within` ticks after it arrives. If its partner arrives later than that, the half has expired, and `expired` drops it or routes it to a port. Set `within` longer than the slowest partner's delay, such as a bank's batch delay.
- The window is separate from the workers. A joiner never refuses a half, so the partner always gets past the halves waiting ahead of it on the input belt. `workers` limits how many pairs are worked at once. A pair stops waiting when it meets, then waits for a free worker and works for `ticks`.
- `copy` takes each field from the consumed event, or from the joined event when the consumed event lacks it. Either side may supply it at any of its [versions](#schema-versions). At run time the pair fails with reason `schema` only when neither event's own version has a copied field. The produced event names the consumed event as its cause and the other as `joined`, so its key and correlation follow the consumed event.
- A join recipe only produces. It has no `forward` and no `where`.
- A join takes every event of both its types, so a later recipe that consumes either type never runs, and the loader rejects it. It also rejects a join behind a recipe that takes every event of one of its types.
- A failed pair retries as one job, and the inspector shows its failures and retries on both events. When its retries run out, `exhausted` drops or routes both events. Faults read the consumed event: its type, its `where` fields and its key.
- With several joiners behind one broker, both halves of a pair must reach the same joiner. A competing broker splits them, and the halves expire. Put a partitioned broker in front and give both event types the join field as `partitionKey`. That is co-partitioning. Without a `partitionKey`, each event is partitioned by its own idempotency key, and the halves still split.
- A redelivered half arrives after its pair is done, waits, and expires. Put no publisher duplicates upstream of a join, or allow for the expired copies in the level's constraints.
- The map draws waiting halves on a tray above the machine, with a bar for the window each has left. The `joined` and `expired` hint tags fire when halves pair and when one expires.

### Circuit breakers

`failures.breaker` stops a machine from calling a downstream that keeps failing.

```ts
failures: { maxAttempts: 4, backoff: { fixed: 2 }, exhausted: { route: "dlq" }, breaker: { opensAfter: 3, cooldown: 20 } },
```

- The breaker starts closed. After `opensAfter` failed attempts in a row it opens. A success resets the count.
- An open breaker refuses every event at the input belt, which pushes back upstream. A join half still gets in, so its partner is never stuck behind the breaker, and the pair waits for the breaker to let it work. Retries whose wait is over stay held. Attempts that were already running finish, and their failures do not extend the cooldown.
- After `cooldown` ticks it goes half-open and lets one probe through: the held retry in the lowest worker slot, or else the next event a recipe takes. While the probe runs, everything else waits. A probe that succeeds closes the breaker. A probe that fails uses up one of that event's attempts and opens the breaker again.
- `opensAfter` must be below `maxAttempts`, so an event whose attempts fail in a row opens the breaker before it runs out. The loader rejects it otherwise. The count is the machine's, not the event's. With several workers, another event's success can reset it between one event's failures, so the event whose failure opens the breaker may have no attempt left. Another held retry, or the next event, is then the probe.
- Only fault failures count. A [schema failure](#schema-versions) is bad data, not a downstream problem, so it never opens a breaker.
- A join pair is one job, so it is one probe.
- The map tags an open breaker "breaker open" with a timer for the cooldown left, and a half-open one "half-open". The `breakerOpened` and `breakerClosed` hint tags fire when it opens and closes. A held retry records `retrying` again when it resumes, at the tick it really resumed.

A breaker turns an outage into a few dead letters instead of one per event, because the events that arrive while it is open wait on the belt instead of using up their attempts. Pair it with an [outage window](#faults) and `maxDeadLettered`, and declare a second kind without the breaker as the counterexample.

### sink

```ts
Ledger: { archetype: "sink", accepts: ["PaymentCaptured"], ticksPerEvent: 1, role: { kind: "external", dedupe: "idempotencyKey" }, title: "...", doc: "..." }
```

- `accepts` limits event types. A sink refuses the others, which blocks the belt. Omit it to accept everything.
- An `external` sink applies each event. A key it has already seen is a duplicate: `dedupe: "idempotencyKey"` ignores it, and `"none"` applies it again, which fails `noDuplicateEffects`.
- A `deadLetter` sink parks events. They count against `maxDeadLettered`, not against `noLoss`.

## Levels

`scenarios` lists the levels in play order. A pack needs at least one.

```ts
{
  id: "when-payments-fail", title: "...", brief: "Markdown shown before the level.",
  debrief: "Markdown shown when the level is won.",
  seed: 3, maxTicks: 900,
  map: ["............", ".S........L.", "............"],
  legend: { S: { kind: "FlakyStorefront", facing: "east" }, L: { kind: "Ledger", facing: "east" } },
  unlocked: ["belt", "PaymentService", "DeadLetterQueue"],
  budget: { PaymentService: 1 },
  faults: [...], goals: [...], constraints: [...], hints: [...],
  solution: { map: [...], legend: {...} },
  counterexamples: [{ why: "...", map: [...], legend: {...} }],
}
```

`debrief` is optional. Use it to state the lesson in one or two sentences, in your company's words. The player reads it on the result card right after they win, next to their time and the reference solution's time.

### Maps

Each string is a row, and every row has the same length.

| Character | Meaning |
| --- | --- |
| `.` | Empty floor. |
| `#` | Wall. |
| `>` `<` `^` `v` | A belt facing east, west, north or south. |
| anything else | Looked up in `legend`: `{ kind, facing, locked? }`. Map entries are locked unless `locked: false`. |

A belt passes events to the cell it faces. It accepts from behind and from both sides, alternating between feeders at a merge. Buildings that touch connect directly: an out side that faces another building's back feeds it. Belts move one event per tile, one tile every `belt.ticksPerTile` ticks.

`solution` and each counterexample are overlays the same size as the map. `.` keeps the map cell. The others place onto empty floor and must use `unlocked` kinds within `budget`. A map building with `locked: false` counts against `budget` too, because the player can move it, so the map alone must fit the budget. The solution must win. A counterexample must lose, and its `why` says which mistake it proves the level punishes. Add one for every wrong answer a player is likely to try. A level whose wrong answer also wins teaches nothing.

### Faults

Faults describe the environment, not the code. Each fault names machine `kinds`, and optionally an `event` type and a `where` on it. `chance` defaults to always, which makes a poison message. `timing: "beforeEffect"` fails the attempt with no output. `"afterEffect"` emits the outputs and then fails, so the retry produces them again: new event ids with the same idempotency key.

For each attempt, the first fault in list order whose roll hits applies. Put always-on faults first, so a poison event cannot get a lucky `afterEffect` success.

`during: { from, until }` makes a fault an outage. It applies only to attempts that finish at a tick from `from` up to, but not including, `until`. Both are whole ticks, and `from` must be less than `until`. Omit `chance` for a full outage.

```ts
faults: [{ kinds: ["WebhookSender"], timing: "beforeEffect", during: { from: 50, until: 200 } }],
```

Rolls hash the seed, the fault's index, the event's idempotency key, and the attempt number. They never depend on where buildings are or on the tick. Without `during`, a player's layout gets exactly the luck the reference solution got, so a level that passes `pack:check` is fair for every correct layout. With `during`, the window is the same for every layout, but which events fall inside it depends on when the layout gets them to the machine. A slower layout can push different events into the outage (ADR 0003). An outage level needs a counterexample for the layout that waits it out on a long belt, and a `maxLatency` constraint that makes that layout lose. Changing `seed` changes the luck. A seed is an integer from 0 to 4294967295 (2^32 - 1), and every seed in that range rolls different luck.

### Goals and constraints

A goal counts first-time deliveries at an external sink: `{ deliver: 20, type: "PaymentCaptured", at: "Ledger" }`. Omit `type` or `at` to count any.

| Constraint | Violated when |
| --- | --- |
| `noLoss` | Any event is dropped. Dead-lettered events are not lost. |
| `noDuplicateEffects` | An external sink without dedupe applies a key twice. |
| `maxDeadLettered`, `n` | More than `n` events are dead-lettered. |
| `maxLatency`, `ticks`, optional `type` | An external sink applies an event more than `ticks` after its root event was created. A duplicate the sink applies counts. A duplicate it ignores applies nothing and does not count. |
| `inOrder`, optional `at`, optional `per` | A sink applies events from one source building out of their publish order. With `per: "partitionKey"`, only events with the same partition key value are compared, so cross-key interleaving is allowed. The value is the delivered event's own `partitionKey`, or else the nearest one on its causal chain, so an unkeyed event a consumer produces after a partitioned broker is checked by the key the broker routed its cause by. A type that declares its own `partitionKey` is checked by that field, so key a downstream type on the same field when its order matters per that field. Order is still the root's publish order. An event with no partition key anywhere on its chain falls into one group per source, so the check then equals the default `per: "source"`. A duplicate the sink ignores applies nothing and is not checked. |

A violated constraint loses the level at once. The level is won when every goal is met and the factory has settled: every finite source has emitted its count and no event is left on a belt or in a building. This waits out a late duplicate or drop. A factory that never settles is decided at `maxTicks`: won if every goal is met, lost otherwise.

### Traffic spikes and endless runs

`traffic: { every, length, factor, growth }` makes every source in the level emit faster in spikes. Spike k, counted from 0, starts at tick `every * (k + 1)` and lasts `length` ticks. During it a source emits `factor + k * growth` times as often, keeping the fractional rate. A source has one front side, so past one event a tick the extra events cannot leave it: a `whenBlocked: "drop"` source drops them, and a `"wait"` source sends one a tick. A stream comes due at most 16 times a tick, however large the factor grows. Between spikes each source keeps its own `every`. `every` is a whole number of at least 2, `length` is at least 1 and less than `every`, `factor` is at least 1 and `growth` is at least 0.

```ts
traffic: { every: 120, length: 50, factor: 2, growth: 0.5 },
endless: true,
```

The schedule is the same for every layout, and the payload and duplicate rolls still key on each stream's count. A traffic level teaches capacity: one consumer keeps up between spikes and falls behind in one. Pair it with `maxLatency` and with a source that has `whenBlocked: "drop"` and a `noLoss` constraint, so a line that falls behind loses. With `whenBlocked: "wait"` the source slows down to match the line and nothing breaks.

`endless: true` offers the player an endless run of the level: the same map and palette with no `maxTicks`, which ends when a constraint breaks and scores the ticks survived. Surviving to `maxTicks` with every goal met counts as winning the level. In `pack:check` an endless level is an ordinary level, so its reference solution must win at `maxTicks` and its counterexamples must lose before then. The loader rejects an endless level whose map or palette has a source stream with a `count`, because a source that runs out would settle the factory and end the run. Give the spikes `growth` above 0 so a good line still breaks eventually, or the endless run never ends.

### Hints

`{ when: { tick: 60 }, text }` fires at a tick. `{ when: { on: "stalled", kind: "PaymentService" }, text }` fires the first time that telemetry tag appears, optionally only for one kind. Tags: `emitted`, `accepted`, `produced`, `failed`, `retrying`, `deadLettered`, `dropped`, `delivered`, `duplicateApplied`, `duplicateIgnored`, `outOfOrder`, `keyOutOfOrder`, `joined`, `expired`, `breakerOpened`, `breakerClosed`, `stalled`, `unstalled`. The run's own records (`objectiveProgress`, `hint`, `finished`) are not hint tags, and the editor and loader reject them.

## When a check fails

| Report | Usual fix |
| --- | --- |
| Solution lost, out of time, goals short | Raise `maxTicks`, lower goal counts, or speed up the slowest building (`ticks`, `workers`, `ticksPerEvent`). |
| Solution lost to `maxDeadLettered` or `noLoss` | Read the last telemetry. Raise `maxAttempts`, lower a fault `chance`, or change `seed`. Keep the level's lesson. |
| Solution lost to `noLoss` or `maxLatency` in a traffic spike | Lower `factor` or `growth`, lengthen the gap between spikes (`every`), or raise the solution's capacity with more `workers` or a larger `budget`. |
| Counterexample won | The level does not punish that mistake. Tighten a goal or add the constraint the mistake should break. |
| A consumer dead-letters events with reason `schema` | The event's version lacks a field the recipe copies. Add an upcaster in front of the consumer, route the old version elsewhere with `where: { version }`, or stop copying the dropped field. |
| Solution lost to `maxDeadLettered` during an outage | Lower `opensAfter` or raise `cooldown`, so fewer events use up their attempts while the downstream is down. |
| Placement errors at load | The overlay places onto a cell the map already uses, uses a kind missing from `unlocked`, or exceeds `budget`. Unlocked map buildings count against `budget`. |

Use `--json` when the last lines are not enough. Each run's `tailText` names the building as `Title@x,y` and the event by its key field.
