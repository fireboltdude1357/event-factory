import { describe, expect, it } from "vitest"
import { readGrid, writeGrid, type Cell } from "../src/core/grid"

describe("writeGrid", () => {
  it("gives every distinct building its own legend character, past the 61 letters and digits", () => {
    const facings = ["east", "west", "north", "south"] as const
    const cells: Cell[] = Array.from({ length: 30 }, (_, k) => facings.map((facing): Cell => ({ kind: "building", id: `kind${k}`, facing, locked: true }))).flat()
    const grid = { width: cells.length, height: 1, cells }
    const written = writeGrid(grid, {})
    expect(Object.keys(written.legend)).toHaveLength(cells.length)
    expect(readGrid(written.map, written.legend)).toEqual(grid)
  })
})
