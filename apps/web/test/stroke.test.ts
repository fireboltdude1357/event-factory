import { describe, expect, it } from "vitest"
import type { Draft } from "../src/core/draft"
import { readGrid } from "../src/core/grid"
import { stroke } from "../src/core/paint-board"

// A 3x1 map with a wall in the middle, and a solution whose belt sits on that wall: the state a later map edit leaves behind.
const draft: Draft = {
  id: "l",
  title: "",
  brief: "",
  seed: 1,
  maxTicks: 10,
  map: [".#."],
  legend: {},
  unlocked: ["belt"],
  goals: [{ deliver: 1 }],
  solution: { map: [">>."], legend: {} },
}
const belt = () => ({ kind: "belt", facing: "east" }) as const
const floor = () => ({ kind: "floor" }) as const

describe("stroke", () => {
  it("lets an overlay erase a piece the map covered", () => {
    const s = stroke(draft, "solution", { x: 1, y: 0 }, floor)
    expect(s.kind).toBe("erased")
    expect(s.kind === "erased" && s.draft.solution.map).toEqual([">.."])
  })

  it("refuses to place on an overlay where the map is not floor", () => {
    expect(stroke(draft, "solution", { x: 1, y: 0 }, () => ({ kind: "belt", facing: "south" })).kind).toBe("refused")
  })

  it("reports a cell that already holds the piece, so a belt run can turn its corner", () => {
    expect(stroke(draft, "solution", { x: 0, y: 0 }, belt).kind).toBe("already")
    const placed = stroke(draft, "solution", { x: 2, y: 0 }, belt)
    expect(placed.kind === "placed" && readGrid(placed.draft.solution.map, {}).cells[2]).toEqual(belt())
  })
})
