import { Effect, Exit, Result } from "effect";
import { describe, expect, it } from "vitest";
import { createSession, createSim, loadPack, runScenario, type PackIssue, type Sim } from "../src/index.js";
import { defineCatalog, definePack, type ScenarioDecl } from "../src/pack/authoring.js";
import type { MachineState } from "../src/sim/archetypes/machine.js";
import { roll } from "../src/sim/rng.js";
import { belt, finish, load, nothing, tagged } from "./helpers.js";

// A merchant's webhook endpoint goes down for a while. Each kind of sender
// works for 3 ticks per hook, tries 4 times with 2 ticks between, and parks
// what it gives up on. Hook v1 lacks `url`, so a sender fails it on schema.
const sender = (workers: number, breaker?: { readonly opensAfter: number; readonly cooldown: number }) =>
  ({
    archetype: "machine",
    title: "Sender",
    doc: "",
    outputs: { out: "front", dlq: "right" },
    workers,
    recipes: [{ consume: "Hook", ticks: 3, emit: [{ port: "out", produce: "Sent", copy: ["id", "url"] }] }],
    unmatched: "refuse",
    failures: { maxAttempts: 4, backoff: { fixed: 2 }, exhausted: { route: "dlq" }, ...(breaker === undefined ? {} : { breaker }) },
  }) as const;

const catalog = defineCatalog({
  belt,
  events: {
    Hook: { doc: "", version: 2, fields: { id: "string", url: "string" }, versions: { 1: { id: "string" } }, key: ["id"] },
    Sent: { doc: "", fields: { id: "string", url: "string" }, key: ["id"] },
  },
  kinds: {
    Stripe: {
      archetype: "source",
      title: "Stripe",
      doc: "",
      whenBlocked: "wait",
      emits: [{ type: "Hook", every: 4, count: 60, payloads: [{ values: { id: { seq: "h-" }, url: "https://shop" } }] }],
    },
    OldStripe: {
      archetype: "source",
      title: "Old Stripe",
      doc: "",
      whenBlocked: "wait",
      emits: [{ type: "Hook", every: 4, count: 6, payloads: [{ version: 1, values: { id: { seq: "old-" } } }] }],
    },
    Guarded: sender(1, { opensAfter: 3, cooldown: 20 }),
    Naive: sender(1),
    Pair: sender(2, { opensAfter: 2, cooldown: 20 }),
    Shop: { archetype: "sink", title: "Shop", doc: "", accepts: ["Sent"], ticksPerEvent: 1, role: { kind: "external", dedupe: "idempotencyKey" } },
    DLQ: { archetype: "sink", title: "DLQ", doc: "", ticksPerEvent: 1, role: { kind: "deadLetter" } },
  },
});

type Level = ScenarioDecl<typeof catalog>;
type Fault = NonNullable<Level["faults"]>[number];
type Sender = "Guarded" | "Naive" | "Pair";

// The sender sits at 4,1, facing east: out to the shop, dead letters south.
const map = ["..........", ".S>>M>>>K.", "....v.....", "....D....."];
const outage = (from: number, until: number): Fault => ({ kinds: ["Guarded", "Naive", "Pair"], timing: "beforeEffect", during: { from, until } });

const level = (machine: Sender, faults: readonly Fault[], source: "Stripe" | "OldStripe" = "Stripe") =>
  load(
    definePack({
      id: "breaker",
      title: "",
      doc: "",
      catalog,
      scenarios: [
        {
          id: "level",
          title: "",
          brief: "",
          seed: 11,
          maxTicks: 900,
          map,
          legend: {
            S: { kind: source, facing: "east" },
            M: { kind: machine, facing: "east" },
            K: { kind: "Shop", facing: "east" },
            D: { kind: "DLQ", facing: "south" },
          },
          unlocked: ["belt"],
          faults,
          goals: [{ deliver: 1, type: "Sent", at: "Shop" }],
          solution: nothing(map),
        },
      ],
    }),
  );

const run = (machine: Sender, faults: readonly Fault[], source: "Stripe" | "OldStripe" = "Stripe") => finish(createSim(level(machine, faults, source), "level" as never));

const senderOf = (sim: Sim) => sim.layout.byCell.get(1 * sim.scenario.width + 4);

function machineState(sim: Sim): MachineState {
  const entity = sim.entities.get(senderOf(sim) ?? (-1 as never));
  if (entity?.archetype !== "machine") throw new Error("no sender at 4,1");
  return entity.state;
}

describe("outage windows", () => {
  it("fails only the attempts that finish inside the window", () => {
    const sim = run("Naive", [outage(40, 90)]);
    const failed = tagged(sim.history, "failed");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((t) => t.tick >= 40 && t.tick < 90)).toBe(true);
  });

  it("starts at `from` and stops before `until`", () => {
    // Nothing differs before the first attempt finishes, so it finishes at the same tick in every run.
    const first = tagged(run("Naive", []).history, "produced")[0];
    if (first === undefined) throw new Error("nothing produced");
    const at = first.tick;
    expect(tagged(run("Naive", [outage(at, at + 1)]).history, "failed").map((t) => t.tick)).toEqual([at]);
    const before = run("Naive", [outage(at - 2, at)]);
    expect(tagged(before.history, "failed")).toEqual([]);
    expect(tagged(before.history, "produced")[0]?.tick).toBe(at);
  });

  it("leaves attempts outside the window to their identity-keyed rolls", () => {
    const flaky: Fault = { kinds: ["Naive"], chance: 0.3, timing: "beforeEffect" };
    const sim = run("Naive", [outage(40, 90), flaky]);
    const outside = (tick: number) => tick < 40 || tick >= 90;
    const failsOnLuck = (key: string, attempt: number) => roll(sim.scenario.seed, "fault", 1, key, attempt) < 0.3;

    const failed = tagged(sim.history, "failed").filter((t) => outside(t.tick));
    expect(failed.length).toBeGreaterThan(0);
    for (const t of failed) expect(failsOnLuck(sim.log.get(t.event).idempotencyKey, t.attempt)).toBe(true);

    // A success is the attempt after the event's last failure.
    const tries = new Map<number, number>();
    for (const t of tagged(sim.history, "failed")) tries.set(t.event, t.attempt);
    const succeeded = tagged(sim.history, "produced").filter((t) => outside(t.tick));
    expect(succeeded.length).toBeGreaterThan(0);
    for (const t of succeeded) expect(failsOnLuck(sim.log.get(t.cause).idempotencyKey, (tries.get(t.cause) ?? 0) + 1)).toBe(false);
  });
});

describe("circuit breakers", () => {
  it("opens after opensAfter failures in a row and refuses new parcels while open", () => {
    const guarded = run("Guarded", [outage(40, 300)]);
    const first = tagged(guarded.history, "breakerOpened")[0];
    if (first === undefined) throw new Error("the breaker never opened");
    expect(tagged(guarded.history, "failed").filter((t) => t.tick <= first.tick)).toHaveLength(3);

    // Two workers, so a slot frees up while the breaker is open once a hook runs out of retries.
    const pair = run("Pair", [outage(30, 300)]);
    const sender = senderOf(pair);
    const opened = tagged(pair.history, "breakerOpened");
    expect(tagged(pair.history, "failed").filter((t) => t.tick <= (opened[0]?.tick ?? 0))).toHaveLength(2);
    expect(pair.metrics.deadLettered).toBeGreaterThan(0);
    for (const t of opened) {
      const accepted = tagged(pair.history, "accepted").filter((a) => a.entity === sender && a.tick >= t.tick && a.tick < t.tick + 20);
      expect(accepted).toEqual([]);
    }
  });

  it("probes with the lowest held retry, reopens when the probe fails, and closes when one succeeds", () => {
    let probes = 0;
    const sim = createSim(level("Pair", [outage(30, 140)]), "level" as never);
    finish(sim, (s) => {
      const b = machineState(s).breaker;
      if (b.state !== "halfOpen" || b.probe === null) return;
      const slots = machineState(s).slots;
      // The probe is the held retry in the lowest slot, and every other retry waits.
      expect(b.probe).toBe(slots.findIndex((slot) => slot.phase === "working" || slot.phase === "backoff"));
      expect(slots.filter((slot) => slot.phase === "working")).toHaveLength(1);
      probes++;
    });
    expect(probes).toBeGreaterThan(0);

    const opened = tagged(sim.history, "breakerOpened");
    const closed = tagged(sim.history, "breakerClosed");
    expect(opened.length).toBeGreaterThan(1);
    expect(closed).toHaveLength(1);
    const reopened = opened.slice(1);
    for (const t of reopened) {
      // A failed probe is a real attempt: the same tick records its failure and the next retry.
      const failure = tagged(sim.history, "failed").find((f) => f.tick === t.tick && f.event === t.event);
      expect(failure).toBeDefined();
      expect(t.tick).toBeGreaterThanOrEqual(30);
      expect(t.tick).toBeLessThan(140);
    }
    const last = closed[0];
    if (last === undefined) throw new Error("the breaker never closed");
    expect(last.tick).toBeGreaterThanOrEqual(140);
    expect(machineState(sim).breaker).toEqual({ state: "closed", failures: 0 });
  });

  it("records a held retry's real resume tick", () => {
    const sim = run("Guarded", [outage(40, 300)]);
    const held = tagged(sim.history, "retrying").filter((t) => t.held);
    expect(held.length).toBeGreaterThan(0);
    for (const t of held) {
      expect(t.at).toBe(t.tick);
      const planned = tagged(sim.history, "retrying").find((p) => !p.held && p.event === t.event && p.attempt === t.attempt);
      expect(planned?.at).toBeLessThan(t.at);
    }
  });

  it("does not extend an open breaker with failures of attempts that were already running", () => {
    const sim = run("Pair", [outage(30, 400)]);
    const first = tagged(sim.history, "breakerOpened")[0];
    if (first === undefined) throw new Error("the breaker never opened");
    const stragglers = tagged(sim.history, "failed").filter((t) => t.tick > first.tick && t.tick < first.tick + 20);
    expect(stragglers.length).toBeGreaterThan(0);
    const reopenedEarly = tagged(sim.history, "breakerOpened").filter((t) => t.tick > first.tick && t.tick < first.tick + 20);
    expect(reopenedEarly).toEqual([]);
    // The cooldown runs from the first opening, so the probe resumes exactly when it ends.
    const resumed = tagged(sim.history, "retrying").find((t) => t.held);
    expect(resumed?.tick).toBe(first.tick + 20);
  });

  it("does not count schema failures", () => {
    const sim = run("Guarded", [], "OldStripe");
    expect(tagged(sim.history, "failed").filter((t) => t.reason === "schema")).toHaveLength(6);
    expect(tagged(sim.history, "breakerOpened")).toEqual([]);
    expect(sim.metrics.deadLettered).toBe(6);
  });
});

describe("an outage level", () => {
  // The same layout with either sender: only the breaker keeps the outage out of the DLQ.
  const placed = (kind: Sender) => ({ map: ["..........", "....M.....", "..........", ".........."], legend: { M: { kind, facing: "east" as const } } });
  const pack = load(
    definePack({
      id: "outage",
      title: "",
      doc: "",
      catalog,
      scenarios: [
        {
          id: "outage",
          title: "",
          brief: "",
          seed: 5,
          maxTicks: 900,
          map: ["..........", ".S>>.>>>K.", "....v.....", "....D....."],
          legend: { S: { kind: "Stripe", facing: "east" }, K: { kind: "Shop", facing: "east" }, D: { kind: "DLQ", facing: "south" } },
          unlocked: ["belt", "Guarded", "Naive"],
          faults: [outage(50, 200)],
          goals: [{ deliver: 50, type: "Sent", at: "Shop" }],
          constraints: [{ kind: "noLoss" }, { kind: "maxDeadLettered", n: 5 }],
          solution: placed("Guarded"),
          counterexamples: [{ why: "No breaker: every hook in the outage burns its retries and parks.", ...placed("Naive") }],
        },
      ],
    }),
  );
  const scenario = pack.scenarios[0];
  if (scenario === undefined) throw new Error("no scenario");

  it("keeps the DLQ under its limit with a breaker", () => {
    const report = Result.getOrThrow(runScenario(pack, scenario, { kind: "solution" }));
    expect(report.status.outcome).toEqual({ kind: "won" });
    expect(report.metrics.deadLettered).toBeLessThanOrEqual(5);
  });

  it("shows the open breaker on the building, in a flash and in the inspector", () => {
    const session = createSession(pack, scenario.id);
    session.loadSolution();
    const sender = () => session.frame().buildings.find((b) => b.kind === "Guarded");
    while (sender()?.breaker?.state !== "open" && session.getSnapshot().status.kind === "running") session.step();
    const frame = session.frame();
    expect(sender()?.breaker).toEqual({ state: "open", left: 1 });
    expect(frame.flashes.some((f) => f.tag === "breakerOpened" && f.at.x === 4 && f.at.y === 1)).toBe(true);
    const breakerFact = () => session.inspect({ kind: "cell", at: { x: 4, y: 1 } })?.facts.find((f) => f.kind === "text" && f.label === "Breaker");
    expect(breakerFact()).toMatchObject({ value: expect.stringMatching(/^open/) });

    while (sender()?.breaker?.state === "open") session.step();
    expect(sender()?.breaker).toMatchObject({ state: "halfOpen" });
    expect(breakerFact()).toMatchObject({ value: expect.stringMatching(/^half-open/) });
    session.dispose();
  });

  it("goes over it with the same layout and a sender without one", () => {
    const report = Result.getOrThrow(runScenario(pack, scenario, { kind: "counterexample", index: 1 }));
    expect(report.status.outcome).toEqual({ kind: "lost", reason: { kind: "constraint", index: 1 } });
    expect(report.metrics.deadLettered).toBeGreaterThan(5);
  });
});

describe("loading breakers and outages", () => {
  const issuesOf = (decl: unknown): readonly PackIssue[] => {
    const exit = Effect.runSyncExit(Effect.flip(loadPack(decl)));
    if (Exit.isFailure(exit)) throw new Error("pack loaded, expected PackInvalid");
    return exit.value.issues;
  };
  const decl = (breaker: { readonly opensAfter: number; readonly cooldown: number }, during: { readonly from: number; readonly until: number }) => ({
    id: "bad",
    title: "",
    doc: "",
    catalog: { ...catalog, kinds: { ...catalog.kinds, Guarded: sender(1, breaker) } },
    scenarios: [
      {
        id: "level",
        title: "",
        brief: "",
        seed: 1,
        maxTicks: 100,
        map,
        legend: { S: { kind: "Stripe", facing: "east" }, M: { kind: "Guarded", facing: "east" }, K: { kind: "Shop", facing: "east" }, D: { kind: "DLQ", facing: "south" } },
        unlocked: ["belt"],
        faults: [{ kinds: ["Guarded"], timing: "beforeEffect", during }],
        goals: [{ deliver: 1, at: "Shop" }],
        solution: nothing(map),
      },
    ],
  });

  it("rejects a breaker that a run of one event's failures cannot open before its last attempt", () => {
    expect(issuesOf(decl({ opensAfter: 4, cooldown: 10 }, { from: 0, until: 10 }))).toEqual([
      {
        path: "catalog.kinds.Guarded.failures.breaker.opensAfter",
        message: "must be below maxAttempts (4), so an event whose attempts fail in a row opens the breaker before it runs out of attempts",
      },
    ]);
  });

  it("rejects an outage window that ends before it starts or is not in whole ticks", () => {
    const issues = issuesOf(decl({ opensAfter: 3, cooldown: 10 }, { from: 10, until: 10 }));
    expect(issues.map((i) => i.path)).toEqual(["scenarios[0].faults[0].during.until"]);
    expect(issuesOf(decl({ opensAfter: 3, cooldown: 10 }, { from: 0.5, until: 10 })).map((i) => i.path)).toEqual(["scenarios[0].faults[0].during.from"]);
  });
});
