# Shelf

With no `EVENT_FACTORY_PACK`, the app root is the shelf: one card per `packs/*/pack.ts`, in directory name order. Each card shows the pack's title, doc, level count, its first level's start map and how many of its levels the player has won. Opening a card shows that pack's level list, and every route after that carries the pack id.

## Sub-features

- `shelf-cards` lists one card per directory of `packs/` that has a `pack.ts`. A directory without one is skipped.
- `shelf-broken` gives a pack that fails `loadPack`, or whose `pack.ts` throws on import, a card headed `Did not load`, titled `packs/<dir>`, with each issue at its path. The other packs still open and play. A pack whose id an earlier directory already uses fails the same way, with an issue at `id`, and so does a pack with the empty id, which names the shelf.
- `shelf-progress` reads `N of M complete` on each card from that pack's own progress in `localStorage`.
- `shelf-routes` puts the pack id first: `#/<packId>` is its level list, `#/<packId>/<scenarioId>` a level, `#/<packId>/:edit` and `#/<packId>/:edit/<scenarioId>` the editor.
- `shelf-fallback` shows the shelf for a route whose pack id names no loaded pack, and the pack's level list for a route whose level id names no level.
- `shelf-back` is the `Packs` button above a pack's level list, which returns to the shelf.
- `shelf-new-tab` is the browser's own: a card is a plain link, so Ctrl-click or Cmd-click opens the pack in a new tab and leaves the shelf where it was.

## How to get to it (user POV)

- Start the dev server with no `EVENT_FACTORY_PACK` and open the root.
- Choose a card to open that pack's level list. `‹ Packs` returns to the shelf.
- With `EVENT_FACTORY_PACK` set there is no shelf: the root is that pack's level list and routes have no pack id, as in [levels](./levels.md).

## Driving it with Playwright

Preconditions: a server spawned without `--env EVENT_FACTORY_PACK`, Doctor passes, and the drive runs from the repo root so it can count `packs/*/pack.ts`. Each browser context starts with no progress.

- **Cards.** `page.locator("li[data-pack]")` counts every card, broken ones included. Its value is the directory name. Cards that open are the ones with a link: `cards.filter({ has: page.getByRole("link") })`.
- **Open.** Click a card's link. `a[data-level]` links appear and the hash is `#/<packId>`. `button "Back to packs"` returns.
- **Progress.** Write `{ "<scenarioId>": { "best": 99 } }` to `localStorage["event-factory:progress:<packId>"]` and reload. That card reads `1 of M complete` and the others `0 of M complete`.
- **Fallback.** `#/no-such-pack/no-such-level` shows the cards. `#/<packId>/no-such-level` shows that pack's level list.
- **Play.** From two different cards, open the first level, click `Show solution`, `Play`, `8×`, and wait for `Level complete`. The hash is `#/<packId>/<scenarioId>`. `Edit a copy` opens `#/<packId>/:edit/<scenarioId>`.
- **Endless.** Open the `order-processing` card (`li[data-pack="order-processing"]`), click `a[data-endless="sale-day"]`, then `Show solution` and `Play`. The hash is `#/order-processing/sale-day/endless` and the HUD labels `[data-ticks]` `survived`. Skipped, and failed, when no `order-processing` card opens.
- **New tab.** Ctrl-click or Cmd-click a card's link (`modifiers: ["ControlOrMeta"]`). The context opens a page at `#/<packId>` and the shelf's own hash stays empty.
- **Pack switch.** After a win in the second pack, set the hash to the first pack's level of the same id. The level opens fresh: `Restart` is disabled and no outcome heading shows. Packs with no shared level id skip this check.
- **Script.** `drive.mjs --flow shelf`. It runs at 1280x800 and 390x844 and needs at least two packs that load.

## Gotchas

- The Vite plugin lists `packs/` when the dev server starts. Restart it after adding or removing a pack directory. Edits inside a `pack.ts` reload as usual.
- `--flow all` skips `shelf`, because the other flows need a server with `EVENT_FACTORY_PACK` set. Run `shelf` against its own server.
- With only one pack on disk the flow fails `shelf-*-two-packs-open`. To prove it on such a base, copy a pack to `packs/<scratch>/` with a new `id` and `title`, restart the server, and delete the copy before you commit. A copy shares every level id, so it also exercises the pack switch. To prove `shelf-broken`, add one more scratch directory whose `pack.ts` throws, such as `throw new Error("boom")` followed by `export default {}`. The flow still passes, and the shelf screenshot shows its `Did not load` card.
