import type { PackSource } from "@event-factory/engine"
import type { Facing, Point } from "./geometry"

/** A scenario's legend in pack source: map character to the building it stands for. */
export type Legend = PackSource["scenarios"][number]["legend"]
export type LegendEntry = Legend[string]

/**
 * One cell of a map or an overlay, with its legend already applied. In an
 * overlay `floor` means "keep the map's cell". `unknown` keeps a character the
 * legend lacks, so a round trip through the grid does not lose it.
 */
export type Cell =
  | { readonly kind: "floor" }
  | { readonly kind: "wall" }
  | { readonly kind: "belt"; readonly facing: Facing }
  | { readonly kind: "building"; readonly id: string; readonly facing: Facing; readonly locked: boolean }
  | { readonly kind: "unknown"; readonly char: string }

/** A map as cells, row-major. The text form (`map` plus `legend`) is what packs store. */
export interface Grid {
  readonly width: number
  readonly height: number
  readonly cells: readonly Cell[]
}

const floor: Cell = { kind: "floor" }
const belts: Readonly<Record<string, Facing>> = { ">": "east", "<": "west", "^": "north", v: "south" }
const beltChar: Record<Facing, string> = { east: ">", west: "<", north: "^", south: "v" }
const reserved = new Set([".", "#", ...Object.keys(belts)])

/** Reads a map. Rows shorter than the widest one are padded with floor. */
export function readGrid(map: readonly string[], legend: Legend): Grid {
  const width = Math.max(0, ...map.map((row) => row.length))
  const cells = map.flatMap((row) =>
    Array.from({ length: width }, (_, x): Cell => {
      const char = row.charAt(x) || "."
      if (char === ".") return floor
      if (char === "#") return { kind: "wall" }
      const facing = belts[char]
      if (facing) return { kind: "belt", facing }
      const entry = legend[char]
      return entry ? { kind: "building", id: entry.kind, facing: entry.facing, locked: entry.locked ?? true } : { kind: "unknown", char }
    }),
  )
  return { width, height: map.length, cells }
}

const sameEntry = (entry: LegendEntry, cell: Extract<Cell, { kind: "building" }>) =>
  entry.kind === cell.id && entry.facing === cell.facing && (entry.locked ?? true) === cell.locked

/**
 * Writes a grid back as rows and a legend. A building keeps the character
 * `previous` gave it when the entry still matches, then tries the first letter
 * of its kind, then any free letter or digit, then letters past ASCII, so no
 * two entries ever share a character.
 */
export function writeGrid(grid: Grid, previous: Legend): { readonly map: readonly string[]; readonly legend: Legend } {
  const taken = new Set(reserved)
  for (const cell of grid.cells) if (cell.kind === "unknown") taken.add(cell.char)
  const legend: Record<string, LegendEntry> = {}
  const assigned = new Map<string, string>()
  // The loader takes any single character outside `reserved`, so the pool never runs out: À, Á, Â and on.
  let code = 0xc0
  const spare = () => {
    while (taken.has(String.fromCharCode(code))) code++
    return String.fromCharCode(code)
  }
  const charFor = (cell: Extract<Cell, { kind: "building" }>): string => {
    const id = `${cell.id}|${cell.facing}|${cell.locked}`
    const known = assigned.get(id)
    if (known !== undefined) return known
    const kept = Object.entries(previous).find(([char, entry]) => !taken.has(char) && sameEntry(entry, cell))?.[0]
    const initial = cell.id.charAt(0)
    const candidates = [kept, initial.toUpperCase(), initial.toLowerCase(), ..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuwxyz0123456789"]
    const char = candidates.find((c): c is string => c !== undefined && c.length === 1 && !taken.has(c)) ?? spare()
    taken.add(char)
    assigned.set(id, char)
    legend[char] = cell.locked ? { kind: cell.id, facing: cell.facing } : { kind: cell.id, facing: cell.facing, locked: false }
    return char
  }
  const text = (cell: Cell): string => {
    switch (cell.kind) {
      case "floor":
        return "."
      case "wall":
        return "#"
      case "belt":
        return beltChar[cell.facing]
      case "unknown":
        return cell.char
      case "building":
        return charFor(cell)
    }
  }
  const map = Array.from({ length: grid.height }, (_, y) => grid.cells.slice(y * grid.width, (y + 1) * grid.width).map(text).join(""))
  return { map, legend }
}

export const cellAt = (grid: Grid, at: Point): Cell =>
  at.x >= 0 && at.y >= 0 && at.x < grid.width && at.y < grid.height ? (grid.cells[at.y * grid.width + at.x] ?? floor) : floor

export function setCell(grid: Grid, at: Point, cell: Cell): Grid {
  const cells = [...grid.cells]
  cells[at.y * grid.width + at.x] = cell
  return { ...grid, cells }
}

/** Keeps the top-left corner and pads with floor. */
export function resizeGrid(grid: Grid, width: number, height: number): Grid {
  const cells = Array.from({ length: width * height }, (_, i) => cellAt(grid, { x: i % width, y: Math.floor(i / width) }))
  return { width, height, cells }
}

/** An all-floor grid: an empty map, or an overlay that places nothing. */
export const emptyGrid = (width: number, height: number): Grid => ({ width, height, cells: Array.from({ length: width * height }, () => floor) })
