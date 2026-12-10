import { describe, expect, it } from "vitest"
import type { Draft } from "../src/core/draft"
import { scenarioLiteral } from "../src/core/literal"

type Where = NonNullable<NonNullable<Draft["faults"]>[number]["where"]>

describe("scenarioLiteral", () => {
  it("formats a fault predicate nested 40 deep without doubling work per level", () => {
    let where: Where = { field: "id", is: "a" }
    for (let i = 0; i < 40; i++) where = { not: where }
    const draft: Draft = {
      id: "deep",
      title: "Deep",
      brief: "",
      seed: 1,
      maxTicks: 10,
      map: ["."],
      legend: {},
      unlocked: ["belt"],
      faults: [{ kinds: ["K"], where, timing: "beforeEffect" }],
      goals: [{ deliver: 1 }],
      solution: { map: ["."], legend: {} },
    }
    const started = performance.now()
    const text = scenarioLiteral(draft)
    expect(performance.now() - started).toBeLessThan(500)
    expect(text.match(/not:/g)).toHaveLength(40)
  })
})
