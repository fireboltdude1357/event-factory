import { Result } from "effect";
import { describe, expect, it } from "vitest";
import { createSession, createSim, type Pack, type Sim } from "../src/index.js";
import { defineCatalog, definePack, type Constraint } from "../src/pack/authoring.js";
import { belt, finish, load, nothing, tagged } from "./helpers.js";

const consumer = (title: string, ticks: number) =>
  ({
    archetype: "machine",
    title,
    doc: "",
    outputs: { out: "front" },
    workers: 1,
    recipes: [{ consume: "Msg", ticks, emit: [{ forward: "out" }] }],
    unmatched: "refuse",
    failures: { maxAttempts: 1, exhausted: "drop" },
  }) as const;

const catalog = defineCatalog({
  belt,
  events: { Msg: { doc: "", fields: { id: "string", conv: ["a", "b", "c", "d"], slow: "boolean" }, partitionKey: "conv" } },
  kinds: {
    Chat: {
      archetype: "source",
      title: "Chat",
      doc: "",
      whenBlocked: "wait",
      emits: [
        {
          type: "Msg",
          every: 1,
          count: 40,
          payloads: (["a", "b", "c", "d"] as const).map((conv) => ({ values: { id: { seq: "m-" }, conv, slow: false } })),
        },
      ],
    },
    Queue: { archetype: "broker", title: "Queue", doc: "", delivery: "competing", capacity: 6, whenFull: "block" },
    Log: { archetype: "broker", title: "Log", doc: "", delivery: "partitioned", partitions: 2, capacity: 6, whenFull: "block" },
    Log1: { archetype: "broker", title: "Log1", doc: "", delivery: "partitioned", partitions: 1, capacity: 6, whenFull: "block" },
    Fast: consumer("Fast", 1),
    Slow: consumer("Slow", 5),
    Inbox: { archetype: "sink", title: "Inbox", doc: "", ticksPerEvent: 1, role: { kind: "external", dedupe: "none" } },
  },
});

type Broker = "Queue" | "Log" | "Log1";

// The broker's left side feeds Fast (top), its right side feeds Slow (bottom), and both merge into Inbox.
const map = (rightLinked: boolean) => [".>F>v", "SB..v", `${rightLinked ? ".>" : ".."}L>v`, "....K"];

const level = (broker: Broker, constraints: readonly Constraint<typeof catalog>[], rightLinked = true) =>
  load(
    definePack({
      id: "partitions",
      title: "",
      doc: "",
      catalog,
      scenarios: [
        {
          id: "chat",
          title: "",
          brief: "",
          seed: 7,
          maxTicks: 600,
          map: map(rightLinked),
          legend: {
            S: { kind: "Chat", facing: "east" },
            B: { kind: broker, facing: "east" },
            F: { kind: "Fast", facing: "east" },
            L: { kind: "Slow", facing: "east" },
            K: { kind: "Inbox", facing: "south" },
          },
          unlocked: ["belt"],
          goals: [{ deliver: 40 }],
          constraints,
          solution: nothing(map(rightLinked)),
        },
      ],
    }),
  );

const onlyLevel = (pack: Pack) => {
  const scenario = pack.scenarios[0];
  if (scenario === undefined) throw new Error("no scenario");
  return scenario;
};

const run = (broker: Broker, constraints: readonly Constraint<typeof catalog>[] = []): Sim => {
  const pack = level(broker, constraints);
  return finish(createSim(pack, onlyLevel(pack)));
};

const entityAt = (sim: Sim, x: number, y: number) => sim.layout.byCell.get(y * sim.scenario.width + x);
const acceptedAt = (sim: Sim, x: number, y: number) => tagged(sim.history, "accepted").filter((t) => t.entity === entityAt(sim, x, y));
const outcome = (sim: Sim) => (sim.status.kind === "finished" ? sim.status.outcome : null);
const won = { kind: "won" };
const lostToFirstConstraint = { kind: "lost", reason: { kind: "constraint", index: 0 } };

describe("partitioned brokers", () => {
  it("keep each key in order where a competing broker with two consumers reorders a key", () => {
    const competing = run("Queue");
    const partitioned = run("Log");
    // Both consumers worked in both runs, so the difference is the broker's choice of consumer.
    for (const sim of [competing, partitioned]) {
      expect(acceptedAt(sim, 2, 0).length).toBeGreaterThan(0);
      expect(acceptedAt(sim, 2, 2).length).toBeGreaterThan(0);
    }
    expect(tagged(competing.history, "keyOutOfOrder").length).toBeGreaterThan(0);
    expect(tagged(partitioned.history, "keyOutOfOrder")).toEqual([]);
    expect(tagged(partitioned.history, "delivered")).toHaveLength(40);
  });

  it("inOrder per partitionKey passes where per source fails on the same layout", () => {
    expect(outcome(run("Log", [{ kind: "inOrder", per: "partitionKey" }]))).toEqual(won);
    expect(outcome(run("Log", [{ kind: "inOrder", per: "source" }]))).toEqual(lostToFirstConstraint);
    expect(outcome(run("Log", [{ kind: "inOrder" }]))).toEqual(lostToFirstConstraint);
    expect(outcome(run("Queue", [{ kind: "inOrder", per: "partitionKey" }]))).toEqual(lostToFirstConstraint);
  });

  it("leave consumers past the partition count idle", () => {
    const sim = run("Log1", [{ kind: "inOrder", per: "source" }]);
    expect(acceptedAt(sim, 2, 0)).toHaveLength(40);
    expect(acceptedAt(sim, 2, 2)).toEqual([]);
    expect(outcome(sim)).toEqual(won);
  });

  it("move partitions when a consumer is linked mid-run", () => {
    const pack = level("Log", [], false);
    const sim = createSim(pack, onlyLevel(pack));
    for (let i = 0; i < 20; i++) sim.step();
    expect(acceptedAt(sim, 2, 0).length).toBeGreaterThan(0);
    expect(acceptedAt(sim, 2, 2)).toEqual([]);

    const relinkedAt = sim.tick;
    expect(Result.isSuccess(sim.apply({ kind: "place", at: { x: 1, y: 2 }, facing: "east", build: { kind: "belt" } }))).toBe(true);
    finish(sim);

    expect(acceptedAt(sim, 2, 2).length).toBeGreaterThan(0);
    // Once the broker sends from both sides again, each key goes to exactly one consumer.
    const consumersOf = new Map<string, Set<number>>();
    for (const t of tagged(sim.history, "accepted")) {
      if (t.tick <= relinkedAt + 4 || (t.entity !== entityAt(sim, 2, 0) && t.entity !== entityAt(sim, 2, 2))) continue;
      const conv = String(sim.log.get(t.event).payload["conv"]);
      consumersOf.set(conv, (consumersOf.get(conv) ?? new Set()).add(t.entity));
    }
    expect(new Set([...consumersOf.values()].map((s) => s.size))).toEqual(new Set([1]));
    expect(new Set([...consumersOf.values()].flatMap((s) => [...s])).size).toBe(2);
  });
});

describe("order violations the player sees", () => {
  const seenIn = (broker: Broker, constraints: readonly Constraint<typeof catalog>[]) => {
    const pack = level(broker, constraints);
    const session = createSession(pack, onlyLevel(pack).id);
    const recorded = new Set<string>();
    const shown = new Set<string>();
    const flashed = new Set<string>();
    session.onAny((t) => {
      recorded.add(t.tag);
      if (session.shows(t)) shown.add(t.tag);
    });
    while (session.getSnapshot().status.kind === "running") {
      session.step();
      for (const f of session.frame().flashes) flashed.add(f.tag);
    }
    session.dispose();
    return { recorded, shown, flashed };
  };

  it("are only the tags a constraint watches, on the map and in the logs", () => {
    const partitioned = seenIn("Log", [{ kind: "inOrder", per: "partitionKey" }]);
    expect(partitioned.recorded).toContain("outOfOrder");
    expect(partitioned.shown).not.toContain("outOfOrder");
    expect(partitioned.flashed).not.toContain("outOfOrder");

    const competing = seenIn("Queue", [{ kind: "inOrder", per: "partitionKey" }]);
    for (const seen of [competing.shown, competing.flashed]) {
      expect(seen).toContain("keyOutOfOrder");
      expect(seen).not.toContain("outOfOrder");
    }
  });
});

describe("the per-key watermark", () => {
  // Five root events, one per stream, so seqs follow stream order: c1, a2 (slow), a3, c4, b5.
  // The router sends the slow one through a 30-tick delay, so the sink sees c1, a3, c4, b5, a2.
  const pack = load(
    definePack({
      id: "watermark",
      title: "",
      doc: "",
      catalog: defineCatalog({
        belt,
        events: catalog.events,
        kinds: {
          Chat: {
            archetype: "source",
            title: "Chat",
            doc: "",
            whenBlocked: "wait",
            emits: (
              [
                ["c", false],
                ["a", true],
                ["a", false],
                ["c", false],
                ["b", false],
              ] as const
            ).map(([conv, slow]) => ({ type: "Msg" as const, every: 1, count: 1, payloads: [{ values: { id: { seq: `${conv}-` }, conv, slow } }] })),
          },
          Split: {
            archetype: "machine",
            title: "Split",
            doc: "",
            outputs: { fast: "front", slow: "left" },
            workers: 1,
            recipes: [
              { consume: "Msg", where: { field: "slow", is: true }, ticks: 0, emit: [{ forward: "slow" }] },
              { consume: "Msg", ticks: 0, emit: [{ forward: "fast" }] },
            ],
            unmatched: "refuse",
            failures: { maxAttempts: 1, exhausted: "drop" },
          },
          Delay: consumer("Delay", 30),
          Inbox: catalog.kinds.Inbox,
        },
      }),
      scenarios: [
        {
          id: "a3-b5-a2",
          title: "",
          brief: "",
          seed: 1,
          maxTicks: 300,
          map: [".>D>v", "SR>>v", "....K"],
          legend: {
            S: { kind: "Chat", facing: "east" },
            R: { kind: "Split", facing: "east" },
            D: { kind: "Delay", facing: "east" },
            K: { kind: "Inbox", facing: "south" },
          },
          unlocked: ["belt"],
          goals: [{ deliver: 5 }],
          solution: nothing([".....", ".....", "....."]),
        },
      ],
    }),
  );

  it("catches A2 after A3 even with B5 between them", () => {
    const sim = finish(createSim(pack, onlyLevel(pack)));
    const arrivals = tagged(sim.history, "delivered").map((t) => {
      const origin = sim.log.get(t.event).origin;
      return `${String(sim.log.get(t.event).payload["conv"])}${origin.kind === "root" ? origin.seq : "?"}`;
    });
    expect(arrivals).toEqual(["c1", "a3", "c4", "b5", "a2"]);
    expect(tagged(sim.history, "keyOutOfOrder").map((t) => [t.seq, t.expectedAfter])).toEqual([[2, 3]]);
    expect(tagged(sim.history, "outOfOrder").map((t) => [t.seq, t.expectedAfter])).toEqual([[2, 5]]);
    // Metrics count each tag on its own.
    expect([...sim.metrics.keyOutOfOrder.values()]).toEqual([1]);
    expect([...sim.metrics.outOfOrder.values()]).toEqual([1]);
  });
});

describe("per-key order of a produced event", () => {
  const acker = (title: string, ticks: number) =>
    ({
      archetype: "machine",
      title,
      doc: "",
      outputs: { out: "front" },
      workers: 1,
      recipes: [{ consume: "Msg", ticks, emit: [{ port: "out", produce: "Ack", copy: ["id"] }] }],
      unmatched: "refuse",
      failures: { maxAttempts: 1, exhausted: "drop" },
    }) as const;

  // The source keys `Raw` on its unique id. A machine turns it into `Msg`, keyed on `conv`, before the broker.
  const restamped = defineCatalog({
    belt,
    events: {
      Raw: { doc: "", fields: { id: "string", conv: ["a", "b", "c", "d"] }, partitionKey: "id" },
      Msg: { doc: "", fields: { id: "string", conv: ["a", "b", "c", "d"] }, partitionKey: "conv" },
      Ack: { doc: "", fields: { id: "string" } },
    },
    kinds: {
      Chat: {
        archetype: "source",
        title: "Chat",
        doc: "",
        whenBlocked: "wait",
        emits: [{ type: "Raw", every: 1, count: 40, payloads: (["a", "b", "c", "d"] as const).map((conv) => ({ values: { id: { seq: "m-" }, conv } })) }],
      },
      Stamp: {
        archetype: "machine",
        title: "Stamp",
        doc: "",
        outputs: { out: "front" },
        workers: 1,
        recipes: [{ consume: "Raw", ticks: 0, emit: [{ port: "out", produce: "Msg", copy: ["id", "conv"] }] }],
        unmatched: "refuse",
        failures: { maxAttempts: 1, exhausted: "drop" },
      },
      Queue: { archetype: "broker", title: "Queue", doc: "", delivery: "competing", capacity: 6, whenFull: "block" },
      Log: { archetype: "broker", title: "Log", doc: "", delivery: "partitioned", partitions: 2, capacity: 6, whenFull: "block" },
      Fast: consumer("Fast", 1),
      Slow: consumer("Slow", 5),
      AckFast: acker("AckFast", 1),
      AckSlow: acker("AckSlow", 5),
      Inbox: { archetype: "sink", title: "Inbox", doc: "", ticksPerEvent: 1, role: { kind: "external", dedupe: "none" } },
    },
  });
  const restampedMap = ["..>F>v", "SMB..v", "..>L>v", ".....K"];

  const runRestamped = (broker: "Queue" | "Log", consumers: "forward" | "ack" = "forward"): Sim => {
    const pack = load(
      definePack({
        id: "restamped",
        title: "",
        doc: "",
        catalog: restamped,
        scenarios: [
          {
            id: "chat",
            title: "",
            brief: "",
            seed: 7,
            maxTicks: 600,
            map: restampedMap,
            legend: {
              S: { kind: "Chat", facing: "east" },
              M: { kind: "Stamp", facing: "east" },
              B: { kind: broker, facing: "east" },
              F: { kind: consumers === "forward" ? "Fast" : "AckFast", facing: "east" },
              L: { kind: consumers === "forward" ? "Slow" : "AckSlow", facing: "east" },
              K: { kind: "Inbox", facing: "south" },
            },
            unlocked: ["belt"],
            goals: [{ deliver: 40 }],
            constraints: [{ kind: "inOrder", per: "partitionKey" }],
            solution: nothing(restampedMap),
          },
        ],
      }),
    );
    return finish(createSim(pack, onlyLevel(pack)));
  };

  it("checks an unkeyed event made after the broker by the key its cause was routed on", () => {
    const competing = runRestamped("Queue", "ack");
    expect(tagged(competing.history, "keyOutOfOrder").length).toBeGreaterThan(0);
    expect(outcome(competing)).toEqual(lostToFirstConstraint);

    const partitioned = runRestamped("Log", "ack");
    expect(tagged(partitioned.history, "keyOutOfOrder")).toEqual([]);
    expect(outcome(partitioned)).toEqual(won);
  });

  it("groups by the key the broker routed on, not the root's", () => {
    const competing = runRestamped("Queue");
    expect(tagged(competing.history, "keyOutOfOrder").length).toBeGreaterThan(0);
    expect(outcome(competing)).toEqual(lostToFirstConstraint);

    const partitioned = runRestamped("Log");
    expect(tagged(partitioned.history, "keyOutOfOrder")).toEqual([]);
    expect(outcome(partitioned)).toEqual(won);
  });
});
