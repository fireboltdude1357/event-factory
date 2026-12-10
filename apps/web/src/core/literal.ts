import type { Draft } from "./draft"

/** The order a pack file lists a level's keys in. Keys not named here keep their own order after these. */
const scenarioKeys = ["id", "title", "brief", "debrief", "seed", "maxTicks", "map", "legend", "unlocked", "budget", "faults", "goals", "constraints", "hints", "solution", "counterexamples"]
const width = 110
const identifier = /^[A-Za-z_$][\w$]*$/

/**
 * A draft as a TypeScript object literal, indented to sit inside a pack's
 * `scenarios: [...]`, with a trailing comma. Maps print one row per line, as
 * pack files write them.
 */
export function scenarioLiteral(draft: Draft): string {
  const ordered = Object.fromEntries(
    Object.entries(draft).sort(([a], [b]) => rank(a) - rank(b)),
  )
  return `    ${literal(ordered, "    ", null)},`
}

const rank = (key: string) => {
  const i = scenarioKeys.indexOf(key)
  return i === -1 ? scenarioKeys.length : i
}

const keyText = (key: string) => (identifier.test(key) ? key : JSON.stringify(key))

/**
 * Each child is formatted once, at the indent it would have on its own line.
 * The value prints inline when every child came out on one line and the whole
 * fits in `width`, and one child per line otherwise.
 */
function literal(value: unknown, indent: string, key: string | null): string {
  const inner = `${indent}  `
  if (Array.isArray(value)) {
    const items: unknown[] = value
    const parts = items.map((v) => literal(v, inner, null))
    const inline = `[${parts.join(", ")}]`
    if (key !== "map" && !inline.includes("\n") && indent.length + inline.length <= width) return inline
    return `[\n${parts.map((p) => `${inner}${p},`).join("\n")}\n${indent}]`
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    if (entries.length === 0) return "{}"
    const parts = entries.map(([k, v]) => `${keyText(k)}: ${literal(v, inner, k)}`)
    const inline = `{ ${parts.join(", ")} }`
    if (!inline.includes("\n") && indent.length + inline.length <= width) return inline
    return `{\n${parts.map((p) => `${inner}${p},`).join("\n")}\n${indent}}`
  }
  return JSON.stringify(value) ?? "undefined"
}
