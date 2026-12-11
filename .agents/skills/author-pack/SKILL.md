---
name: author-pack
description: "Build an Event Factory domain pack or its levels: port a company's real event system, design a pack from scratch, or add levels to an existing pack. Use before writing or editing anything in packs/."
---

# Author a pack

A pack is one data file, `packs/<name>/pack.ts`, whose levels teach how an event system behaves. Every lesson is proved by a **counterexample**: a wrong layout that must lose in `pnpm pack:check`. A **loophole** is a wrong layout that still wins. Most of the authoring work goes into finding and closing loopholes.

The work is done when all of these hold:

- `pnpm pack:check packs/<name>` exits 0.
- `losses.ts` shows every written counterexample losing to the rule its `why` names.
- `pnpm typecheck` and `pnpm test` pass.
- The verify skill has driven the pack in the browser, solo and on the shelf, and you have looked at the screenshots.

Edit only `packs/`. A lesson the engine cannot express is engine work, covered by the engine job in `AGENTS.md`.

## 1. Read the format

Read [`docs/pack-authoring.md`](../../../docs/pack-authoring.md) in full, and [`docs/glossary.md`](../../../docs/glossary.md). Its mapping table turns infrastructure into archetypes, and its constraint table defines what each rule counts. Use the glossary's words in docs, briefs and `why` lines.

## 2. Discover the lessons

Follow [`references/discovery.md`](references/discovery.md). When porting, scan the target code and ask the human about incidents. When designing from scratch, pick lessons the five existing packs do not already cover.

Done when the inventory gives every lesson a wrong layout a player would try and the rule that makes that layout lose. Cut any lesson that has neither.

## 3. Write the catalog

Start from the closest existing pack, copied whole, and replace its contents. Use the patterns the packs share:

- **One kind per behavior, and the naive behavior is a kind too.** The wrong tool must exist for a counterexample to use it: `SlowEndpoint` and `FastEndpoint`, `RetryingClient` and `BreakerClient`, `Reconciler` and `PatientReconciler`. Its `title` names the difference, as "Reconciler 30" and "Reconciler 90" do.
- **One source kind per traffic shape.** Two buildings of one source kind emit identical streams, so a level's volume, mix and duplicates live in its source kind (`Provider`, `BusyProvider`, `UpgradingProvider`). Share payload lists through a `const` helper with `as const`, as `settlement` and `realtime-messaging` do.
- **Model a loss as a rule the engine counts.** A downstream that throws away the wrong events is a machine with `unmatched: "drop"`, so a misroute breaks `noLoss`. A strict consumer is `unmatched: "refuse"`, so an unknown type blocks the line.
- **Docs carry the numbers a player decides with**: ticks per event, attempts, window lengths, partition counts. Write them in the company's words.
- **The pack `id` equals its directory name.** The shelf rejects a duplicate id.
- **Rename the belt** to the domain's transport, and model real transports as brokers.

Done when `pnpm typecheck` passes. The authoring types catch most reference mistakes before `pack:check` does.

## 4. Design each level

Follow [`references/level-design.md`](references/level-design.md). It has the anatomy of a level, the loophole hunt, calibration, and one recipe per lesson with the level that already does it. Four or five levels per pack, each adding one mechanic, the first a straight line with one building.

## 5. Prove the levels

Run the loop until it is clean:

```sh
pnpm pack:check packs/<name>                       # exit 2: fix every printed issue; exit 1: read the reason and the telemetry
pnpm exec tsx .agents/skills/author-pack/scripts/losses.ts packs/<name>   # how each layout ended, beside its why
pnpm typecheck
pnpm test                                          # packs.test.ts: every level has its own counterexample and replays identically
```

`--scenario <id>` narrows `pack:check` and `losses.ts` to one level. `docs/pack-authoring.md` has a table of usual fixes under "When a check fails".

Read every line `losses.ts` prints. A counterexample that loses "out of time" while its `why` describes a broken rule passes the check without proving the lesson. Its last record tells a stall (`stalled`, long before the limit) from a line that was only slow (deliveries up to the limit). Fix the level until the loss matches the `why`. When you find a loophole, add it as a counterexample first, watch it win, then change the level until it loses.

## 6. Verify in the browser

Use the verify skill (`.agents/skills/verify/SKILL.md`) with its run ID, doctor and cleanup steps.

- **Solo.** Spawn `web` with `--env EVENT_FACTORY_PACK=packs/<name>` and drive `--flow levels` and `--flow idle`. The other flows use `order-processing` coordinates.
- **Shelf.** Spawn `shelf` with no `EVENT_FACTORY_PACK` and drive `--flow shelf`. Start the server after the pack directory exists, because the shelf lists `packs/` at startup. The flow counts every card but opens only `cdc-ledger` and `order-processing`, so open the new pack yourself: `node .agents/skills/verify/scripts/shots.mjs --url http://localhost:<shelf port>/#/<id> --out .verify/runs/<run-id>/artifacts/shelf-new --level 0` screenshots its level list and its first level. `--level` is a 0-based index, and its default of 3 times out on a pack with fewer than four levels.
- **Look.** Open every screenshot. Check that the map fits, the brief reads well, event colors are distinct, and `Show solution` then `Play` ends in `Level complete` with the debrief. Kinds that do different jobs need different glyphs. A naive and a correct variant of one service may share a glyph, as `RetryingClient` and `BreakerClient` do, because their titles differ.

## 7. Deliver

Open the PR with the inventory table from step 2, the `pack:check` output, and the verify screenshots. A reviewer reads each level's counterexamples against that table and looks for a loophole you missed.
