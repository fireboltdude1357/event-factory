import { Result } from "effect";
import { describe, expect, it } from "vitest";
import { checkScenario, type ScenarioVerdict } from "../src/index.js";
import { belt, load } from "./helpers.js";

// One source three cells from a sink slot: the solution places the sink, the
// counterexample under test places it facing away so nothing can arrive.
const pack = (counterexample: { readonly why: string; readonly map: readonly string[]; readonly legend: object }) =>
  load({
    id: "p",
    title: "",
    doc: "",
    catalog: {
      belt,
      events: { E: { doc: "", fields: { id: "string" } } },
      kinds: {
        S: { archetype: "source", title: "S", doc: "", whenBlocked: "wait", emits: [{ type: "E", every: 1, count: 2, payloads: [{ values: { id: "e" } }] }] },
        K: { archetype: "sink", title: "K", doc: "", ticksPerEvent: 1, role: { kind: "external", dedupe: "none" } },
      },
    },
    scenarios: [
      {
        id: "level",
        title: "",
        brief: "",
        seed: 1,
        maxTicks: 60,
        map: ["S...."],
        legend: { S: { kind: "S", facing: "east" } },
        unlocked: ["belt", "K"],
        budget: { K: 1 },
        goals: [{ deliver: 2 }],
        solution: { map: [".>>K."], legend: { K: { kind: "K", facing: "east" } } },
        counterexamples: [counterexample],
      },
    ],
  });

const verdict = (counterexample: Parameters<typeof pack>[0]): ScenarioVerdict => {
  const p = pack(counterexample);
  const scenario = p.scenarios[0];
  if (scenario === undefined) throw new Error("no scenario");
  const result = checkScenario(p, scenario);
  if (Result.isFailure(result)) throw new Error(result.failure.message);
  return result.success;
};

describe("checkScenario", () => {
  it("passes a level whose solution wins and whose counterexamples lose, with the bare map first", () => {
    const v = verdict({ why: "no belt", map: ["...K."], legend: { K: { kind: "K", facing: "east" } } });
    expect(v.kind).toBe("ok");
    expect(v.kind === "ok" && v.solution.status.outcome.kind).toBe("won");
    expect(v.kind === "ok" && v.counterexamples.map((r) => r.status.outcome.kind)).toEqual(["lost", "lost"]);
  });

  it("names the counterexample that wins", () => {
    const v = verdict({ why: "a second belt is harmless", map: [".>>>K"], legend: { K: { kind: "K", facing: "east" } } });
    expect(v).toMatchObject({ kind: "counterexampleWon", why: "a second belt is harmless" });
  });
});
