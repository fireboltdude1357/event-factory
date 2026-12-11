# Discovery

Discovery ends with an **inventory**: the events, the buildings, and the lessons, each lesson tied to the rule that enforces it. Write it in the PR description, because a reviewer checks the pack against it.

## Porting a real system

### Scan the code

Search the target codebase and its infrastructure config. Each hit becomes an event type, a kind or a fault.

| Look for | Search terms | Becomes |
| --- | --- | --- |
| Producers | `produce`, `publish`, `send`, `KafkaTemplate`, `SendMessage`, `PutEvents`, `ServiceBusSender`, webhook senders | A `source`, or a machine's emit |
| Consumers | `@KafkaListener`, `subscribe`, `consumer`, `ReceiveMessage`, `ServiceBusProcessor`, webhook routes, `handler` | A `machine` recipe |
| Topics and queues | Terraform or Helm topic and queue resources, `partitions`, `MessageGroupId`, consumer group names, subscription filters | A `broker` and its `delivery` |
| Ordering | the key passed to `produce`, FIFO groups, `partitionKey`, per-entity locks | `partitionKey` on the event type |
| Event schemas | Avro, Protobuf, JSON Schema, schema registry subjects, `version` fields, `@Deprecated` fields | `fields`, `version`, `versions` |
| Retries | `maxAttempts`, `retry`, `backoff`, `RetryTemplate`, resilience4j, Polly, redrive policies | `failures.maxAttempts` and `backoff` |
| Dead letters | `dlq`, `dead-letter`, `parking`, `poison`, redrive targets | A `deadLetter` sink and `exhausted: { route }` |
| Idempotency | `Idempotency-Key`, unique constraints, `ON CONFLICT`, `upsert`, processed-event tables | `key` on the event and `dedupe` on the sink |
| Circuit breakers | `CircuitBreaker`, `opensAfter`, `failureRateThreshold`, `halfOpen` | `failures.breaker` |
| Outbox and CDC | `outbox` tables, Debezium connectors, transaction log readers | An outbox kind and a relay kind |
| Joins and reconciliation | matching jobs, `reconcile`, settlement files, timeouts waiting for a second event | A join recipe and an exceptions sink |
| Batch jobs | cron schedules, nightly files, `@Scheduled` | A source with `every`, or a forwarding machine with long `ticks` |

Record the numbers you find: concurrency, retry counts, timeouts, partition counts and batch delays. Scale them to ticks so their ratios survive. A consumer that takes three times as long as its neighbour should take three times the ticks.

### Ask the human

Code shows the happy path. Incidents show the lessons. Ask in one round:

1. Which incidents or postmortems involved events: duplicates, lost messages, ordering bugs, poison messages, outages, schema changes?
2. What does a new engineer get wrong first?
3. Which flows must keep order, and per what key?
4. Which external systems dedupe, and on what?
5. What happens today when a downstream is down for an hour?
6. Which systems must not appear in the pack, and which names are internal?

### Confidentiality

The five packs in this repo describe invented systems. A real company's pack carries its internal names and docs. Ask the human where the pack lives before you commit it. `EVENT_FACTORY_PACK` and `pnpm pack:check` both accept a pack directory outside this repo. Link `packs/node_modules` into that directory as `node_modules` so its engine import resolves, as `proveExport` in the verify skill's `drive.mjs` does.

## Designing from scratch

Pick a system whose lessons the existing packs do not already teach, or that teaches them in a domain a new audience knows. What each pack covers:

- `order-processing`: consumers, topic or queue, routing, retries with a DLQ, traffic spikes and an endless run.
- `cdc-ledger`: change data capture, per-row order, idempotent projections, schema evolution with an upcaster, the outbox, tombstones.
- `payment-webhooks`: redelivery and dedupe, reply fast, events out of order, an outage with a breaker, an API version upgrade.
- `realtime-messaging`: per-conversation order, partitions and idle workers, a lane for low-value traffic, fanout to devices, push when offline.
- `settlement`: reconciliation as a join, batch delays, an exceptions queue, co-partitioning, per-account order with retries.

Write a short premise as the file's header comment ("An invented ... "), then list four or five lessons and order them so each level adds one mechanic. The first level teaches one building on a straight line.

## The inventory

```md
| Lesson | Wrong layout a player tries | Mechanic | Rule that makes it lose | Level |
| --- | --- | --- | --- | --- |
| Each row's changes stay in order | Work queue in front of two projectors | partitioned broker, `partitionKey: accountId` | `inOrder` per partition key, `maxLatency` | one-row-in-order |
```

Add the events (name, key, partition key, versions) and the kinds (archetype, what it consumes and produces, and the variant each naive kind models). A lesson with no wrong layout that loses is not a level. Cut it or find the rule that would make the mistake lose.

## What the engine does not model

Aggregation across events, arithmetic on payloads, a field whose type changes between versions, broker lease redelivery and a scheduled consumer rebalance. A lesson that needs one of these is engine work. Drop the lesson, or follow the engine job in `AGENTS.md` and record the decision in `docs/decisions/`.
