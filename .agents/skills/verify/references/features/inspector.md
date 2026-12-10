# Inspector

The inspector is the `Spec sheet` tab of the work order. Clicking anything shows what it is in the company's own words, plus what it is doing now. Every doc string comes from the pack, which is what makes the game documentation.

## Sub-features

- `inspect-building` shows the kind's title, role (Handler, Queue, Topic, Router, External system, Dead-letter queue), doc and live facts such as worker state and attempt number. An unlocked building also gets `Rotate` and `Remove` buttons.
- `inspect-event` shows the event type doc, payload fields, idempotency key, correlation root, producer and creation tick, plus the causation trace with clickable event ids. Its `Schema` row is a link, `<Type> v<n>`, that opens the event type. When producers now stamp a newer version than the event carries, the row adds `producers now stamp v<current>` in amber.
- `inspect-event-type` opens from the `Schema` link. It shows the type's fields, `Business key` and `Partition key` when declared, and a `Versions` block when the type declares older `versions`: the oldest version lists its fields, each later one shows `+field` and `−field` against the one before, and the last is marked `now`. A type with one field set has no `Versions` block.
- A schema failure reads in `Shift log` as `attempt <n> failed at <building>: its version has no <field>, so it can never succeed and skips retries`.
- `inspect-belt` shows the pack's belt title and doc.
- `inspect-kind` shows a part's doc when it is picked from the tray.
- `inspect-log` is the `Shift log` tab: the run's telemetry as sentences, newest first. Clicking an event id in it opens that event's spec sheet.

## How to get to it (user POV)

- With no tool selected, click a map cell. Click a part to read its docs. The work order turns to the `Spec sheet` tab. `Notes` goes back to the brief.

## Driving it with Playwright

Preconditions: level `When payments fail` open, `Show solution` loaded.

- **Run then pause.** Right after clicking `Show solution`, press Space. The clock plays even though that button still has focus. Wait about 5 seconds at `1×`, then press Space again to pause.
- **Event.** Click belt cells left of the PaymentService at `(5, 1)` until the panel shows `Idempotency key`. The panel title is `OrderPlaced v1`.
- **Building.** Click `(5, 1)`. The panel shows `Handler`, `PaymentService` and the doc beginning `Charges the card`, with a worker's current attempt.
- **Schema link.** With an event open, click `OrderPlaced v1` in the `Schema` row. The title becomes `OrderPlaced` and the role `Event type`. `order-processing` declares no older versions, so there is no `Versions` block. To see one, drive a scratch pack under `/tmp` whose event type declares `versions` (`EVENT_FACTORY_PACK=/tmp/<pack>`), and click a v1 event's `Schema` link.
- **Step.** Click belt cell `(4, 1)`, press `.` to step, and read the panel. Click the same cell again. The panel text must not change, which proves Step refreshed it.
- **Script.** `drive.mjs --flow inspect`. It reads the open tab through `getByRole("tabpanel")`.

## Gotchas

- Parcels move while the clock runs, so pause before clicking a parcel.
- The inspector refreshes four times a second while playing. Read it after `Pause` for a stable assertion.
