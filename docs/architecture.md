# Architecture

The engine is a deterministic, headless factory simulation. A pack describes a company's event system as data. `loadPack` validates it once, and the rest of the engine trusts the result. Node tests, the `pack:check` CLI and the browser session drive the same `Sim`.

## Modules

| File | Owns |
| --- | --- |
| `packages/engine/src/ids.ts` | Branded ids and their constructors. |
| `packages/engine/src/pack/authoring.ts` | `defineCatalog`, `definePack`, `defineScenario` and the generic types that check references in the editor. Published as `@event-factory/engine/author`. |
| `packages/engine/src/pack/load.ts` | `loadPack`: the effect/Schema decode, reference resolution, ASCII map parsing, and `PackInvalid` with every issue at its path. |
| `packages/engine/src/pack/model.ts` | The resolved `Pack`. Its private brand is set only by `loadPack`. |
| `packages/engine/src/sim/event-log.ts` | Events, parcels, idempotency key derivation, and the child and key indexes traces read. A join's product is a child of both its parents. |
| `packages/engine/src/sim/rng.ts` | Counter-based rolls. |
| `packages/engine/src/sim/world.ts` | Commands, the layout, and topology derived from it. |
| `packages/engine/src/sim/movement.ts` | Belt slots and pull-based movement. |
| `packages/engine/src/sim/archetypes/` | One `Behaviour` per archetype, plus the registry and shared predicate matching. |
| `packages/engine/src/sim/telemetry.ts` | The `Telemetry` union and `telemetryTags`. |
| `packages/engine/src/sim/objectives.ts` | `Metrics`, `observe` and `evaluate`. |
| `packages/engine/src/sim/sim.ts` | `createSim`, `step`, `runScenario`, `trace`, and telemetry formatting. |
| `packages/engine/src/inspect.ts` | Docs, live facts and derived role names for anything the player clicks. |
| `packages/engine/src/check.ts` | `checkScenario`: the proof a level owes, that its solution wins and every counterexample loses. `pack:check` runs it per scenario and the web editor runs it on a draft. |
| `packages/engine/src/session.ts` | The browser seam: clock, snapshot, render frame, listeners, and `rewind`, which returns to tick 0 with the layout as it stands. |
| `apps/web/src/core/` | The game with no look: the level controller (`level.ts`), the canvas host (`board.tsx`), belt joins and parcel paths (`geometry.ts`), timed effects (`fx.ts`), sound, progress and text. |
| `apps/web/src/core/draft.ts`, `editor.ts`, `grid.ts`, `literal.ts`, `paint-board.ts` | The level editor with no look: a draft is one raw scenario in pack source format, validated by `loadPack`, proved by `checkScenario`, saved in `localStorage` and exported as a TypeScript literal. |
| `apps/web/src/look/` | How the game looks: the canvas painter (`paint.ts` and the modules it draws with) and the shelf, level-list and level screens. It reads the core and draws. Replacing this folder restyles the game without touching a rule. |
| `packages/cli/src/` | `pack:check`: imports a pack, loads it, runs `checkScenario` on each level and formats the result. |
| `packs/order-processing/pack.ts` | The example pack. |

The package `exports` map exposes only `.` and `./author`, so engine internals cannot be imported from outside.

## Packs in the web app

The app imports packs only through `virtual:pack`, which the plugin in `apps/web/vite.config.ts` writes when the dev server starts. It lists every directory of `packs/` that has a `pack.ts`, in name order, as `{ dir, pack }` with the raw default export. Each `pack.ts` imports on its own, so one that throws becomes `{ dir, importError }`. `core/shelf.ts` runs `loadPack` on each pack on its own, so a broken pack becomes a `Did not load` card on the shelf with its issues, and the rest still play. Routes and progress key on the pack id, so a pack with the empty id, which names the shelf, fails the same way, and so does a pack whose id an earlier directory already uses.

With no `EVENT_FACTORY_PACK`, the root is the shelf and every route starts with the pack id: `#/<packId>` is its level list, `#/<packId>/<scenarioId>` a level, `#/<packId>/<scenarioId>/endless` its endless run, and `#/<packId>/:edit/...` the editor. `core/route.ts` parses both forms. With `EVENT_FACTORY_PACK` set, the module holds that one pack (which may live outside the repo) and exports `solo = true`, so the app opens it with no shelf and routes carry no pack id. Progress and editor drafts are stored per pack id in `localStorage`.

## One tick

`step()` advances the tick and runs four phases in a fixed order:

1. Each building, in ascending entity id, runs its behaviour's `tick`. A behaviour is pure over its own state. It returns intents (send, drop, consume, deliver, fail, retry, outOfOrder, joined, expired, breakerOpened, breakerClosed) and whether it is stalled. It creates events and parcels only through `ctx.mint` and `ctx.copy`, which record their telemetry, and it can send only to an out side that is linked and empty.
2. `moveParcels` runs every receiver in downstream-first order. A belt tile pulls one ready parcel from its feeders, round-robin. A building's back side offers the parcel at its feeder to `accept`, which takes, refuses or discards it. A refusal leaves the parcel where it is, and that is the only backpressure rule. Each slot has one writer in this phase, so merges need no arbitration.
3. `observe` folds this tick's telemetry into `Metrics`. The sim sets the parcel counts, fires hints, and re-evaluates status when a count changed, the factory settled, or `maxTicks` arrived.
4. `objectiveProgress`, `hint` and `finished` records are appended to the history.

Commands (`place`, `remove`, `rotate`) apply between ticks. Each re-derives the topology. Removing a tile or building drops what it held with reason `removed`. A finished run rejects every command with reason `finished`, because its outcome is final.

## Joins

A join is machine configuration, not a fifth archetype (ADR 0002). A machine keeps its join halves in a window list beside its worker slots, plus a queue of pairs waiting for a worker and an outbox for expired halves. `accept` always takes a half into the window, because a half held in a worker slot would fill the machine and refuse its own partner at the head of the one input belt.

In phase 1 a machine first pairs its window: each half, in arrival order, takes the oldest waiting half of the other type with the same join value. Then halves past their window expire, then the worker slots run as before, and last any idle slot takes the oldest waiting pair. A half that arrives at tick `a` still pairs with a partner accepted at tick `a + within`, and expires at tick `a + within + 1`. `holding()` returns every parcel in the window, the pair queue, the outbox and the slots, so conservation counts them. A successful pair consumes both parcels.

The product's origin names the consumed event as `by` and the partner as `joined`. Keys, correlation, latency and root order follow `by`. `trace` walks the causation graph with each event listed once. `path` follows `by` to the root, `joined` lists the other ancestors, and `descendants` lists each event under the first parent the walk reaches it from.

## Circuit breakers

A breaker is machine configuration too: `failures.breaker: { opensAfter, cooldown }`. `MachineState.breaker` is a three-state union in `sim/archetypes/machine.ts`, and a machine without a breaker stays closed.

- **Closed** counts fault failures in a row. A success resets the count. A schema failure neither counts nor resets it (D9), because the downstream never saw the call. At `opensAfter` the breaker opens until `tick + cooldown` and records `breakerOpened` for the event whose attempt opened it.
- **Open** refuses every parcel in `accept` except a join half, which pushes back up the belt. A half only waits in the window (D6), so it still gets in and pairs, and the pair waits for the breaker like a held retry. A backoff slot whose resume tick has passed stays in backoff and is marked `held`. Attempts already running finish. Their failures schedule retries as usual but do not move the breaker, so they cannot extend the cooldown.
- **Half-open** starts on the first tick at or after `until`. The first slot to ask for work becomes the probe. A machine's `tick` finishes every due attempt before any retry asks, then asks in slot order, so the probe is the held retry in the lowest slot, and a probe that closes the breaker releases every held retry that same tick. With no held retry, it is the first waiting pair, else the next parcel `accept` takes for a recipe. While the probe runs, `accept` refuses everything but join halves and the other retries stay held. Only the probe's result moves the breaker. A success closes it and records `breakerClosed`, and the other attempts that finish in the same tick still do not count, whatever their slots. A fault failure counts as one of that event's attempts and opens the breaker again. A schema failure leaves it half-open for the next probe.

A pair works in one slot, so a pair is one job and one probe. The loader rejects `opensAfter >= maxAttempts`, so an event whose attempts fail in a row opens the breaker with attempts to spare (D10). The failure count belongs to the machine and attempts belong to the event, so with several workers another event's success can reset the count between one event's failures. The failure that opens the breaker can then be its event's last, and another held retry or the next parcel `accept` takes becomes the probe. A held retry that resumes records `retrying` a second time, with `held: true` and `at` set to the tick it really resumed, so a trace shows how long the breaker kept it.

## What the map draws

`session.frame()` is the only thing a painter reads. Besides positions it reports what each building is doing: its `shape` (derived from the kind by `shapeOf`), its out sides, how far its current job is (`work`), a retry wait with the attempt number (`retry`), a broker's buffer (`fill`), a partitioned broker's partitions with the direction of each owner and its buffered count (`partitions`), a join's waiting halves with the share of each window left (`waiting`), and a machine's breaker when it is open, with the share of its cooldown left, or half-open (`breaker`). `time` is the tick plus the share of the next one already elapsed, so belt and job animation hold still while the clock is paused. Every flash carries an id that is unique within a run, and the app starts one short effect per id. Nothing on screen is scripted: an effect exists because a telemetry record does. An order violation (`outOfOrder` or `keyOutOfOrder`) flashes only at a sink that one of the level's `inOrder` constraints watches with the matching `per`, so cross-key interleaving in a partitioned level stays quiet.

The canvas repaints only while the clock plays, an effect is still running, or something changed. The verify drive checks this by counting paints.

## Determinism

A run is a function of the pack, the scenario seed and the command log. There is no RNG state. Every roll hashes the seed with the identity of the decision:

- A fault roll hashes `("fault", faultIndex, idempotencyKey, attempt)`. For a join it is the consumed event's key.
- A source's payload and duplicate rolls hash `(kindId, "payload" | "dup", streamIndex, n)`, where `n` counts events in that stream.

No roll names a position, an entity id or a tick. Moving a building or adding a belt changes when events arrive, not how their rolls come out, so the luck the reference solution got in `pack:check` is the luck every layout gets. `example-pack.test.ts` proves this with an extra belt and a moved PaymentService.

An outage window is the one exception, and it is a schedule, not luck (ADR 0003). A fault with `during: { from, until }` applies only to attempts that finish at a tick `t` with `from <= t < until`. Inside the window it still rolls on identity. Outside it, it rolls nothing. Which events fall inside the window depends on when the layout gets them there, so two correct layouts can see different events fail during an outage. A run is still a pure function of the pack, the seed and the command log.

Traffic spikes are the other schedule by tick (ADR 0003). With `traffic: { every, length, factor, growth }`, spike k starts at tick `every * (k + 1)` and lasts `length` ticks. A source stream that emits during spike k schedules its next emission `every / (factor + k * growth)` ticks later instead of its own `every`, where `every` is the stream's own interval, not `traffic.every`. The interval stays fractional, and an emission on time keeps its phase, so a fast stream comes due several times in one tick. `emitInterval` keeps the interval at `1 / maxDuePerTick` (16) or more, so a huge factor cannot keep one tick minting forever. Only one event a tick leaves the front side: a `whenBlocked: "drop"` source mints and drops the rest, and a `"wait"` source stops at the first blocked one. `spikeAt` and `emitInterval` in `pack/model.ts` are pure functions of the tick. The payload and duplicate rolls still hash the stream and its count `n`, so a spike changes when events appear and how many, never which payload the nth event gets. A source that is blocked with `whenBlocked: "wait"` emits nothing while it waits, so it skips part of the spike rather than catching up.

Entity ids are minted in placement order, and map order is ascending id order, so phase 1 visits buildings in the same order on every replay.

## Schema failures and duplicates

A machine checks the consumed event's payload against the fields its recipe copies before it rolls any fault. A payload holds exactly its own version's fields, so a missing field means the event's version cannot feed this recipe. The attempt fails with `reason: "schema"`, skips retries and goes to `exhausted`. `FailCause` in `telemetry.ts` keeps schema failures apart from fault failures, so a breaker can leave them uncounted (decision D9 in `docs/plans/2026-12-10-event-factory-v2.md`, and [Circuit breakers](#circuit-breakers)).

A new event's parcel is drawn as a duplicate when it repeats work an earlier event with its key already did (`EventLog.redoes` in `event-log.ts`). An event whose nearest ancestor with its key exists continues that ancestor's operation, as an upcast does, even through steps of other types. It is a duplicate only when that ancestor was one, or when the ancestor was already continued once, as when a redelivered event is upcast again. Any other event is a duplicate unless it is the first with its key, so a retry after an `afterEffect` fault and a root emitted twice are duplicates. The walk to the nearest same-key ancestor stops at the first event with that key, so the check stays short.

## Outcomes

A violated constraint loses at once. Constraints are monotone counts, so that is final. A win needs every goal met and a settled factory: every finite source has emitted its count and no parcel is live. A factory that never settles is decided at `maxTicks`.

An endless run lifts `maxTicks` for a scenario with `endless: true`. The session runs a copy of the scenario with `maxTicks` set to infinity, and its sources never run out, so the factory never settles and the run ends only when a constraint breaks. Its score is the ticks survived. `SessionSnapshot.passedAt` records the tick the run reached the level's real `maxTicks` with every goal met and no constraint broken, which a normal run counts as a win. `pack:check` treats an endless scenario like any other: its reference solution must win at `maxTicks`, and its counterexamples must lose.

Conservation holds after every tick: `minted = live + delivered + duplicateApplied + duplicateIgnored + deadLettered + dropped + consumed`, where `consumed` counts parcels a machine retired by producing new events. The tests check it on every tick of every run. A mismatch is an engine bug, never a level outcome.

## Editor checks at pack scale

`pnpm --filter @event-factory/engine bench:types` generates a 200-event, 60-kind pack and type-checks it. It takes about 2.4 s. The `copy` and `set` rules are checked per recipe a pack declares, not per pair of event types, which kept them from growing with the square of the event count. When every emit leaves some fields to `set`, the same pack takes about 2.8 s.
