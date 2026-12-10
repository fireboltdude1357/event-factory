import { describe, expect, it } from "vitest"
import { barText, spikeText } from "../src/core/text"

describe("spikeText", () => {
  it("shows a factor with two decimals at most", () => {
    expect(spikeText(3.4000000000000004)).toBe("spike ×3.4")
    expect(spikeText(2.5)).toBe("spike ×2.5")
    expect(spikeText(2)).toBe("spike ×2")
  })
})

describe("barText", () => {
  it("says how far short a run fell, that it broke a rule on the bar tick, or that it lasted but missed a goal", () => {
    expect(barText(600, 738, 600)).toBe("Past the level's bar of 600 ticks, so the level counts as complete.")
    expect(barText(null, 450, 600)).toBe("150 ticks short of the level's bar of 600.")
    expect(barText(null, 600, 600)).toBe("A rule broke at tick 600, the level's bar, so the level is not complete.")
    expect(barText(null, 1248, 600)).toBe("Past the level's bar of 600 ticks, but not every goal was met at tick 600, so the level is not complete.")
  })
})
