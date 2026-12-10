# Endless runs

A level with `endless: true` offers an endless run: the same map and palette with no `maxTicks`. The run ends when a rule breaks, and its score is the ticks survived. A level with `traffic` has spikes in which every source emits faster, and each spike is bigger than the last. In `packs/order-processing` that level is `Sale day`. Its reference solution survives 738 ticks, past the 600-tick bar.

## Sub-features

- `endless-entry` is the `∞ Endless run` link under the level's card (`a[data-endless]`) and the `∞ Endless run` switch on the console, which is `aria-pressed` in an endless run. Both lead to `#/<scenarioId>/endless`, or `#/<packId>/<scenarioId>/endless` on the shelf. Switching keeps the layout and goes back to tick 0.
- `endless-hud` labels the tick counter `survived` instead of `tick`. Its number is `[data-ticks]`, and `data-bar` holds the level's `maxTicks`.
- `endless-spike` shows a red `spike ×N` badge (`[data-spike]`, N with two decimals at most) on the board's top-left corner while a traffic spike runs, in normal and endless runs alike.
- `endless-result` heads the result card `Endless run over`. It shows `Survived N ticks` (`[data-survived]`), the broken rule, bars for this run, the best run and the level bar, and `Run it again`, `Back to the level` and `All levels`.
- `endless-best` keeps the most ticks the player's own layout survived, in `localStorage` per pack and level. A run with the reference solution loaded is stamped `Sample` and does not count. The card's link shows `best run N ticks`.
- `endless-progress` counts an endless run that reaches `maxTicks` with every goal met as a win of the level, as a normal run would.

## How to get to it (user POV)

- On the level list, click `∞ Endless run` under the `Sale day` card.
- Or open `Sale day` and press `∞ Endless run` on the console.
- Or open `#/sale-day/endless` directly, or `#/order-processing/sale-day/endless` on the shelf.

## Driving it with Playwright

Preconditions: the dev server is up and Doctor passes.

- **Spike.** Open the endless link, click `Show solution`, `2×`, `Play`. `[data-spike]` becomes visible at tick 120 and stays for 50 ticks, about 2.5 seconds at `2×`.
- **Run to the end.** Click `8×`. Wait for the heading `Endless run over`. `[data-ticks]` is above `data-bar` and equals `[data-survived]`.
- **Best run.** Click `Clear`, build the reference by hand (belts at `(2,2)` and `(4,2)`, `orders queue` at `(3,2)`, `PaymentService` at `(5,0)`, `(5,2)` and `(5,4)`, belt runs to the ledger at `(12,2)` merging at `(11,2)`), and run it at `8×`. The card shows the `Best run` badge (`[data-new-best]`, not the chart's `Best run` label) and says the level counts as complete. After a reload the list reads `1 of 5 levels complete` and the link reads `best run 738 ticks`.
- **Script.** `drive.mjs --flow endless`, and `--flow phone` repeats the spike and the run at 390x844.

## Gotchas

- A run of the reference solution never counts as the best run, so prove `endless-best` with a hand-built layout.
- An endless run with a layout that never breaks a rule never ends. The drive pauses at three times the bar.
- On a phone a finished run hides the tray and console. `Run it again` and `Back to the level` on the card bring them back.
