import { describe, expect, it } from "vitest";
import { createSim, type Sim } from "../src/index.js";
import type { MachineState } from "../src/sim/archetypes/machine.js";
import { finish, load, tagged } from "./helpers.js";

// Three workers take one event each, A, B and C, and their attempts finish
// at different ticks. A short outage fails them, and a breaker that opens on
// one failure and cools down for one tick holds their retries in different
// slots while one of them probes. A v1 Bad event lacks `url`, so its attempt
// fails on schema.
const level = (schema: boolean) =>
  load({
    id: "probe-order",
    title: "",
    doc: "",
    catalog: {
      belt: { title: "belt", doc: "", ticksPerTile: 1 },
      events: {
        A: { doc: "", fields: { id: "string" } },
        B: { doc: "", fields: { id: "string" } },
        C: { doc: "", fields: { id: "string" } },
        Bad: { doc: "", key: ["id"], version: 2, fields: { id: "string", url: "string" }, versions: { 1: { id: "string" } } },
        Out: { doc: "", fields: { url: "string" } },
      },
      kinds: {
        Source: {
          archetype: "source",
          title: "",
          doc: "",
          whenBlocked: "wait",
          emits: [...["A", "B", "C"], ...(schema ? ["Bad"] : [])].map((type) => ({
            type,
            every: 1,
            count: 1,
            payloads: [{ ...(type === "Bad" ? { version: 1 } : {}), values: { id: type } }],
          })),
        },
        Machine: {
          archetype: "machine",
          title: "",
          doc: "",
          outputs: { out: "front" },
          workers: 3,
          recipes: [
            { consume: "A", ticks: schema ? 5 : 8, emit: [] },
            { consume: "B", ticks: 4, emit: [] },
            { consume: "C", ticks: 6, emit: [] },
            { consume: "Bad", ticks: 20, emit: [{ port: "out", produce: "Out", copy: ["url"] }] },
          ],
          unmatched: "refuse",
          failures: { maxAttempts: 4, backoff: { fixed: schema ? 10 : 1 }, exhausted: "drop", breaker: { opensAfter: 1, cooldown: 1 } },
        },
        Sink: { archetype: "sink", title: "", doc: "", accepts: ["Out"], ticksPerEvent: 1, role: { kind: "external", dedupe: "none" } },
      },
    },
    scenarios: [
      {
        id: "level",
        title: "",
        brief: "",
        seed: 1,
        maxTicks: 100,
        map: ["SMK"],
        legend: { S: { kind: "Source", facing: "east" }, M: { kind: "Machine", facing: "east" }, K: { kind: "Sink", facing: "east" } },
        unlocked: ["belt"],
        faults: (schema ? ["A", "C"] : ["A", "B", "C"]).map((event) => ({ kinds: ["Machine"], event, timing: "beforeEffect", during: { from: 6, until: 10 } })),
        goals: [{ deliver: 1, type: "Out", at: "Sink" }],
        solution: { map: ["..."], legend: {} },
      },
    ],
  });

const machineOf = (sim: Sim): MachineState => {
  const entity = [...sim.entities.values()].find((e) => e.archetype === "machine");
  if (entity?.archetype !== "machine") throw new Error("no machine");
  return entity.state;
};

/** Slots whose retry wait is over but that still sit in backoff. */
const held = (state: MachineState, tick: number) => state.slots.flatMap((s, i) => (s.phase === "backoff" && s.resumeAt <= tick ? [i] : []));

describe("probe order across slots", () => {
  for (const schema of [false, true]) {
    it(`probes with the lowest held retry after a probe ${schema ? "fails on schema" : "closes the breaker"}`, () => {
      let probe: number | null = null;
      let checked = 0;
      finish(createSim(level(schema), level(schema).scenarios[0] ?? (undefined as never)), (sim) => {
        const state = machineOf(sim);
        const b = state.breaker;
        // A closed breaker holds no retry, and a new probe never skips a held retry in a lower slot.
        if (b.state === "closed") expect(held(state, sim.tick)).toEqual([]);
        if (b.state === "halfOpen" && b.probe !== null && b.probe !== probe) {
          expect(held(state, sim.tick).filter((i) => i < (b.probe ?? 0))).toEqual([]);
          checked++;
        }
        probe = b.state === "halfOpen" ? b.probe : null;
      });
      expect(checked).toBeGreaterThan(0);
    });
  }
});

// Two workers take a Long event and a Trip event, one per slot in either
// order. Trip fails, opens the breaker for 2 ticks, and probes with its
// retry. Long started before the breaker opened, and an outage fails it in
// the tick the probe succeeds.
const straggler = (first: "Long" | "Trip") =>
  load({
    id: "straggler",
    title: "",
    doc: "",
    catalog: {
      belt: { title: "belt", doc: "", ticksPerTile: 1 },
      events: { Long: { doc: "", fields: { id: "string" } }, Trip: { doc: "", fields: { id: "string" } } },
      kinds: {
        Source: {
          archetype: "source",
          title: "",
          doc: "",
          whenBlocked: "wait",
          emits: (first === "Long" ? ["Long", "Trip"] : ["Trip", "Long"]).map((type) => ({ type, every: 1, count: 1, payloads: [{ values: { id: type } }] })),
        },
        Machine: {
          archetype: "machine",
          title: "",
          doc: "",
          outputs: { out: "front" },
          workers: 2,
          recipes: [
            { consume: "Long", ticks: first === "Long" ? 7 : 5, emit: [] },
            { consume: "Trip", ticks: 2, emit: [] },
          ],
          unmatched: "refuse",
          failures: { maxAttempts: 3, backoff: { fixed: 1 }, exhausted: "drop", breaker: { opensAfter: 1, cooldown: 2 } },
        },
        Sink: { archetype: "sink", title: "", doc: "", accepts: ["Long"], ticksPerEvent: 1, role: { kind: "external", dedupe: "none" } },
      },
    },
    scenarios: [
      {
        id: "level",
        title: "",
        brief: "",
        seed: 1,
        maxTicks: 30,
        map: ["SMK"],
        legend: { S: { kind: "Source", facing: "east" }, M: { kind: "Machine", facing: "east" }, K: { kind: "Sink", facing: "east" } },
        unlocked: ["belt"],
        faults: [
          { kinds: ["Machine"], event: "Trip", timing: "beforeEffect", during: { from: 0, until: 5 } },
          { kinds: ["Machine"], event: "Long", timing: "beforeEffect", during: { from: 7, until: 9 } },
        ],
        goals: [{ deliver: 1, type: "Long", at: "Sink" }],
        solution: { map: ["..."], legend: {} },
      },
    ],
  });

describe("a straggler that fails as the probe succeeds", () => {
  for (const first of ["Long", "Trip"] as const) {
    it(`leaves the breaker closed from a ${first === "Long" ? "lower" : "higher"} slot than the probe`, () => {
      const pack = straggler(first);
      const sim = finish(createSim(pack, pack.scenarios[0] ?? (undefined as never)));
      const closed = tagged(sim.history, "breakerClosed");
      expect(closed).toHaveLength(1);
      expect(tagged(sim.history, "failed").filter((t) => sim.log.get(t.event).type === "Long").map((t) => t.tick)).toEqual(closed.map((t) => t.tick));
      expect(tagged(sim.history, "breakerOpened")).toHaveLength(1);
      expect(machineOf(sim).breaker.state).toBe("closed");
    });
  }
});
