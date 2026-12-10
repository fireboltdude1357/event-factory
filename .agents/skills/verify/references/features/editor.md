# Editor

The level editor builds one draft level of the loaded pack on the game's own board. It shows every loader issue at its path as the draft changes, proves the draft the way `pack:check` does, plays it on the level screen, and exports it as a TypeScript object literal for the pack's `scenarios: [...]`. The catalog comes from the pack and cannot be edited here.

## Sub-features

- `editor-open` opens from a level's `Edit a copy` button (`#/:edit/<scenarioId>`, a copy under a new id such as `when-payments-fail-copy`) or the level list's `Level editor` button (`#/:edit`, an empty 12x5 level). Level ids are written URI-encoded, which always escapes `:`, so a level named `edit` still opens as a level.
- `editor-layers` switches the board between `Map`, `Solution` and each `Counterexample N`. `+ Counterexample` adds an empty overlay. A counterexample has a `Why it loses` field and `Remove`.
- `editor-paint` paints the picked piece from the `Pieces` tray: `Erase`, `Wall` (map layer only), the belt, and every catalog kind. `Rotate` (or `R`, `Shift+R`) turns the next piece, a belt drags into a run, and erase and wall paint along a drag. On an overlay, placing on a cell the map already uses is refused with a toast, but erasing there always works.
- `editor-settings` edits id, title, seed, max ticks, width and height, brief and debrief on the `Level` page, and parts, budget, goals, rules, faults (JSON) and hints (JSON) on the `Rules` page.
- `editor-issues` shows `The pack loads with this level.` or every issue at its path, such as `solution.map[1]: column 10 is not an empty floor cell on the map`.
- `editor-check` runs the engine's `checkScenario` in the browser. The `Check` region reads `Check passed` or `Check failed`, with one row per run (`Solution`, `Bare map`, `Counterexample N`) and its tick and loss reason. Every counterexample runs once the solution wins, so each row shows its own result. An edit after a check marks it out of date.
- `editor-play` opens the draft on the level screen. Its back button and `Back to editor` return to the editor, and a win there is not saved as progress.
- `editor-export` shows the literal on the `Export` page with `Copy`. Without a clipboard API (plain http off localhost) Copy says `The browser refused. Select the text and copy it.`
- `editor-persist` keeps the draft in `localStorage` per pack and starting level, so a reload keeps it. `Start over` asks once, then copies the level again.

## How to get to it (user POV)

- From a level: the `Edit` button (accessible name `Edit a copy`) in the level header.
- From the level list: `✎ Level editor` under the pack title.
- Directly: `#/:edit` or `#/:edit/<scenarioId>`.

## Driving it with Playwright

Preconditions: the dev server is up and Doctor passes, the pack is `packs/order-processing`, and the drive runs from the repo root. Each browser context starts with no saved draft.

- **Open.** Open level 4, click `Edit a copy`. The URL ends in `#/:edit/when-payments-fail` and `canvas[data-cell]` appears.
- **Map.** Click the `Map` tab. In the `Pieces` group pick `Erase` and click cell `(10, 1)`, then pick `General ledger` facing east and click `(10, 2)`. The `Rotate` button's label says the facing (`Rotate, facing east`).
- **Solution.** Click the `Solution` tab, pick the belt (`Kafka partition`), rotate to south, click `(9, 1)`, rotate to east, click `(9, 2)`.
- **Refused.** Still on `Solution`, click `(1, 1)`, the storefront's cell. A `status` toast reads `That cell is part of the map. Change it on the Map layer.`
- **Issue.** On the `Level` page set `Id` to `when-payments-fail`. The `Issues` item for `duplicate scenario id "when-payments-fail"` has the path `id` in its `code`, and `Check` is disabled. Set it back to `when-payments-fail-copy`.
- **Resize.** Select `Width`, type `20`, press Enter, then select it, type `12`, press Tab. The `Exported level` still has `"..........L."` and `".....v...>.."`.
- **Tabs.** Focus the `Export` tab and press ArrowRight twice. `Level`, then `Rules`, is selected and focused, and each budget input is named `Budget for <part>`.
- **Bad numbers.** Fill `Max ticks` with `100000000`: it has `aria-invalid="true"`. Tab away and it shows its old value. Clear `Seed` and Tab away: it shows its old value.
- **Reload.** Reload. The `Export` page's `Exported level` still contains `"..........L."` and `".....v...>.."`.
- **Check.** Click `Check`. The `Check` region starts `Check passed`, `[data-proof="Solution"]` reads `Won at tick`, and `[data-proof="Counterexample 1"]` reads `Lost at tick`.
- **Play.** Click `▶ Play`, then `Show solution`, `Play`, `8×`. The heading reads `Level complete`. Click `Back to editor`.
- **Export.** Read `Exported level`. Remove `navigator.clipboard` and click `Copy`: a status reads `The browser refused`. Paste the export into a scratch copy of `packs/order-processing/pack.ts` outside `packs/`, before the closing `],` of `scenarios`, link `node_modules` to `packs/node_modules`, and run `pnpm pack:check <dir>`. It exits 0 with a `✓ when-payments-fail-copy` line.
- **Script.** `drive.mjs --flow editor` runs all of this at 1280x800 and 390x844 (touch), writes each viewport's export and `pack:check` output to `artifacts/editor-<viewport>-export.ts.txt` and `editor-<viewport>-pack-check.txt`, and records the user action count.

## Gotchas

- The board is always holding a piece, so a click always paints. There is no inspect in the editor.
- `Check` and `▶ Play` are disabled while the draft has loader issues.
- Width and height apply on Enter or blur, not per keystroke, and resize the map and every overlay from the top-left corner. Cropped cells are gone.
- Number fields take whole numbers in range. `Max ticks` stops at 10000, because Check runs on the page's main thread.
- The export prints maps one row per line and leaves out keys the draft does not set, so it matches the pack file's style.
