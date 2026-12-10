import { Effect, Exit, Result } from "effect";
import { describe, expect, it } from "vitest";
import { createSession, createSim, loadPack, runScenario, type PackIssue } from "../src/index.js";
import { maxDuePerTick } from "../src/pack/model.js";
import { defineCatalog, definePack, type ScenarioDecl } from "../src/pack/authoring.js";
import { belt, finish, load, tagged } from "./helpers.js";

// A shop that drops a checkout it cannot hand off, one worker that takes 4
// ticks an order, and a ledger.
const catalog = defineCatalog({
  belt,
  events: {
    Order: { doc: "", fields: { id: "string", size: ["small", "big"] } },
    Paid: { doc: "", fields: { id: "string" } },
  },
  kinds: {
    Shop: {
      archetype: "source",
      title: "Shop",
      doc: "",
      whenBlocked: "drop",
      emits: [
        {
          type: "Order",
          every: 8,
          duplicateChance: 0.1,
          payloads: [
            { weight: 3, values: { id: { seq: "o-" }, size: "small" } },
            { weight: 1, values: { id: { seq: "o-" }, size: "big" } },
          ],
        },
      ],
    },
    FiniteShop: {
      archetype: "source",
      title: "Finite shop",
      doc: "",
      whenBlocked: "drop",
      emits: [{ type: "Order", every: 8, count: 4, payloads: [{ values: { id: { seq: "f-" }, size: "small" } }] }],
    },
    Worker: {
      archetype: "machine",
      title: "Worker",
      doc: "",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "Order", ticks: 4, emit: [{ port: "out", produce: "Paid", copy: ["id"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },
    Ledger: { archetype: "sink", title: "Ledger", doc: "", accepts: ["Paid"], ticksPerEvent: 1, role: { kind: "external", dedupe: "idempotencyKey" } },
  },
});

type Level = ScenarioDecl<typeof catalog>;
type Traffic = NonNullable<Level["traffic"]>;

const map = [".S>>W>>L."];

const level = (traffic: Traffic | undefined, extra: Partial<Level> = {}): Level => ({
  id: "level",
  title: "",
  brief: "",
  seed: 7,
  maxTicks: 400,
  map,
  legend: { S: { kind: "Shop", facing: "east" }, W: { kind: "Worker", facing: "east" }, L: { kind: "Ledger", facing: "east" } },
  unlocked: ["belt"],
  goals: [{ deliver: 10, type: "Paid" }],
  ...(traffic === undefined ? {} : { traffic }),
  solution: { map: ["........."], legend: {} },
  ...extra,
});

const declare = (scenario: Level) => definePack({ id: "traffic", title: "", doc: "", catalog, scenarios: [scenario] });

/** The loaded pack and its one scenario. */
const loaded = (scenario: Level) => {
  const p = load(declare(scenario));
  const s = p.scenarios[0];
  if (s === undefined) throw new Error("no scenario");
  return { p, s };
};

const emittedTicks = (scenario: Level): number[] => {
  const { p, s } = loaded(scenario);
  return tagged(finish(createSim(p, s)).history, "emitted").map((t) => t.tick);
};

const within = (ticks: readonly number[], from: number, until: number) => ticks.filter((t) => t >= from && t < until).length;

/** Plays an endless run of a spiky, noLoss level on a fake clock until it ends. `between` runs after each frame, given the frame's time. */
const endlessRun = (extra: Partial<Level>, between: (session: ReturnType<typeof createSession>, now: number) => void = () => {}) => {
  const { p, s } = loaded(level({ every: 100, length: 30, factor: 1.5, growth: 1 }, { endless: true, constraints: [{ kind: "noLoss" }], ...extra }));
  // Each call is one animation frame 100 ms after the last.
  const clock: { frame: ((now: number) => void) | null } = { frame: null };
  const session = createSession(p, s.id, { endless: true, frames: (onFrame) => ((clock.frame = onFrame), () => (clock.frame = null)) });
  session.play();
  for (let now = 0; clock.frame !== null && now < 1e6; now += 100) {
    clock.frame(now);
    between(session, now);
  }
  return { session };
};

describe("traffic spikes", () => {
  const spikes: Traffic = { every: 100, length: 40, factor: 2, growth: 1 };

  it("emits more often only inside a spike, and more in each spike than the last", () => {
    const steady = emittedTicks(level(undefined));
    const spiky = emittedTicks(level(spikes));

    // Before the first spike nothing changes.
    expect(spiky.filter((t) => t < 100)).toEqual(steady.filter((t) => t < 100));

    const perSpike = [0, 1, 2].map((k) => within(spiky, 100 * (k + 1), 100 * (k + 1) + 40));
    const steadyPerSpike = [0, 1, 2].map((k) => within(steady, 100 * (k + 1), 100 * (k + 1) + 40));
    perSpike.forEach((n, k) => expect(n).toBeGreaterThan(steadyPerSpike[k] ?? Infinity));
    expect(perSpike[1]).toBeGreaterThan(perSpike[0] ?? Infinity);
    expect(perSpike[2]).toBeGreaterThan(perSpike[1] ?? Infinity);

    // Between spikes the source keeps its own rate: an emission outside a spike schedules the next one `every` later.
    const outside = (t: number) => t < 100 || t % 100 >= 40;
    spiky.forEach((t, i) => {
      const next = spiky[i + 1];
      if (next !== undefined && outside(t)) expect(next - t).toBe(8);
    });
  });

  it("keeps growing past one event a tick, so every spike sends more than the last", () => {
    // Factors 2, 5, 8, 11, 14, 17 on a stream that emits every 8 ticks: from spike 2 on it is due more than once a tick.
    const ticks = emittedTicks(level({ every: 100, length: 40, factor: 2, growth: 3 }, { maxTicks: 700 }));
    const perSpike = [0, 1, 2, 3, 4, 5].map((k) => within(ticks, 100 * (k + 1), 100 * (k + 1) + 40));
    perSpike.slice(1).forEach((n, k) => expect(n).toBeGreaterThan(perSpike[k] ?? Infinity));
    // More events than the spike has ticks: the extra ones are dropped at the storefront.
    expect(perSpike[5]).toBeGreaterThan(40 * 1.5);
  });

  it("comes due at most maxDuePerTick times a tick, however big the factor", () => {
    const ticks = emittedTicks(level({ every: 100, length: 40, factor: 1e20, growth: 0 }, { maxTicks: 110 }));
    expect(within(ticks, 108, 109)).toBe(maxDuePerTick);
  });

  it("replays identical telemetry from the same seed and layout", () => {
    const run = () => {
      const { p, s } = loaded(level(spikes));
      return finish(createSim(p, s)).history;
    };
    const first = run();
    expect(tagged(first, "emitted").length).toBeGreaterThan(50);
    expect(run()).toEqual(first);
  });

  it("a line that survives the level's spikes loses in a bigger one", () => {
    const rules: Partial<Level> = { constraints: [{ kind: "noLoss" }, { kind: "maxLatency", ticks: 40 }] };
    const outcome = (traffic: Traffic) => {
      const { p, s } = loaded(level(traffic, rules));
      const report = runScenario(p, s, { kind: "solution" });
      if (Result.isFailure(report)) throw new Error("run rejected");
      return report.success.status;
    };
    expect(outcome({ every: 100, length: 30, factor: 1.5, growth: 0 }).outcome).toEqual({ kind: "won" });
    const bigger = outcome({ every: 100, length: 30, factor: 1.5, growth: 1 });
    expect(bigger.outcome.kind).toBe("lost");
    expect(bigger.at).toBeLessThan(400);
  });

  it("an endless run goes past maxTicks, marks the tick it passed, and ends when a rule breaks", () => {
    const { session } = endlessRun({ maxTicks: 150 });
    const snapshot = session.getSnapshot();
    expect(snapshot.endless).toBe(true);
    expect(snapshot.status.kind).toBe("finished");
    if (snapshot.status.kind !== "finished") return;
    expect(snapshot.status.outcome).toEqual({ kind: "lost", reason: { kind: "constraint", index: 0 } });
    expect(snapshot.status.at).toBeGreaterThan(150);
    expect(snapshot.passedAt).toBe(150);

    // Back to the level: tick 0, no time passed yet.
    session.setEndless(false);
    expect(session.getSnapshot()).toMatchObject({ endless: false, passedAt: null });
  });

  it("an endless run short of a goal at maxTicks does not pass the level when it meets the goal later", () => {
    const { session } = endlessRun({ maxTicks: 50 });
    const snapshot = session.getSnapshot();
    expect(snapshot.status.kind).toBe("finished");
    expect(snapshot.goals.every((g) => g.met)).toBe(true);
    expect(snapshot.passedAt).toBeNull();
  });

  it("an endless run keeps going when the player removes its last source", () => {
    const legend = { S: { kind: "Shop", facing: "east", locked: false }, W: { kind: "Worker", facing: "east" }, L: { kind: "Ledger", facing: "east" } } as const;
    const { session } = endlessRun({ legend, constraints: [], goals: [{ deliver: 3, type: "Paid" }] }, (session, now) => {
      if (now === 5000) expect(Result.isSuccess(session.dispatch({ kind: "remove", at: { x: 1, y: 0 } }))).toBe(true);
    });
    expect(session.getSnapshot().status.kind).toBe("running");
  });
});

const issuesOf = (input: unknown): readonly PackIssue[] => {
  const exit = Effect.runSyncExit(Effect.flip(loadPack(input)));
  if (Exit.isFailure(exit)) throw new Error("pack loaded, expected PackInvalid");
  return exit.value.issues;
};

describe("traffic and endless checks", () => {
  const issues = (scenario: Level) => issuesOf(declare(scenario));

  it("rejects bad traffic settings, each at its path", () => {
    expect(issues(level({ every: 50, length: 50, factor: 0.5, growth: -1 }))).toEqual([
      { path: "scenarios[0].traffic.length", message: "must be less than every (50), got 50: each spike ends before the next one starts" },
      { path: "scenarios[0].traffic.factor", message: "must be a number >= 1, got 0.5: sources emit this many times as often in the first spike" },
      { path: "scenarios[0].traffic.growth", message: "must be a number >= 0, got -1: each later spike adds this to the factor" },
    ]);
    expect(issues(level({ every: 1.5, length: 0, factor: 2, growth: 0 })).map((i) => i.path)).toEqual(["scenarios[0].traffic.every", "scenarios[0].traffic.length"]);
  });

  it("rejects an endless level whose source runs out", () => {
    const finite = level(undefined, { endless: true, legend: { S: { kind: "FiniteShop", facing: "east" }, W: { kind: "Worker", facing: "east" }, L: { kind: "Ledger", facing: "east" } } });
    expect(issues(finite)).toEqual([
      { path: "scenarios[0].endless", message: '"FiniteShop" has a stream with a count; an endless level\'s sources omit count so they never run out' },
    ]);
  });
});
