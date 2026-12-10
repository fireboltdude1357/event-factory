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

These are the data shapes each engine PR adds. All are additive. A pack that does not use them loads and runs exactly as before, so no existing pack breaks. The design council (Opus 5.5, Fable 5.2, GPT-6.2 Sol and Gemini 4 Neon, scores 7, 6, 7 and 6) found two deadlocks and three gaps in the first draft. This section is the corrected design, and D6 to D10 record what changed.

### E1. Partitioned brokers and per-key ordering

- An event type may declare `partitionKey: "<field>"`, the field whose order matters, such as `accountId` or `conversationId`. It is separate from `key`, which names one business operation.
- A broker may declare `delivery: "partitioned"` with `partitions: n`. An event's partition is a stable hash of the JSON of its partition key value, without the event type, modulo `n`. Two event types with the same key field and value therefore land in the same partition, which a join needs. An event type with no partition key is partitioned by its idempotency key. A partition belongs to a linked out side by `partition mod linkedSides.length`, over the linked sides in the order front, left, right. With no side linked, the buffer holds. With more consumers than partitions, the extra consumers sit idle.
- The broker keeps one FIFO buffer of `capacity`, shared by its partitions. Each tick, each linked side that can be claimed takes the earliest buffered parcel whose partition it owns. Parcels of one key therefore leave the broker in order. Linking a consumer mid-run moves partitions, which is the rebalance, and can reorder keys in flight.
- Order can still break after the broker. A consumer with `workers > 1`, or one that retries a key while another slot finishes the next event, reorders that key. `docs/pack-authoring.md` says so, and a partition consumer in a level runs `workers: 1`.
- The `inOrder` constraint gains `per: "source" | "partitionKey"`, default `"source"`. A sink keeps two watermarks: the highest root seq per source, as today, and the highest root seq per source and partition key value. The key value comes from the root event's payload. A root event with no partition key falls into one empty-key group, so per-key checking then equals per-source checking. A per-key inversion records a new tag, `keyOutOfOrder`, beside the existing `outOfOrder`, and `Metrics` counts each tag separately. Ignored duplicates apply nothing, so neither check reads them.
- The map flashes an order violation only for a tag that one of the level's constraints watches, so harmless cross-key interleaving in a partitioned level stays quiet.
- The map draws a partitioned broker as its own shape. The inspector shows the partition count and which side owns which partitions.

### E2. Schema versions

- An event type keeps `fields` and `version` as its current schema, which producers stamp. It may add `versions: { 1: { phone: "string", ... } }`, the full field set of each older version. The inspector derives the diff between consecutive versions. There is no diff syntax to fold.
- A field keeps one type across all versions, and every `key` and `partitionKey` field exists in every version. The loader rejects anything else.
- A source payload may set `version` to an older version, and it must then supply exactly that version's fields.
- `copy` and `where` are checked against the union of the consumed type's fields over all versions, in the editor and in the loader. The produced event must be covered at its stamped version. A recipe that copies a field only an old version has therefore loads, and that is the "old consumer" a level needs.
- At run time a machine checks the consumed event's own version before anything else, including fault rolls. If a copied field is missing, the attempt fails with `reason: "schema"` and the missing field. A schema failure can never succeed, so it skips retries and goes straight to `exhausted`, and a breaker does not count it. Nothing is minted for a failed attempt.
- An upcaster is a recipe that consumes the old version and produces the same type at the current version, with `set` filling the new fields. Its output has the same idempotency key as its input. A parcel counts as a duplicate only when an earlier event with its key is not one of its ancestors, so an upcast event is not drawn as a duplicate.
- `pnpm --filter @event-factory/engine bench:types` stays within 50% of its time on H0, measured on the same machine.

### E3. Windowed joins

- A machine recipe may declare `join: { type: "<other event>", on: "<field>", within: <ticks>, expired: "drop" | { route: "<port>" } }`. The recipe consumes `consume` and pairs each one with an event of `join.type` that has the same `on` value. Both types have the field with the same type, the two types differ, the recipe only produces (no `forward`), and it has no `where`. Recipe matching checks `join.type` as well as `consume`.
- Waiting halves sit in a window list beside the worker slots, bounded only by `within`. A machine never refuses a half of a join, so the second half always reaches its partner, whatever the first half's batch delay. An arriving half pairs with the oldest waiting half of the other type with the same `on` value. The pair's clock stops at that moment. The pair then needs a free worker and works for `ticks`, so `workers` limits paired work, not the window.
- `copy` takes each field from the consumed event, and from the joined event when the consumed event lacks it. The produced event's origin names the consumed event as `by` and the partner as `joined`. The children index records the produced event under both parents, and a trace walks the result as a graph without repeats. Correlation and root order follow `by`.
- `holding()` returns both parcels of a pair while it waits or works, so conservation holds. A successful pair emits two `consume` intents. An exhausted pair routes both parcels to the exhausted port.
- When a window expires, the waiting half is dropped or routed to the named port through the outbox. Telemetry records the pair (`joined`) and the expiry (`expired`), and both are hint tags.
- A redelivered half arrives after its pair is done and then expires. A level with a join puts no publisher duplicates upstream of it, or allows for them in its constraints.
- Settlement uses this with E1. Two joiners behind a competing queue miss pairs, and a partitioned broker keyed on the join field makes the halves meet. That is co-partitioning.

### E4. Circuit breakers and outage windows

- A fault may declare `during: { from, until }`. It then applies only to attempts that finish at a tick `t` with `from <= t < until`. Rolls inside the window still hash the event's identity. See D4.
- A machine may declare `failures.breaker: { opensAfter: n, cooldown: ticks }`. The loader rejects `opensAfter >= maxAttempts`, because the failure that opens the breaker would otherwise exhaust its event and leave nothing to probe.
- The breaker has three states. **Closed** counts failed attempts in a row, and a success resets the count. At `n` it opens. **Open** refuses new parcels, which pushes back, and holds slots in backoff past their resume tick. Attempts that were already running finish, and their failures do not reopen or extend it. After `cooldown` it goes **half-open** and lets one probe through: the held retry with the lowest slot index, otherwise the next accepted parcel that matches a recipe. While the probe runs, the machine refuses parcels and holds the other retries. A successful probe closes the breaker. A failed probe counts as an attempt and opens it again.
- Schema failures (E2) never count toward `opensAfter`.
- Telemetry adds `breakerOpened` and `breakerClosed`, and both are hint tags. A retry held open records its real resume tick. The map shows an open breaker on the building.
- An outage level pairs the outage with `maxLatency`, and has a counterexample that routes events through a long belt to wait out the outage without a breaker.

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
| 2026-12-10 | D4. Outage windows key on the tick an attempt finishes | An outage is a scheduled condition of the environment, not luck. Every layout sees the same window. Which events fall into it depends on the layout, and that is the lesson a breaker teaches. Rolls with `chance` still hash event identity | E4, to be recorded as `docs/decisions/0003-outage-windows.md` (E3 took 0002) | open |
| 2026-12-10 | D5. A join is machine configuration, not a fifth archetype | It pairs two inputs and produces through the same ports, retries and outbox a machine already has. ADR 0001 asks for configuration when it fits. All four council seats agreed | E3 design above | open |
| 2026-12-10 | D6. Join halves wait in a window list, not in worker slots | Every building has one input belt. Halves in slots fill the machine, the machine refuses the next half at the belt head, and the partner never arrives. Opus, Fable and Gemini each found this deadlock | council replies in this thread | design changed |
| 2026-12-10 | D7. Per-key order gets its own watermark and its own tag, `keyOutOfOrder` | With one watermark per source, arrivals A3, B5, A2 compare A2 with B5 and miss the inversion within A. A shared tag would also flash on harmless cross-key interleaving | council replies | design changed |
| 2026-12-10 | D8. Schema versions are full field sets, and `copy` checks the union of versions | Checking `copy` against one field set rejects the old consumer the lesson needs at load time. Full sets avoid folding diffs at the type level, which would strain `bench:types`. Type changes across versions are cut because no pack uses them | council replies | design changed |
| 2026-12-10 | D9. A schema failure skips retries and does not count toward a breaker | A poison message never succeeds. Counting it would open a breaker and stop the line over bad data, which teaches the wrong lesson | council replies | design changed |
| 2026-12-10 | D10. The breaker has explicit half-open probe rules, and the loader rejects `opensAfter >= maxAttempts` | Without a defined probe, a machine that dead-letters the event that opened its breaker has nothing to probe and stays open forever | council replies | design changed |
| 2026-12-10 | D11. A partitioned broker's capacity stays shared by its partitions | A per-partition capacity would not stop one hot key from blocking the others, because every building has one input belt and a refused head blocks it | E1 design above | open |
