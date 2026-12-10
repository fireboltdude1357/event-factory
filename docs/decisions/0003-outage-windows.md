# 0003. Outage windows key on the tick an attempt finishes

Date: 2026-12-10. Status: accepted.

## Context

The webhooks pack teaches that a circuit breaker keeps a downstream outage out of the dead-letter queue. An outage is a stretch of time when every call to one system fails. Until now every fault was a roll on event identity, `("fault", faultIndex, idempotencyKey, attempt)`, and the docs promised that every correct layout sees the same luck as the reference solution. A roll on identity cannot say "the merchant is down from tick 50 to tick 200".

## Decision

**D4. An outage window keys on the tick an attempt finishes.** A fault may declare `during: { from, until }`. It then applies only to an attempt that finishes at a tick `t` with `from <= t < until`. `from` is inclusive and `until` is exclusive, and both are whole ticks with `from < until`. Inside the window the fault still rolls its `chance` on event identity, so `chance` below 1 is a partial outage. Outside the window the fault rolls nothing, so the other faults' rolls for an attempt are the same as without it.

An outage is a scheduled condition of the environment, not luck. Every layout sees the same window. Which events fall inside it depends on the layout, because the layout decides when each attempt finishes. That is the lesson a breaker teaches: a breaker changes which attempts reach the downstream while it is down.

## Consequences

- The determinism promise narrows. Rolls still hash event identity, never position, entity id or tick. A fault with `during` adds a schedule on top: whether an attempt is inside the window depends on when it finishes, so two correct layouts can see different events fail. A run is still a pure function of the pack, the seed and the command log, so replays are identical. `docs/architecture.md` and `docs/pack-authoring.md` say this.
- A level that uses an outage is calibrated for timing as well as luck. Its counterexamples should include a layout that times its way around the window, such as a long belt that holds events until the outage ends, and the level should rule that out with `maxLatency`.
- The window is in ticks from the start of the run. It does not move when the player rewinds, because a rewind starts the run again at tick 0.
- No other fault field changes, and a pack without `during` loads and runs as before. `order-processing`'s `pack:check` output is byte-identical before and after.

## Traffic spikes follow the same rule

Date: 2026-12-10. Decision D19 in `docs/plans/2026-12-10-event-factory-v2.md`.

A scenario's `traffic: { every, length, factor, growth }` makes every source emit `factor + k * growth` times as often during spike k, which starts at tick `every * (k + 1)` and lasts `length` ticks. Like an outage, a spike is a condition of the environment, so it is scheduled by tick, and every layout sees the same spikes. A source that emits inside a spike schedules its next emission sooner, at a fractional tick, so each spike sends more than the last even past one event a tick. A stream comes due at most `maxDuePerTick` (16) times a tick, so a huge factor, or one that growth raised over a long endless run, cannot keep one tick minting forever. A source still sends at most one event a tick, so a drop source drops the rest and every line eventually breaks. Payload and duplicate rolls still hash the stream and its count, so the nth event of a stream has the same payload in every layout. What a layout changes is when a `whenBlocked: "wait"` source gets to emit, and so how many events it sends during a spike. Replays stay identical, and a scenario without `traffic` runs as before.

An endless run reuses the same scenario with `maxTicks` lifted, so it adds no new rule. The level's `maxTicks` stays the bar: `pack:check` requires the reference solution to win there, and the game counts an endless run that reaches it as a win.
