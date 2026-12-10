import { facings, type Facing } from "./geometry"
import type { Legend, LegendEntry } from "./grid"

/**
 * A legend as text, one entry per line: the map character, the kind and its
 * facing, then `movable` for a map building the player may move
 * (`locked: false`). For example `P PaymentService east`.
 */
export function legendText(legend: Legend): string {
  return Object.entries(legend)
    .map(([char, e]) => `${char} ${e.kind} ${e.facing}${e.locked === false ? " movable" : ""}`)
    .join("\n")
}

/** Reads legend text. Lines that do not parse are reported and left out of the legend. */
export function parseLegend(text: string): { readonly legend: Legend; readonly errors: readonly string[] } {
  const legend: Record<string, LegendEntry> = {}
  const errors: string[] = []
  text.split("\n").forEach((line, i) => {
    const words = line.trim().split(/\s+/).filter(Boolean)
    if (words.length === 0) return
    const [char = "", kind = "", facing = "", extra] = words
    const known = facings.find((f): f is Facing => f === facing)
    if (words.length < 3 || words.length > 4 || (extra !== undefined && extra !== "movable")) errors.push(`Line ${i + 1}: write "<char> <kind> <facing>", then "movable" if the player may move it.`)
    else if (!known) errors.push(`Line ${i + 1}: facing must be north, east, south or west, not "${facing}".`)
    else if (char in legend) errors.push(`Line ${i + 1}: "${char}" is already in the legend.`)
    else legend[char] = extra === "movable" ? { kind, facing: known, locked: false } : { kind, facing: known }
  })
  return { legend, errors }
}
