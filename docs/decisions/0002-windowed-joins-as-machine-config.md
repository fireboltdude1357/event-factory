# 0002. Windowed joins as machine configuration, with halves in a window

Date: 2026-12-10. Status: accepted.

## Context

The settlement pack teaches reconciliation. A card capture must meet its bank settlement line by payment id within some time, and a capture whose line never comes goes to an exceptions queue. ADR 0001 lists a join as a behavior packs could not express, and says each such case is additive, either a new archetype or a new emit form. The v2 plan's design council (Opus 5.5, Fable 5.2, GPT-6.2 Sol and Gemini 4 Neon) reviewed two questions: where a join lives, and where its halves wait.

## Decision

**D5. A join is a machine recipe, not a fifth archetype.** A recipe may declare `join: { type, on, within, expired }`. It consumes `consume`, pairs each one with a `join.type` event that has the same `on` value, and produces through the machine's ports. Pairs get the same retries, backoff, faults, exhaustion and outbox as any other recipe. All four council seats agreed. A join recipe only produces and has no `where`, because a forward or a predicate would have to pick one of two events.

**D6. Halves wait in a window list beside the worker slots, not in the slots.** The first draft held a waiting half in a worker slot. Every building has one input belt. Once halves fill the slots, the machine refuses the next parcel at the belt head, and when that parcel is the partner a waiting half needs, the line deadlocks. Opus, Fable and Gemini each found this. With a window, `accept` always takes a half, `within` alone bounds how long it waits, and `workers` limits only paired work. A pair stops waiting when it meets, then waits for a free worker.

## Consequences

- No new archetype, and no pack format change for packs without a join. `order-processing`'s `pack:check --json` output is byte-identical before and after.
- An event can now have two parents. The origin keeps `by` for keys, correlation, latency and order, and adds an optional `joined`. The children index lists the product under both parents, and `trace` walks a graph with each event once.
- A machine's window is unbounded except by `within`. A level that floods a joiner holds many parcels in it. Every one stays visible: `holding()` counts them for conservation, the map draws them on a tray, and they expire on schedule.
- Pairing order depends on arrival order, so a layout that delays one stream changes which halves expire. Fault rolls still hash the consumed event's key, so the luck of any given pair does not depend on layout.
- A redelivered half arrives after its pair is done and expires. Levels with joins avoid publisher duplicates upstream, or allow for the expired copies.
- `copy` reads the consumed event first and the joined event for fields the consumed event lacks. The authoring types check this against the merged field set, and so does the loader.
