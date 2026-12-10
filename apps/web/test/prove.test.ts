import type { PackSource } from "@event-factory/engine"
import { describe, expect, it } from "vitest"
import { prove, validate, type Draft } from "../src/core/draft"

// One source three cells from a sink slot. A sink facing east past the belts wins; the same sink with no belts loses.
const source: PackSource = {
  id: "p",
  title: "",
  doc: "",
  catalog: {
    belt: { title: "belt", doc: "", ticksPerTile: 2 },
    events: { E: { doc: "", fields: { id: "string" } } },
    kinds: {
      S: { archetype: "source", title: "S", doc: "", whenBlocked: "wait", emits: [{ type: "E", every: 1, count: 2, payloads: [{ values: { id: "e" } }] }] },
      K: { archetype: "sink", title: "K", doc: "", ticksPerEvent: 1, role: { kind: "external", dedupe: "none" } },
    },
  },
  scenarios: [],
}
const sink = { K: { kind: "K", facing: "east" } } as const
const draft: Draft = {
  id: "level",
  title: "",
  brief: "",
  seed: 1,
  maxTicks: 60,
  map: ["S...."],
  legend: { S: { kind: "S", facing: "east" } },
  unlocked: ["belt", "K"],
  goals: [{ deliver: 2 }],
  solution: { map: [".>>K."], legend: sink },
  counterexamples: [
    { why: "", map: ["...K."], legend: sink },
    { why: "", map: [".>>K."], legend: sink },
  ],
}

describe("prove", () => {
  it("marks the counterexample that won by position, and shows every run's result", () => {
    const validation = validate(source, draft)
    if (validation.kind !== "valid") throw new Error(JSON.stringify(validation.issues))
    const proof = prove(validation.pack, validation.scenario)
    if (!("runs" in proof)) throw new Error(proof.message)
    expect(proof.passed).toBe(false)
    expect(proof.runs.map((r) => [r.label, r.won])).toEqual([
      ["Solution", true],
      ["Bare map", false],
      ["Counterexample 1", false],
      ["Counterexample 2", true],
    ])
    expect(proof.runs[3]?.detail).toMatch(/^Won at tick \d+, but it should lose\./)
  })
})

describe("validate", () => {
  it("refuses a draft longer than the editor's tick limit, wherever it came from", () => {
    const validation = validate(source, { ...draft, maxTicks: 10_000_000 })
    expect(validation.kind).toBe("invalid")
    expect(validation.kind === "invalid" ? validation.issues.map((i) => i.path) : []).toEqual(["maxTicks"])
  })

  it("lists the tick limit beside the draft's other issues", () => {
    const validation = validate(source, { ...draft, unlocked: ["belt", "Nope"], maxTicks: 10_000_000 })
    const paths = validation.kind === "invalid" ? validation.issues.map((i) => i.path) : []
    expect(paths[0]).toBe("maxTicks")
    expect(paths.slice(1).some((p) => p.startsWith("unlocked"))).toBe(true)
  })
})
