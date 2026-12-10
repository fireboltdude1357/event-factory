# Event Factory v2

Status: shipped. All 12 PRs merged into `main` on 2026-12-10. Owner: the orchestrating agent in this branch's T3 thread. Started 2026-12-10.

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
- [x] **E1.** PR #5. Three crev rounds, the last clean. New engine tests prove four things. A partitioned broker keeps per-key order where a competing broker breaks it. Extra consumers past the partition count stay idle. Relinking moves partitions. `inOrder per partitionKey` passes where `per source` fails. The H0 checks still pass.
- [x] **E2.** PR #6. Three crev rounds. The round-3 fix (an upcast through another type) has had no review round. Engine tests prove that a v2 event missing a copied field fails with `reason: "schema"` and reaches the DLQ, that an upcaster turns v1 into v2, and that the loader rejects a source payload missing a field of its version. `bench:types` stays within budget.
- [x] **E3.** PR #7. Three crev rounds. The round-3 fixes and the timing-test change have had no review round. Engine tests prove that pairs join and emit, that a window expires to its port, that conservation holds with parcels waiting in windows, and that two joiners behind a competing queue miss pairs where a partitioned broker does not.
- [x] **E4.** PR #9. Three crev rounds, the last clean. Engine tests prove that an outage window fails only the attempts inside it, that a breaker opens after `n` failures and refuses new parcels, and that a level with an outage keeps the DLQ under its limit with a breaker and goes over it without one.
- [x] **P1 to P4.** P1 is PR #8, P2 is PR #10, P3 is PR #11 and P4 is PR #12. Each closed every loophole crev found, and each ended on a clean round. `pnpm pack:check packs/<name>` exits 0 with at least one written counterexample per level. `drive.mjs --flow levels` with `EVENT_FACTORY_PACK=packs/<name>` passes, and the screenshots show every level complete.
- [x] **W1.** PR #4. Three crev rounds. One 10-line fix since round 3 has had no review round. A drive builds a level in the editor, runs the in-browser check (the solution wins and the counterexample loses), plays it, and exports it. The export loads through `pack:check`.
- [x] **W2.** PR #14. Three crev rounds, the last clean. An endless level's reference solution survives to `maxTicks` in `pack:check`, and its counterexample dies first. In the app, the run continues past `maxTicks` and shows ticks survived.
- [x] **W3.** PR #13. Three crev rounds, the last clean, plus a one-line card-header fix after it. A drive opens the app with no `EVENT_FACTORY_PACK`, sees five packs, and plays a level from two of them.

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
| 2026-12-10 | D12. The engine PRs were built in parallel, then restacked before anything was pushed. Later fixes reach the PRs above by merge, never by rebase | Rebasing a pushed branch needs a force-push, which needs Tanner's approval. Merges keep every PR's diff correct against its base | PRs #5, #6, #7 and #9 | done |
| 2026-12-10 | D13. P4 is `packs/payment-webhooks`, not `stripe-webhooks` | The game names no real company. The pack models Stripe-style delivery in generic words, like the other packs | P4 brief | done |
| 2026-12-10 | D14. Every PR goes through crev's manual review, up to three rounds | `crev queue class` puts each one in the ship lane: a personal repo at tier 2 to 6, below the escalation tier of 9 | `crev queue class` output per PR | done |
| 2026-12-10 | D15. A redo is decided by lineage. An event continues the operation of its nearest ancestor with the same key, and is a duplicate only when that ancestor was one or was already continued | Three review rounds on PR #6 found cases the depth rule got wrong: a v2 root before a v1 upcast, chains that overtake, and an upcast through another type. Lineage covers all three, and the walk stops at the first event with the key | PR #6 commits 611ab6a and 652c376 | done |
| 2026-12-10 | D16. Per-key order is checked by the nearest partition key on the event's causal chain | The broker routes by the delivered event's key. An unkeyed event made after the broker inherits its cause's key. A type that declares its own key is checked by that one | PR #5 commits c52a248 and 447569b | done |
| 2026-12-10 | D17. The level editor paints on the board. The text-first variant lost | Typed by hand, the text variant loaded a level with no issues and a building in the wrong cell. Both variants are on branch `w1-editor-variants` | PR #4 | done |
| 2026-12-10 | D18. An open breaker still takes join halves into the window and holds only the pair's work | Refusing a half let its partner's window expire, which breaks D6 | PR #9 commit 405e0d2 | done |
| 2026-12-10 | D19. The endless mode is a `traffic` spike schedule plus an `endless` flag. `pack:check` proves survival to `maxTicks`, and the app plays on past it | The engine change stays small, and a schedule by tick already fits ADR 0003 | W2 brief | open |
| 2026-12-10 | D20. After a rate-limit outage killed six workers, each restart began from what its predecessor left, and no more than four workers ran at once | The outage hit every Claude session on the account. Fewer parallel workers kept the run under the limit, and the partial work survived in each worktree | worker threads for P1 to P4, E3 and W2 | done |
| 2026-12-10 | D21. The join timing test runs twice the halves under a 15 s limit | Its 2 s limit timed out on a loaded machine while the code was fine. At the new size keyed pairing took 3.7 s and the old rescan 47.6 s, so load no longer fails it and the rescan still would | PR #7 commit 5b1ea47 | done |
| 2026-12-10 | D22. Branch `v2/integration` merges every PR, and the goal is checked there | The PRs stack and fork, so only a merge of all of them shows that the five packs, the engine and the web app work together | `v2/integration` | done |
| 2026-12-10 | D23. With `EVENT_FACTORY_PACK` set the app opens that one pack as before, and with it unset the root is the pack shelf | Existing verify flows and pack ports keep working, and a plain `pnpm dev` shows every pack | PR #13 | done |
| 2026-12-10 | D24. Traffic spikes shorten a source's interval fractionally, with no rounding | Rounding to whole ticks stopped spikes from growing once a source reached one event per tick, while the badge kept climbing. A cap would have let a line that keeps up with one event per tick survive forever | PR #14 commit 68bf41e | done |
| 2026-12-10 | D25. Settlement's nightly-file level accepts a second-pass reconciler as a correct answer | Feeding the short window's exceptions into the long one is a real matcher design, it is not the naive first try, and its total wait still covers the batch delay | PR #11 description | done |
| 2026-12-10 | D26. The web line (#4, #13) and the engine line (#14) conflict in the app's routing and level screen, and `v2/integration` holds the one resolution | Endless runs live under the shelf's routes as `#/<pack>/<level>/endless`. `git rerere` recorded the resolution, so the second line to merge into `main` can reuse it | `v2/integration` merge commit and 6f34f92 | done |
| 2026-12-10 | D27. The goal holds on `v2/integration` at 6f34f92 | `pnpm typecheck` passes. `pnpm test` passes 175 of 175, including the test that proves every level of every pack, requires a written counterexample per level and replays each layout from one seed. `pack:check` passes all 25 levels in five packs. The levels drive plays every level of the four new packs to Level complete, the shelf drive passes 22 of 22, and `--flow all` passes 56 of 56 | verify runs on `v2/integration` | done |
| 2026-12-10 | D28. Merged in Tanner's order, with merge commits: the engine line (#3, #5, #6, #7, #9, then #8, #10, #11, #12, #14), then #4, then #13 | Merge commits keep each stacked PR's history, so every retargeted PR merged clean. #4 and #13 took `main` in first: #4 by a resolution for the editor plus endless mode, #13 by `v2/integration`'s. `main` then matched `v2/integration` except for this plan doc. On `main`, `pnpm test` passed 175 of 175, `pack:check` passed all 25 levels, and the shelf drive passed 22 of 22 | PRs #3 to #14, main f1dcdcc | done |
