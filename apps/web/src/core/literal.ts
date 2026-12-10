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

function literal(value: unknown, indent: string, key: string | null): string {
  if (Array.isArray(value)) {
    const items: unknown[] = value
    const inline = `[${items.map((v) => literal(v, indent, null)).join(", ")}]`
    if (key !== "map" && !inline.includes("\n") && indent.length + inline.length <= width) return inline
    const inner = `${indent}  `
    return `[\n${items.map((v) => `${inner}${literal(v, inner, null)},`).join("\n")}\n${indent}]`
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    if (entries.length === 0) return "{}"
    const inline = `{ ${entries.map(([k, v]) => `${keyText(k)}: ${literal(v, indent, k)}`).join(", ")} }`
    if (!inline.includes("\n") && indent.length + inline.length <= width) return inline
    const inner = `${indent}  `
    return `{\n${entries.map(([k, v]) => `${inner}${keyText(k)}: ${literal(v, inner, k)},`).join("\n")}\n${indent}}`
  }
  return JSON.stringify(value) ?? "undefined"
}
