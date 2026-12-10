# Event Factory v2

Status: in progress. Owner: the orchestrating agent in this branch's T3 thread. Started 2026-12-10.

## Goal

Grow the engine and go from one pack to five.

The run is done when all of these hold at the head of the stack:

1. `pnpm pack:check packs/<name>` exits 0 for all five packs. Every level's reference solution wins.
2. Every level of every pack has at least one counterexample the pack wrote itself, beyond the bare map, and it loses. `packages/cli/test/packs.test.ts` fails when a level has none.
3. The determinism test runs every level of every pack twice from the same seed and gets identical telemetry.
4. `pnpm typecheck` and `pnpm test` pass.
5. The verify skill's `--flow levels` drive plays every level of each new pack to `Level complete` in the real web app, with screenshots in the pack's PR.

## What was on the menu and what happened to it

| Item | Call | Why |
| --- | --- | --- |
| Per-key partition ordering | Build first (E1) | Three of the four new packs need it: messaging, CDC and settlement. |
| Payload diffs for schema evolution | Build (E2) | CDC and webhooks both teach breaking and non-breaking schema changes. |
| Windowed joins | Build (E3) | Settlement is a reconciliation pack, and reconciliation is a join. This is the riskiest engine change, so it starts in the first wave. |
| Circuit breakers | Build (E4) | Webhooks teaches a downstream outage. It needs a time-window fault, which is a new idea for the determinism rule (see D4). |
| Consumer-group rebalancing | Folded into E1 | A partitioned broker assigns partitions over the consumers linked right now. Linking or unlinking a consumer mid-run moves partitions, which is a rebalance, and reorders keys in flight. A scenario-driven rebalance would need a timed topology change that no pack lesson needs yet. |
| Four new packs | Build (P1 to P4) | Each stacks on the lowest engine PR it needs. |
| In-browser level editor | Build (W1) | Two structurally different variants behind a switcher, and the PR keeps the winner. |
| Endless traffic-spike mode | Build last (W2), cut first | It is mostly web work. It is the first thing to cut if time runs short. |
| Pack shelf (pick a pack in the app) | Added (W3) | With five packs, the app should list them instead of needing `EVENT_FACTORY_PACK` per dev server. Small. |

## Landing order and dependencies

Every PR is rebased onto `origin/main` or onto the PR below it. Nothing merges without Tanner's disposition.

```
main
└─ H0  test: every pack proves every level (plan, all-packs test, determinism per pack)
   ├─ E1  feat(engine): partitioned brokers and per-key ordering
   │  ├─ P1  feat(packs): realtime-messaging
   │  └─ E2  feat(engine): schema versions with field diffs
   │     ├─ P2  feat(packs): cdc-ledger
   │     └─ E3  feat(engine): windowed joins
   │        ├─ P3  feat(packs): settlement
   │        └─ E4  feat(engine): circuit breakers and outage windows
   │           ├─ P4  feat(packs): stripe-webhooks
   │           └─ W2  feat: endless traffic-spike mode
   ├─ W1  feat(web): level editor
   └─ W3  feat(web): pack shelf   (after P1 to P4, rebased onto the top of the stack)
```

E1, E2 and E3 are built in parallel from H0 in separate worktrees. They touch shared files (`pack/model.ts`, `pack/load.ts`, `pack/authoring.ts`, `inspect.ts`, docs), so the orchestrator restacks them in the order above and resolves conflicts. E4 starts from E3's branch, because both change `sim/archetypes/machine.ts`. W1 touches `apps/web` and moves the check logic from `packages/cli` into the engine, so it runs beside the engine work.

### File ownership while workers run in parallel

| Worker | May edit |
| --- | --- |
| E1 | `packages/engine/**`, `packages/cli/**` (output text only), `apps/web/src/**` (drawing and inspector for the new shape), `docs/**`, `packs/order-processing/**` only if a test needs it |
| E2 | same as E1 |
| E3 | same as E1 |
| W1 | `apps/web/**`, `packages/cli/src/pack-check.ts`, `packages/engine/src/check.ts` (new), `packages/engine/src/index.ts`, `.agents/skills/verify/**` |
| P1 to P4 | `packs/<their pack>/**`, plus a feature recipe in `.agents/skills/verify/references/` if the drive needs one |

## Engine design

These are the data shapes each engine PR adds. All are additive. A pack that does not use them loads and runs exactly as before, so no existing pack breaks.

### E1. Partitioned brokers and per-key ordering

- An event type may declare `partitionKey: "<field>"`, the field whose order matters, such as `accountId` or `conversationId`. It is separate from `key`, which names one business operation.
- A broker may declare `delivery: "partitioned"` with `partitions: n`. An event's partition is a stable hash of its partition key value modulo `n`. An event type with no partition key is partitioned by its idempotency key. A partition belongs to a linked out side by `partition mod linkedSides.length`, over the linked sides in the order front, left, right. With more consumers than partitions, the extra consumers sit idle. That is a Kafka lesson the messaging pack teaches.
- The broker keeps one FIFO buffer of `capacity`. Each tick, each linked side that can be claimed takes the earliest buffered parcel whose partition it owns. Parcels of one key therefore leave in order. Linking a consumer mid-run moves partitions, and keys in flight can reorder. That is the rebalance.
- The `inOrder` constraint gains `per: "source" | "partitionKey"`, default `"source"`. With `"partitionKey"`, a sink checks root order per source and partition key value. The `outOfOrder` telemetry record says whether the two events shared a partition key, so one record serves both checks.
- The map draws a partitioned broker as its own shape, and the inspector shows the partition count and which side owns which partitions.

### E2. Schema versions with field diffs

- An event type may declare `versions: [{ version: 2, add: { email: "string" }, remove: ["phone"], doc }]`. The `fields` block is version 1. Each entry applies, in order, to the field set of the version before it. A field that is removed and added in the same entry changes type.
- Producers stamp the latest version. A source payload may still set `version` to an older one, and it must then supply the fields of that version.
- A machine whose recipe copies a field that the consumed event's version lacks, or whose value has the wrong type for the produced event, cannot deserialize the event. That attempt fails before the effect, every time, as a poison message does. The `failed` record carries `reason: "schema"` and the missing field. Retries and the DLQ handle it like any other failure.
- `where: { version }` already routes by version. An upcaster is a recipe that consumes the old version and produces the same type at the latest version, with `set` filling the new fields.
- The inspector shows an event type's version history as a diff and an event's payload at its own version.
- `pnpm --filter @event-factory/engine bench:types` stays within 50% of its time on H0, measured on the same machine.

### E3. Windowed joins

- A machine recipe may declare `join: { type: "<other event>", on: "<field>", within: <ticks>, expired: "drop" | { route: "<port>" } }`. The recipe consumes `consume` and pairs each one with an event of `join.type` that has the same `on` value. Both types must have the field, with the same field type.
- Whichever side arrives first waits in a worker slot for up to `within` ticks. A waiting parcel holds its slot, so `workers` is the join's window capacity, and a full machine refuses, which pushes back. An arriving parcel pairs with the oldest waiting parcel of the other side with the same `on` value. The pair then works for `ticks`, and both parcels are consumed.
- `copy` takes each field from the consumed event, and from the joined event when the consumed event lacks it. The produced event's origin names the consumed event as `by` and the partner as `joined`, so a trace shows both parents.
- When a window expires, the waiting parcel is dropped or routed to the named port. Telemetry records the pair (`joined`) and the expiry (`expired`), and both are hint tags.
- Settlement uses this with E1: two joiners behind a competing queue miss their pairs, and a partitioned broker keyed on the join field makes the halves meet. That is co-partitioning.

### E4. Circuit breakers and outage windows

- A fault may declare `during: { from, until }`. It then applies only to attempts that finish in that tick range. See D4 for how this fits the determinism rule.
- A machine may declare `failures.breaker: { opensAfter: n, cooldown: ticks }`. After `n` failed attempts in a row, the breaker opens. While it is open, the machine refuses new parcels, which pushes back, and holds retries in backoff. After `cooldown`, it lets one attempt through. Success closes the breaker. Failure opens it again.
- Telemetry adds `breakerOpened` and `breakerClosed`, and both are hint tags. The map shows an open breaker on the building.

## Packs

Every level has a reference solution and at least one counterexample written by the pack. The counterexample is the naive layout a player would try first. Each pack has four or five levels.

| Pack | Modeled on | Engine it needs | Lessons |
| --- | --- | --- | --- |
| P1 `realtime-messaging` | A chat backend: gateways, a partitioned message log, per-device fanout, push for offline users | E1 | Per-conversation order with parallel consumers. Idle consumers past the partition count. Typing indicators may drop, messages may not. Fanout to devices. Push for offline users by routing. |
| P2 `cdc-ledger` | Debezium-style change data capture from a ledger database, with an outbox | E1, E2 | Outbox instead of a dual write. Per-row order by primary key. Adding a column is safe and dropping one breaks old consumers. Upcasting. Idempotent projections. Tombstones. |
| P3 `settlement` | Card capture, clearing, bank settlement files, reconciliation, double-entry ledger | E1, E3 | Reconciliation as a windowed join. The window must cover the bank's batch delay. Co-partitioning. Per-account ordering. An exceptions queue. |
| P4 `stripe-webhooks` | Stripe-style webhook delivery to a merchant | E2, E4 | Dedupe by event id. Acknowledge fast and process from a queue. Events arrive out of order. A breaker keeps a downstream outage out of the DLQ. API version upgrades. |

## Milestones and the checks that can fail

Each milestone lands as one PR. Its check is what must pass before the PR is filed.

- [x] **H0.** `pnpm test` runs `packages/cli/test/packs.test.ts`. That test fails if any pack in `packs/` fails `checkPack`, if any level lacks a counterexample of its own, or if two runs of any level from one seed differ. `hello-event` gets its first written counterexample. The test failed on `hello-event` before that counterexample existed.
- [ ] **E1.** New engine tests prove four things. A partitioned broker keeps per-key order where a competing broker breaks it. Extra consumers past the partition count stay idle. Relinking moves partitions. `inOrder per partitionKey` passes where `per source` fails. The H0 checks still pass.
- [ ] **E2.** Engine tests prove that a v2 event missing a copied field fails with `reason: "schema"` and reaches the DLQ, that an upcaster turns v1 into v2, and that the loader rejects a source payload missing a field of its version. `bench:types` stays within budget.
- [ ] **E3.** Engine tests prove that pairs join and emit, that a window expires to its port, that conservation holds with parcels waiting in windows, and that two joiners behind a competing queue miss pairs where a partitioned broker does not.
- [ ] **E4.** Engine tests prove that an outage window fails only the attempts inside it, that a breaker opens after `n` failures and refuses new parcels, and that a level with an outage keeps the DLQ under its limit with a breaker and goes over it without one.
- [ ] **P1 to P4.** `pnpm pack:check packs/<name>` exits 0 with at least one written counterexample per level. `drive.mjs --flow levels` with `EVENT_FACTORY_PACK=packs/<name>` passes, and the screenshots show every level complete.
- [ ] **W1.** A drive builds a level in the editor, runs the in-browser check (the solution wins and the counterexample loses), plays it, and exports it. The export loads through `pack:check`.
- [ ] **W2.** An endless level's reference solution survives to `maxTicks` in `pack:check`, and its counterexample dies first. In the app, the run continues past `maxTicks` and shows ticks survived.
- [ ] **W3.** A drive opens the app with no `EVENT_FACTORY_PACK`, sees five packs, and plays a level from two of them.

## Decision trail

| Date | Decision | Why | Evidence | Result |
| --- | --- | --- | --- | --- |
| 2026-12-10 | D1. Measured the baseline before any change | Each milestone compares against it | `pnpm test` 54 passed, `pack:check packs/order-processing` 4 of 4 | green |
| 2026-12-10 | D2. The H0 test requires a written counterexample per level, and the loader does not | Requiring it in the loader would break existing packs' format. A repo test holds this repo's packs to the bar without a format change, so there is no question for Tanner | `packages/cli/test/packs.test.ts`; it failed on `hello-event` before that level got its counterexample | done |
| 2026-12-10 | D3. Consumer-group rebalancing is folded into partition assignment | Assigning partitions over the consumers linked right now gives rebalance behavior with no new construct | E1 design above | open |
| 2026-12-10 | D4. Outage windows key on the tick an attempt finishes | An outage is a scheduled condition of the environment, not luck. Every layout sees the same window. Which events fall into it depends on the layout, and that is the lesson a breaker teaches. Rolls with `chance` still hash event identity | E4, to be recorded as `docs/decisions/0002-outage-windows.md` | open |
| 2026-12-10 | D5. A join is machine configuration, not a fifth archetype | It pairs two inputs and produces through the same ports, retries and outbox a machine already has. ADR 0001 asks for configuration when it fits | E3 design above | open |
