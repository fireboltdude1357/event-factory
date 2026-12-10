import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { createSim, loadPack, type Sim } from "../src/index.js";
import { defineCatalog, definePack, type ScenarioDecl } from "../src/pack/authoring.js";
import { inspect } from "../src/inspect.js";
import type { MachineState } from "../src/sim/archetypes/machine.js";
import { trace } from "../src/sim/sim.js";
import { belt, finish, load, nothing, play, tagged } from "./helpers.js";

interface Options {
  readonly captures?: number;
  readonly settlements?: number;
  readonly within?: number;
  readonly workers?: number;
  readonly ticks?: number;
  readonly maxAttempts?: number;
  readonly duplicateChance?: number;
  readonly breaker?: { readonly opensAfter: number; readonly cooldown: number };
}

const catalog = ({ captures = 5, settlements = 5, within = 20, workers = 1, ticks = 2, maxAttempts = 3, duplicateChance = 0, breaker }: Options) =>
  defineCatalog({
    belt,
    events: {
      Capture: { doc: "", fields: { paymentId: "string", amount: "number" } },
      Settlement: { doc: "", fields: { paymentId: "string", settled: "number" } },
      Reconciled: { doc: "", fields: { paymentId: "string", amount: "number", settled: "number" }, key: ["paymentId"] },
    },
    kinds: {
      Cards: {
        archetype: "source",
        title: "Cards",
        doc: "",
        whenBlocked: "wait",
        emits: [{ type: "Capture", every: 4, count: captures, payloads: [{ values: { paymentId: { seq: "p-" }, amount: 100 } }] }],
      },
      Bank: {
        archetype: "source",
        title: "Bank",
        doc: "",
        whenBlocked: "wait",
        emits: [{ type: "Settlement", every: 4, count: settlements, duplicateChance, payloads: [{ values: { paymentId: { seq: "p-" }, settled: 98 } }] }],
      },
      // Stream 0 takes the front side whenever it can, so every capture leaves before the first settlement line.
      Batch: {
        archetype: "source",
        title: "Batch",
        doc: "",
        whenBlocked: "wait",
        emits: [
          { type: "Capture", every: 1, count: captures, payloads: [{ values: { paymentId: { seq: "p-" }, amount: 100 } }] },
          { type: "Settlement", every: 1, count: settlements, payloads: [{ values: { paymentId: { seq: "p-" }, settled: 98 } }] },
        ],
      },
      Matcher: {
        archetype: "machine",
        title: "Matcher",
        doc: "",
        outputs: { out: "front", exceptions: "right" },
        workers,
        recipes: [
          {
            consume: "Capture",
            join: { type: "Settlement", on: "paymentId", within, expired: { route: "exceptions" } },
            ticks,
            emit: [{ port: "out", produce: "Reconciled", copy: ["paymentId", "amount", "settled"] }],
          },
        ],
        unmatched: "refuse",
        failures: { maxAttempts, backoff: { fixed: 3 }, exhausted: { route: "exceptions" }, ...(breaker === undefined ? {} : { breaker }) },
      },
      Ledger: { archetype: "sink", title: "Ledger", doc: "", accepts: ["Reconciled"], ticksPerEvent: 1, role: { kind: "external", dedupe: "idempotencyKey" } },
      Exceptions: { archetype: "sink", title: "Exceptions", doc: "", ticksPerEvent: 1, role: { kind: "deadLetter" } },
    },
  });

type Level = ScenarioDecl<ReturnType<typeof catalog>>;

// Captures come down from the top, settlement lines up from the bottom, and they merge onto the matcher's one input belt.
const twoFeeds = ["C>>v....", "...>M>L.", "B>>^X..."];
const oneFeed = ["S>>M>L", "...X.."];
const legend = {
  C: { kind: "Cards", facing: "east" },
  B: { kind: "Bank", facing: "east" },
  S: { kind: "Batch", facing: "east" },
  M: { kind: "Matcher", facing: "east" },
  L: { kind: "Ledger", facing: "east" },
  X: { kind: "Exceptions", facing: "south" },
} as const;

const run = (options: Options, map = twoFeeds, extra: Partial<Pick<Level, "faults" | "goals" | "maxTicks">> = {}, each?: (sim: Sim) => void): Sim => {
  const pack = load(
    definePack({
      id: "join",
      title: "",
      doc: "",
      catalog: catalog(options),
      scenarios: [
        {
          id: "reconcile",
          title: "",
          brief: "",
          seed: 11,
          maxTicks: 800,
          map,
          legend,
          unlocked: ["belt"],
          goals: [{ deliver: 1, type: "Reconciled", at: "Ledger" }],
          solution: nothing(map),
          ...extra,
        },
      ],
    }),
  );
  const scenario = pack.scenarios[0];
  if (scenario === undefined) throw new Error("no scenario");
  return finish(createSim(pack, scenario), each);
};

const entityAt = (sim: Sim, x: number, y: number) => sim.layout.byCell.get(y * sim.scenario.width + x);
const reconciled = (sim: Sim) => tagged(sim.history, "delivered").map((t) => sim.log.get(t.event));
const parked = (sim: Sim) => tagged(sim.history, "deadLettered").map((t) => sim.log.get(t.event));

describe("windowed joins", () => {
  it("pairs halves that meet within the window into one event with fields from both", () => {
    const sim = run({});
    const events = reconciled(sim);
    expect(events.map((e) => e.payload)).toEqual(
      ["p-1", "p-2", "p-3", "p-4", "p-5"].map((paymentId) => ({ paymentId, amount: 100, settled: 98 })),
    );
    for (const event of events) {
      if (event.origin.kind !== "caused" || event.origin.joined === undefined) throw new Error("not a join product");
      const [by, joined] = [sim.log.get(event.origin.by), sim.log.get(event.origin.joined)];
      expect([by.type, by.payload.paymentId]).toEqual(["Capture", event.payload.paymentId]);
      expect([joined.type, joined.payload.paymentId]).toEqual(["Settlement", event.payload.paymentId]);
      expect(event.correlation).toBe(by.id);
      expect(trace(sim, joined.id).descendants.map((d) => d.event.id)).toEqual([event.id]);
      expect(trace(sim, event.id).joined.map((e) => e.id)).toEqual([joined.id]);
    }
    expect(tagged(sim.history, "joined")).toHaveLength(5);
    expect(tagged(sim.history, "expired")).toHaveLength(0);
    expect(sim.status.kind === "finished" && sim.status.outcome).toEqual({ kind: "won" });
  });

  it("expires a half whose partner never comes to the expired port, the tick after its window", () => {
    const within = 12;
    const sim = run({ settlements: 4, within });
    const [expired, ...more] = tagged(sim.history, "expired");
    if (expired === undefined) throw new Error("nothing expired");
    expect(more).toHaveLength(0);
    expect(sim.log.get(expired.event).payload.paymentId).toBe("p-5");
    const arrived = tagged(sim.history, "accepted").find((t) => t.event === expired.event && t.entity === entityAt(sim, 4, 1));
    expect(expired.tick).toBe((arrived?.tick ?? 0) + within + 1);
    expect(parked(sim).map((e) => [e.type, e.payload.paymentId])).toEqual([["Capture", "p-5"]]);
    expect(reconciled(sim)).toHaveLength(4);
  });

  it("shows an expired half stuck behind an unlinked expired port in the inspector", () => {
    const facts: string[] = [];
    const watch = (sim: Sim) => {
      const entity = entityAt(sim, 4, 1);
      const matcher = entity === undefined ? undefined : sim.entities.get(entity);
      if (entity === undefined || matcher?.archetype !== "machine" || matcher.state.outbox.length === 0 || facts.length > 0) return;
      for (const fact of inspect(sim, { kind: "entity", entity })?.facts ?? [])
        if (fact.kind === "event") facts.push(`${fact.label}: ${sim.log.get(fact.event).payload.paymentId}`);
    };
    run({ settlements: 4, within: 12 }, ["C>>v....", "...>M>L.", "B>>^...."], { goals: [{ deliver: 5, type: "Reconciled", at: "Ledger" }] }, watch);
    expect(facts).toEqual(["Expired, waiting to send: p-5"]);
  });

  // The machine's facts, once, the first tick `when` holds for its state.
  const machineFacts = (when: (state: MachineState) => boolean) => {
    const facts: string[] = [];
    const watch = (sim: Sim) => {
      const entity = entityAt(sim, 3, 0);
      const matcher = entity === undefined ? undefined : sim.entities.get(entity);
      if (entity === undefined || matcher?.archetype !== "machine" || facts.length > 0 || !when(matcher.state)) return;
      for (const fact of inspect(sim, { kind: "entity", entity })?.facts ?? []) {
        if (fact.kind !== "event") continue;
        const event = sim.log.get(fact.event);
        facts.push(`${fact.label}: ${event.type} ${event.payload.paymentId}`);
      }
    };
    return { facts, watch };
  };

  it("shows both halves of each pair waiting for a worker in the inspector", () => {
    const { facts, watch } = machineFacts((state) => state.paired.length > 1);
    run({ captures: 3, settlements: 3, ticks: 20 }, oneFeed, { goals: [{ deliver: 3, type: "Reconciled", at: "Ledger" }] }, watch);
    expect(facts.filter((f) => f.startsWith("Paired"))).toEqual([
      "Paired, waiting for a worker: Capture p-2",
      "Paired with: Settlement p-2",
      "Paired, waiting for a worker: Capture p-3",
      "Paired with: Settlement p-3",
    ]);
  });

  it("shows both halves held for a retry while the failed attempt's output waits to send", () => {
    const { facts, watch } = machineFacts((state) => state.slots.some((s) => s.phase === "sending" && s.then !== null));
    const fault = { kinds: ["Matcher"], chance: 1, timing: "afterEffect" } as const;
    run({ captures: 1, settlements: 1 }, ["S>>M..", "...X.."], { faults: [fault] }, watch);
    expect(facts).toEqual(["Worker 1: sending: Reconciled p-1", "Worker 1: held for attempt 2: Capture p-1", "Worker 1: joined with: Settlement p-1"]);
  });

  // Wall time stands in for a work count. On a loaded machine this size took 3.7 s with keyed pairing and 47.6 s with the old
  // rescan of the window, so the 15 s limit has room for load and still catches the rescan coming back.
  it("keeps a tick cheap while a large window holds no partners", { timeout: 15_000 }, () => {
    const sim = run({ captures: 2800, settlements: 1, within: 8000 }, oneFeed, { maxTicks: 6000, goals: [{ deliver: 2, type: "Reconciled", at: "Ledger" }] });
    const entity = entityAt(sim, 3, 0);
    const matcher = entity === undefined ? undefined : sim.entities.get(entity);
    expect(matcher?.archetype === "machine" ? matcher.state.window.length : 0).toBe(2799);
    expect(reconciled(sim).map((e) => e.payload.paymentId)).toEqual(["p-1"]);
  });

  it("pairs a batch of 20 captures followed by 20 settlement lines with one worker", () => {
    const sim = run({ captures: 20, settlements: 20, within: 120, workers: 1 }, oneFeed, { goals: [{ deliver: 20, type: "Reconciled", at: "Ledger" }] });
    const types = tagged(sim.history, "accepted")
      .filter((t) => t.entity === entityAt(sim, 3, 0))
      .map((t) => sim.log.get(t.event).type);
    expect(types).toEqual([...Array<string>(20).fill("Capture"), ...Array<string>(20).fill("Settlement")]);
    expect(reconciled(sim)).toHaveLength(20);
    expect(tagged(sim.history, "expired")).toHaveLength(0);
    expect(sim.status.kind === "finished" && sim.status.outcome).toEqual({ kind: "won" });
  });

  it("expires the batch when the window is shorter than the bank's delay", () => {
    const sim = run({ captures: 20, settlements: 20, within: 10 }, oneFeed, { goals: [{ deliver: 20, type: "Reconciled", at: "Ledger" }] });
    expect(tagged(sim.history, "expired").length).toBeGreaterThan(0);
    expect(reconciled(sim).length).toBeLessThan(20);
  });

  it("retries a pair whose work fails, and the pair still reconciles", () => {
    const sim = run({ maxAttempts: 8 }, twoFeeds, { faults: [{ kinds: ["Matcher"], chance: 0.5, timing: "beforeEffect" }] });
    expect(tagged(sim.history, "retrying").length).toBeGreaterThan(0);
    expect(reconciled(sim)).toHaveLength(5);
    expect(parked(sim)).toEqual([]);
  });

  it("sends both halves of a pair that runs out of retries to the exhausted port", () => {
    const poison = { kinds: ["Matcher"], event: "Capture", where: { field: "paymentId", is: "p-2" }, timing: "beforeEffect" } as const;
    const sim = run({ maxAttempts: 3 }, twoFeeds, { faults: [poison] });
    expect(tagged(sim.history, "failed").filter((t) => sim.log.get(t.event).payload.paymentId === "p-2")).toHaveLength(3);
    expect(
      parked(sim)
        .map((e) => [e.type, e.payload.paymentId])
        .sort(),
    ).toEqual([
      ["Capture", "p-2"],
      ["Settlement", "p-2"],
    ]);
    expect(reconciled(sim).map((e) => e.payload.paymentId)).toEqual(["p-1", "p-3", "p-4", "p-5"]);
    for (const half of parked(sim)) {
      const tags = trace(sim, half.id).timeline.map((t) => t.tag);
      expect([tags.filter((t) => t === "failed").length, tags.filter((t) => t === "retrying").length]).toEqual([3, 2]);
    }
  });

  it("conserves parcels on every tick while halves wait and a pair is in backoff", () => {
    let both = false;
    const watch = (sim: Sim) => {
      const entity = entityAt(sim, 4, 1);
      const matcher = entity === undefined ? undefined : sim.entities.get(entity);
      if (matcher?.archetype !== "machine") return;
      both ||= matcher.state.window.length > 0 && matcher.state.slots.some((s) => s.phase === "backoff");
    };
    const sim = run({ captures: 8, settlements: 8, maxAttempts: 4 }, twoFeeds, { faults: [{ kinds: ["Matcher"], chance: 0.6, timing: "afterEffect" }] }, watch);
    expect(both).toBe(true);
    expect(sim.status.kind).toBe("finished");
  });

  it("probes a half-open breaker with one pair, as one job", () => {
    let probes = 0;
    const watch = (sim: Sim) => {
      const entity = entityAt(sim, 4, 1);
      const matcher = entity === undefined ? undefined : sim.entities.get(entity);
      if (matcher?.archetype !== "machine" || matcher.state.breaker.state !== "halfOpen" || matcher.state.breaker.probe === null) return;
      const working = matcher.state.slots.filter((s) => s.phase === "working");
      expect(working).toHaveLength(1);
      expect(working[0]?.phase === "working" && working[0].partner).not.toBeNull();
      probes++;
    };
    const outage = { kinds: ["Matcher"], timing: "beforeEffect", during: { from: 10, until: 40 } } as const;
    const sim = run({ captures: 8, settlements: 8, workers: 2, maxAttempts: 4, within: 60, breaker: { opensAfter: 2, cooldown: 8 } }, twoFeeds, { faults: [outage] }, watch);
    expect(probes).toBeGreaterThan(0);
    const closed = tagged(sim.history, "breakerClosed");
    expect(closed).toHaveLength(1);
    expect(sim.log.get(closed[0]?.event ?? (-1 as never)).type).toBe("Capture");
    expect(reconciled(sim).length + parked(sim).filter((e) => e.type === "Capture").length).toBe(8);
  });

  it("lets a partner into the window while the breaker is open, so its half never expires waiting on the belt", () => {
    const outage = { kinds: ["Matcher"], timing: "beforeEffect", during: { from: 10, until: 40 } } as const;
    const sim = run({ captures: 8, settlements: 8, workers: 2, maxAttempts: 4, within: 20, breaker: { opensAfter: 2, cooldown: 30 } }, twoFeeds, { faults: [outage] });
    expect(tagged(sim.history, "breakerOpened").length).toBeGreaterThan(0);
    expect(tagged(sim.history, "expired")).toEqual([]);
    expect(reconciled(sim)).toHaveLength(8);
  });

  it("expires a redelivered half after its pair is done", () => {
    const sim = run({ duplicateChance: 1, within: 40 });
    const expired = tagged(sim.history, "expired");
    expect(expired).toHaveLength(5);
    for (const t of expired) {
      expect(sim.duplicates.has(t.parcel)).toBe(true);
      expect(sim.log.get(t.event).type).toBe("Settlement");
    }
    expect(reconciled(sim)).toHaveLength(5);
  });
});

// One order fans out to two handlers whose events meet again at a join: two paths from one root to one event.
const fanCatalog = defineCatalog({
  belt,
  events: {
    Order: { doc: "", fields: { id: "string" } },
    Capture: { doc: "", fields: { id: "string", amount: "number" } },
    Settlement: { doc: "", fields: { id: "string", settled: "number" } },
    Reconciled: { doc: "", fields: { id: "string", amount: "number", settled: "number" } },
  },
  kinds: {
    Shop: { archetype: "source", title: "Shop", doc: "", whenBlocked: "wait", emits: [{ type: "Order", every: 4, count: 1, payloads: [{ values: { id: { seq: "o-" } } }] }] },
    Topic: { archetype: "broker", title: "Topic", doc: "", delivery: "fanout", capacity: 4, whenFull: "block" },
    Capturer: {
      archetype: "machine",
      title: "Capturer",
      doc: "",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "Order", ticks: 1, emit: [{ port: "out", produce: "Capture", copy: ["id"], set: { amount: 100 } }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },
    Settler: {
      archetype: "machine",
      title: "Settler",
      doc: "",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "Order", ticks: 3, emit: [{ port: "out", produce: "Settlement", copy: ["id"], set: { settled: 98 } }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },
    Matcher: {
      archetype: "machine",
      title: "Matcher",
      doc: "",
      outputs: { out: "front" },
      workers: 1,
      recipes: [
        {
          consume: "Capture",
          join: { type: "Settlement", on: "id", within: 30, expired: "drop" },
          ticks: 1,
          emit: [{ port: "out", produce: "Reconciled", copy: ["id", "amount", "settled"] }],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    },
    Audit: { archetype: "sink", title: "Audit", doc: "", ticksPerEvent: 1, role: { kind: "external", dedupe: "none" } },
  },
});

describe("trace through a join", () => {
  const map = [".>>>v..", ".A..v..", "ST..>MK", ".B..^..", ".>>>^.."];
  const sim = play(
    load(
      definePack({
        id: "fan-join",
        title: "",
        doc: "",
        catalog: fanCatalog,
        scenarios: [
          {
            id: "diamond",
            title: "",
            brief: "",
            seed: 1,
            maxTicks: 200,
            map,
            legend: {
              S: { kind: "Shop", facing: "east" },
              T: { kind: "Topic", facing: "east" },
              A: { kind: "Capturer", facing: "north" },
              B: { kind: "Settler", facing: "south" },
              M: { kind: "Matcher", facing: "east" },
              K: { kind: "Audit", facing: "east" },
            },
            unlocked: ["belt"],
            goals: [{ deliver: 1, type: "Reconciled" }],
            solution: nothing(map),
          },
        ],
      }),
    ),
  );

  it("lists an event reached through both parents once", () => {
    const order = tagged(sim.history, "emitted")[0];
    if (order === undefined) throw new Error("no order");
    const descendants = trace(sim, order.event).descendants.map((d) => d.event.type);
    expect(descendants.filter((t) => t === "Reconciled")).toHaveLength(1);
    expect([...descendants].sort()).toEqual(["Capture", "Reconciled", "Settlement"]);
  });

  it("shows the second parent beside the path through the first", () => {
    const done = tagged(sim.history, "delivered")[0];
    if (done === undefined) throw new Error("nothing reconciled");
    const t = trace(sim, done.event);
    expect(t.path.map((e) => e.type)).toEqual(["Order", "Capture", "Reconciled"]);
    expect(t.joined.map((e) => e.type)).toEqual(["Settlement"]);
    expect(t.timeline.some((r) => r.tag === "joined")).toBe(true);
  });
});

describe("loading a join", () => {
  const events = {
    Capture: { doc: "", fields: { paymentId: "string", amount: "number" } },
    Settlement: { doc: "", fields: { paymentId: "string", settled: "number", amount: "string" } },
    Reconciled: { doc: "", fields: { paymentId: "string", settled: "number" } },
  };
  const issues = (recipe: Record<string, unknown>, eventOverrides: Record<string, unknown> = {}, later: readonly Record<string, unknown>[] = []) => {
    const decl = {
      id: "bad",
      title: "",
      doc: "",
      catalog: {
        belt,
        events: { ...events, ...eventOverrides },
        kinds: {
          M: {
            archetype: "machine",
            title: "",
            doc: "",
            outputs: { out: "front", exceptions: "right" },
            workers: 1,
            recipes: [
              {
                consume: "Capture",
                join: { type: "Settlement", on: "paymentId", within: 5, expired: { route: "exceptions" } },
                ticks: 1,
                emit: [{ port: "out", produce: "Reconciled", copy: ["paymentId", "settled"] }],
                ...recipe,
              },
              ...later,
            ],
            unmatched: "refuse",
            failures: { maxAttempts: 1, exhausted: "drop" },
          },
          K: { archetype: "sink", title: "", doc: "", ticksPerEvent: 1, role: { kind: "external", dedupe: "none" } },
        },
      },
      scenarios: [
        { id: "l", title: "", brief: "", seed: 1, maxTicks: 10, map: ["MK"], legend: { M: { kind: "M", facing: "east" }, K: { kind: "K", facing: "east" } }, unlocked: ["belt"], goals: [{ deliver: 1 }], solution: nothing(["MK"]) },
      ],
    };
    // A defect in the loader throws here instead of reading as a clean load.
    return Effect.runSync(Effect.match(loadPack(decl), { onFailure: (e) => e.issues.map((i) => `${i.path}: ${i.message}`), onSuccess: () => [] }));
  };
  const at = "catalog.kinds.M.recipes[0]";

  it("loads a join whose copy reads fields from both types", () => {
    expect(issues({})).toEqual([]);
  });

  it("names the exact path of each mistake", () => {
    expect(issues({ join: { type: "Nope", on: "paymentId", within: 5, expired: "drop" } })).toContain(`${at}.join.type: unknown event "Nope"`);
    expect(issues({ join: { type: "Capture", on: "paymentId", within: 5, expired: "drop" } })).toContain(
      `${at}.join.type: a join pairs two different event types; "Capture" is also what the recipe consumes`,
    );
    expect(issues({ join: { type: "Settlement", on: "settled", within: 5, expired: "drop" } })).toContain(`${at}.join.on: Capture has no field "settled"`);
    expect(issues({ join: { type: "Settlement", on: "amount", within: 5, expired: "drop" } })).toContain(
      `${at}.join.on: "amount" is number on Capture but string on Settlement`,
    );
    expect(issues({ join: { type: "Settlement", on: "paymentId", within: 0, expired: "drop" } })).toContain(`${at}.join.within: must be an integer >= 1, got 0`);
    expect(issues({ join: { type: "Settlement", on: "paymentId", within: 5, expired: { route: "nowhere" } } })).toContain(
      `${at}.join.expired.route: port "nowhere" is not in outputs (out, exceptions)`,
    );
    expect(issues({ where: { field: "amount", above: 1 } })).toContain(`${at}.where: a join recipe cannot have a where: it pairs every event of both types`);
    expect(issues({ emit: [{ forward: "out" }] })).toContain(`${at}.emit[0].forward: a join recipe only produces: it has two inputs, so there is no one event to forward`);
    expect(issues({ emit: [{ port: "out", produce: "Reconciled", copy: ["paymentId", "nope"], set: { settled: 1 } }] })).toContain(
      `${at}.emit[0].copy[1]: Capture or Settlement has no field "nope"`,
    );
  });

  it("checks a join's copy against every version of both types", () => {
    const fee = {
      Settlement: { doc: "", version: 2, fields: { paymentId: "string", settled: "number" }, key: ["paymentId"], versions: { 1: { paymentId: "string", settled: "number", fee: "number" } } },
      Reconciled: { doc: "", fields: { paymentId: "string", settled: "number", fee: "number" } },
    };
    expect(issues({ emit: [{ port: "out", produce: "Reconciled", copy: ["paymentId", "settled", "fee"] }] }, fee)).toEqual([]);
  });

  it("rejects a version of either type without the join field", () => {
    const old = { Settlement: { doc: "", version: 2, fields: { paymentId: "string", settled: "number" }, key: ["settled"], versions: { 1: { settled: "number" } } } };
    expect(issues({}, old)).toEqual([`${at}.join.on: Settlement v1 has no field "paymentId"; every version of a joined type needs the join field`]);
  });

  it("checks the joined type's copy when some version of the consumed type lacks the field", () => {
    const fee = {
      Capture: { doc: "", version: 2, fields: { paymentId: "string", amount: "number" }, key: ["paymentId"], versions: { 1: { paymentId: "string", amount: "number", fee: "number" } } },
      Settlement: { doc: "", fields: { paymentId: "string", settled: "number", fee: "string" } },
      Reconciled: { doc: "", fields: { paymentId: "string", settled: "number", fee: "number" } },
    };
    expect(issues({ emit: [{ port: "out", produce: "Reconciled", copy: ["paymentId", "settled", "fee"] }] }, fee)).toEqual([
      `${at}.emit[0].copy[2]: "fee" is string on Settlement but number on Reconciled`,
    ]);
  });

  describe("beside other recipes", () => {
    const more = { Refund: { doc: "", fields: { paymentId: "string", settled: "number" } }, Chargeback: { doc: "", fields: { paymentId: "string", settled: "number" } } };
    const joining = (consume: string, type: string) => ({
      consume,
      join: { type, on: "paymentId", within: 5, expired: "drop" },
      ticks: 1,
      emit: [{ port: "out", produce: "Reconciled", copy: ["paymentId", "settled"] }],
    });
    const second = "catalog.kinds.M.recipes[1]";

    it("rejects a join whose partner type an earlier join takes", () => {
      expect(issues({}, more, [joining("Refund", "Settlement")])).toEqual([`${second}: recipes[0] takes every Settlement first, so this join never gets one`]);
    });

    it("rejects a join that consumes a type an earlier join takes", () => {
      expect(issues({}, more, [joining("Settlement", "Refund")])).toEqual([`${second}: recipes[0] takes every Settlement first, so this join never gets one`]);
    });

    it("rejects a join behind a recipe that consumes every event of one of its types", () => {
      const plain = { consume: "Refund", ticks: 1, emit: [{ forward: "out" }] };
      expect(issues({}, more, [plain, joining("Refund", "Chargeback")])).toEqual([
        `catalog.kinds.M.recipes[2]: recipes[1] takes every Refund first, so this join never gets one`,
      ]);
    });

    it("rejects a recipe that consumes either of an earlier join's types", () => {
      const plain = (consume: string) => ({ consume, where: { field: "paymentId", is: "p-1" }, ticks: 1, emit: [{ forward: "out" }] });
      expect(issues({}, more, [plain("Settlement")])).toEqual([`${second}: recipes[0] takes every Settlement first, so this recipe never runs`]);
      expect(issues({}, more, [plain("Capture")])).toEqual([`${second}: recipes[0] takes every Capture first, so this recipe never runs`]);
      expect(issues({}, more, [plain("Refund")])).toEqual([]);
    });

    it("loads joins over different types, and a join behind a recipe with a where", () => {
      expect(issues({}, more, [joining("Refund", "Chargeback")])).toEqual([]);
      const some = { consume: "Refund", where: { field: "settled", above: 1 }, ticks: 1, emit: [{ forward: "out" }] };
      expect(issues({}, more, [some, joining("Refund", "Chargeback")])).toEqual([]);
    });
  });
});

// Capture v2 dropped `fee`, which settlement lines carry from v2 on. A join copies `fee` from whichever half has it.
const versionedCatalog = defineCatalog({
  belt,
  events: {
    Capture: { doc: "", version: 2, fields: { paymentId: "string", amount: "number" }, key: ["paymentId"], versions: { 1: { paymentId: "string", amount: "number", fee: "number" } } },
    Settlement: { doc: "", version: 2, fields: { paymentId: "string", fee: "number" }, key: ["paymentId"], versions: { 1: { paymentId: "string" } } },
    Reconciled: { doc: "", fields: { paymentId: "string", amount: "number", fee: "number" }, key: ["paymentId"] },
  },
  kinds: {
    Batch: {
      archetype: "source",
      title: "Batch",
      doc: "",
      whenBlocked: "wait",
      emits: [
        // a-1: only the settlement line has fee. b-1: neither half has it. c-1: only the capture has it.
        { type: "Capture", every: 1, count: 1, payloads: [{ values: { paymentId: { seq: "a-" }, amount: 100 } }] },
        { type: "Capture", every: 1, count: 1, payloads: [{ values: { paymentId: { seq: "b-" }, amount: 100 } }] },
        { type: "Capture", every: 1, count: 1, payloads: [{ version: 1, values: { paymentId: { seq: "c-" }, amount: 100, fee: 3 } }] },
        { type: "Settlement", every: 1, count: 1, payloads: [{ values: { paymentId: { seq: "a-" }, fee: 2 } }] },
        { type: "Settlement", every: 1, count: 1, payloads: [{ version: 1, values: { paymentId: { seq: "b-" } } }] },
        { type: "Settlement", every: 1, count: 1, payloads: [{ version: 1, values: { paymentId: { seq: "c-" } } }] },
      ],
    },
    Matcher: {
      archetype: "machine",
      title: "Matcher",
      doc: "",
      outputs: { out: "front", exceptions: "right" },
      workers: 1,
      recipes: [
        {
          consume: "Capture",
          join: { type: "Settlement", on: "paymentId", within: 40, expired: { route: "exceptions" } },
          ticks: 1,
          emit: [{ port: "out", produce: "Reconciled", copy: ["paymentId", "amount", "fee"] }],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 3, backoff: { fixed: 1 }, exhausted: { route: "exceptions" } },
    },
    Ledger: { archetype: "sink", title: "Ledger", doc: "", accepts: ["Reconciled"], ticksPerEvent: 1, role: { kind: "external", dedupe: "idempotencyKey" } },
    Exceptions: { archetype: "sink", title: "Exceptions", doc: "", ticksPerEvent: 1, role: { kind: "deadLetter" } },
  },
});

describe("a join over schema versions", () => {
  const sim = play(
    load(
      definePack({
        id: "join-versions",
        title: "",
        doc: "",
        catalog: versionedCatalog,
        scenarios: [
          {
            id: "fees",
            title: "",
            brief: "",
            seed: 1,
            maxTicks: 300,
            map: oneFeed,
            legend: { S: { kind: "Batch", facing: "east" }, M: { kind: "Matcher", facing: "east" }, L: { kind: "Ledger", facing: "east" }, X: { kind: "Exceptions", facing: "south" } },
            unlocked: ["belt"],
            goals: [{ deliver: 2, type: "Reconciled", at: "Ledger" }],
            solution: nothing(oneFeed),
          },
        ],
      }),
    ),
  );

  it("copies a field the consumed event's version lacks from its partner", () => {
    expect(
      reconciled(sim)
        .map((e) => e.payload)
        .sort((a, b) => String(a.paymentId).localeCompare(String(b.paymentId))),
    ).toEqual([
      { paymentId: "a-1", amount: 100, fee: 2 },
      { paymentId: "c-1", amount: 100, fee: 3 },
    ]);
  });

  it("fails a pair with reason schema only when neither half has a copied field, and parks both halves", () => {
    const schema = tagged(sim.history, "failed").filter((t) => t.reason === "schema");
    expect(schema.map((t) => [sim.log.get(t.event).payload.paymentId, t.reason === "schema" && t.field])).toEqual([["b-1", "fee"]]);
    expect(tagged(sim.history, "retrying")).toEqual([]);
    expect(
      parked(sim)
        .map((e) => [e.type, e.payload.paymentId])
        .sort(),
    ).toEqual([
      ["Capture", "b-1"],
      ["Settlement", "b-1"],
    ]);
  });
});

// The product is the joined type, with the joined line's key and a field only that line has. `constructor` is also an Object.prototype member.
const enrichCatalog = defineCatalog({
  belt,
  events: {
    Capture: { doc: "", fields: { paymentId: "string" } },
    Settlement: { doc: "", fields: { paymentId: "string", constructor: "string" }, key: ["paymentId"] },
  },
  kinds: {
    Batch: {
      archetype: "source",
      title: "Batch",
      doc: "",
      whenBlocked: "wait",
      emits: [
        { type: "Capture", every: 1, count: 1, payloads: [{ values: { paymentId: { seq: "a-" } } }] },
        { type: "Settlement", every: 1, count: 1, payloads: [{ values: { paymentId: { seq: "a-" }, constructor: "bank" } }] },
      ],
    },
    Matcher: {
      archetype: "machine",
      title: "Matcher",
      doc: "",
      outputs: { out: "front", exceptions: "right" },
      workers: 1,
      recipes: [
        {
          consume: "Capture",
          join: { type: "Settlement", on: "paymentId", within: 40, expired: { route: "exceptions" } },
          ticks: 1,
          emit: [{ port: "out", produce: "Settlement", copy: ["paymentId", "constructor"] }],
        },
      ],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: { route: "exceptions" } },
    },
    Ledger: { archetype: "sink", title: "Ledger", doc: "", accepts: ["Settlement"], ticksPerEvent: 1, role: { kind: "external", dedupe: "idempotencyKey" } },
    Exceptions: { archetype: "sink", title: "Exceptions", doc: "", ticksPerEvent: 1, role: { kind: "deadLetter" } },
  },
});

describe("a join that produces its partner's type", () => {
  const sim = play(
    load(
      definePack({
        id: "join-enrich",
        title: "",
        doc: "",
        catalog: enrichCatalog,
        scenarios: [
          {
            id: "enrich",
            title: "",
            brief: "",
            seed: 1,
            maxTicks: 100,
            map: oneFeed,
            legend: { S: { kind: "Batch", facing: "east" }, M: { kind: "Matcher", facing: "east" }, L: { kind: "Ledger", facing: "east" }, X: { kind: "Exceptions", facing: "south" } },
            unlocked: ["belt"],
            goals: [{ deliver: 1, type: "Settlement", at: "Ledger" }],
            solution: nothing(oneFeed),
          },
        ],
      }),
    ),
  );

  it("copies a field only the partner owns", () => {
    expect(reconciled(sim).map((e) => e.payload)).toEqual([{ paymentId: "a-1", constructor: "bank" }]);
  });

  it("is not a redelivery of the partner whose key it repeats", () => {
    expect(sim.duplicates.size).toBe(0);
  });
});

// Both halves name paymentId as their partition key, so a partitioned broker sends a capture and its settlement line to the same matcher.
const coCatalog = (partitionKey: boolean) =>
  defineCatalog({
    belt,
    events: {
      Capture: { doc: "", fields: { paymentId: "string", amount: "number" }, ...(partitionKey ? { partitionKey: "paymentId" } : {}) },
      Settlement: { doc: "", fields: { paymentId: "string", settled: "number" }, ...(partitionKey ? { partitionKey: "paymentId" } : {}) },
      Reconciled: { doc: "", fields: { paymentId: "string", amount: "number", settled: "number" }, key: ["paymentId"] },
    },
    kinds: {
      Batch: {
        archetype: "source",
        title: "Batch",
        doc: "",
        whenBlocked: "wait",
        emits: [
          { type: "Capture", every: 1, count: 9, payloads: [{ values: { paymentId: { seq: "p-" }, amount: 100 } }] },
          { type: "Settlement", every: 1, count: 9, payloads: [{ values: { paymentId: { seq: "p-" }, settled: 98 } }] },
        ],
      },
      Queue: { archetype: "broker", title: "Queue", doc: "", delivery: "competing", capacity: 6, whenFull: "block" },
      Log: { archetype: "broker", title: "Log", doc: "", delivery: "partitioned", partitions: 4, capacity: 6, whenFull: "block" },
      Matcher: {
        archetype: "machine",
        title: "Matcher",
        doc: "",
        outputs: { out: "front" },
        workers: 1,
        recipes: [
          {
            consume: "Capture",
            join: { type: "Settlement", on: "paymentId", within: 60, expired: "drop" },
            ticks: 1,
            emit: [{ port: "out", produce: "Reconciled", copy: ["paymentId", "amount", "settled"] }],
          },
        ],
        unmatched: "refuse",
        failures: { maxAttempts: 1, exhausted: "drop" },
      },
      Ledger: { archetype: "sink", title: "Ledger", doc: "", accepts: ["Reconciled"], ticksPerEvent: 1, role: { kind: "external", dedupe: "idempotencyKey" } },
    },
  });

describe("co-partitioning", () => {
  // The broker's left side feeds the top matcher, its right side the bottom one, and both merge into the ledger.
  const map = [".>M>v", "SB..v", ".>M>v", "....L"];
  const run = (broker: "Queue" | "Log", partitionKey: boolean) =>
    play(
      load(
        definePack({
          id: "co-partition",
          title: "",
          doc: "",
          catalog: coCatalog(partitionKey),
          scenarios: [
            {
              id: "two-matchers",
              title: "",
              brief: "",
              seed: 5,
              maxTicks: 400,
              map,
              legend: { S: { kind: "Batch", facing: "east" }, B: { kind: broker, facing: "east" }, M: { kind: "Matcher", facing: "east" }, L: { kind: "Ledger", facing: "south" } },
              unlocked: ["belt"],
              goals: [{ deliver: 9, type: "Reconciled", at: "Ledger" }],
              solution: nothing(map),
            },
          ],
        }),
      ),
    );
  const acceptedBy = (sim: Sim, x: number, y: number) => tagged(sim.history, "accepted").filter((t) => t.entity === entityAt(sim, x, y));

  it("misses pairs behind a competing queue and pairs every half behind a partitioned broker keyed on the join field", () => {
    const competing = run("Queue", true);
    const partitioned = run("Log", true);
    for (const sim of [competing, partitioned]) {
      expect(acceptedBy(sim, 2, 0).length).toBeGreaterThan(0);
      expect(acceptedBy(sim, 2, 2).length).toBeGreaterThan(0);
    }
    expect(tagged(competing.history, "expired").length).toBeGreaterThan(0);
    expect(reconciled(competing).length).toBeLessThan(9);
    expect(tagged(partitioned.history, "expired")).toEqual([]);
    expect(reconciled(partitioned)).toHaveLength(9);
    expect(partitioned.status.kind === "finished" && partitioned.status.outcome).toEqual({ kind: "won" });
  });

  it("misses pairs behind a partitioned broker when the halves fall back to their own idempotency keys", () => {
    const sim = run("Log", false);
    expect(tagged(sim.history, "expired").length).toBeGreaterThan(0);
    expect(reconciled(sim).length).toBeLessThan(9);
  });
});
