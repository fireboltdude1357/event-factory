import { checkScenario, loadPack, PackDeclSchema, type Pack, type PackIssue, type PackSource, type Scenario } from "@event-factory/engine"
import { Effect, Result, Schema } from "effect"
import { emptyGrid, readGrid, resizeGrid, writeGrid, type Cell, type Grid, type Legend } from "./grid"
import { lossText } from "./text"

/** A level being written: one raw scenario in the pack's own source format, exactly what gets pasted into `scenarios: [...]`. */
export type Draft = PackSource["scenarios"][number]
/** The map, the solution, or the counterexample at an index. Each is rows plus a legend. */
export type LayerId = "map" | "solution" | number
export interface Layer {
  readonly map: readonly string[]
  readonly legend: Legend
}

const DraftSchema = PackDeclSchema.fields.scenarios.value

/** Decodes a value as a draft's structure. References (kinds, events, map cells) are the loader's to check. */
export function decodeDraft(value: unknown): Result.Result<Draft, string> {
  return Result.mapError(Schema.decodeUnknownResult(DraftSchema)(value), (error) => error.message)
}

// ---------- starting and keeping a draft ----------

const uniqueId = (source: PackSource, base: string) => {
  const ids = new Set(source.scenarios.map((s) => s.id))
  if (!ids.has(base)) return base
  let n = 2
  while (ids.has(`${base}-${n}`)) n++
  return `${base}-${n}`
}

/** A copy of the level `from` under a new id, or an empty level when `from` is null or names no level. */
export function startDraft(source: PackSource, from: string | null): Draft {
  const level = source.scenarios.find((s) => s.id === from)
  if (level) return { ...level, id: uniqueId(source, `${level.id}-copy`), title: `${level.title} (copy)` }
  const map = Array.from({ length: 5 }, () => ".".repeat(12))
  return {
    id: uniqueId(source, "new-level"),
    title: "New level",
    brief: "",
    seed: 1,
    maxTicks: 600,
    map,
    legend: {},
    unlocked: ["belt"],
    goals: [{ deliver: 1 }],
    solution: { map, legend: {} },
  }
}

const storageKey = (source: PackSource, from: string | null) => `event-factory:draft:${source.id}:${from ?? ""}`

/** The draft kept for this pack and starting level, or a fresh one. Unreadable or malformed storage starts fresh. */
export function loadDraft(source: PackSource, from: string | null): Draft {
  try {
    const kept = localStorage.getItem(storageKey(source, from))
    if (kept !== null) {
      const decoded = decodeDraft(JSON.parse(kept))
      if (Result.isSuccess(decoded)) return decoded.success
    }
  } catch {
    // Blocked storage or bad JSON: start fresh.
  }
  return startDraft(source, from)
}

export function saveDraft(source: PackSource, from: string | null, draft: Draft | null) {
  try {
    if (draft === null) localStorage.removeItem(storageKey(source, from))
    else localStorage.setItem(storageKey(source, from), JSON.stringify(draft))
  } catch {
    // Kept for this page only.
  }
}

// ---------- layers ----------

export function layerOf(draft: Draft, layer: LayerId): Layer | null {
  if (layer === "map") return draft
  if (layer === "solution") return draft.solution
  return draft.counterexamples?.[layer] ?? null
}

export function withLayer(draft: Draft, layer: LayerId, next: Layer): Draft {
  if (layer === "map") return { ...draft, map: next.map, legend: next.legend }
  if (layer === "solution") return { ...draft, solution: { map: next.map, legend: next.legend } }
  return { ...draft, counterexamples: (draft.counterexamples ?? []).map((c, i) => (i === layer ? { ...c, map: next.map, legend: next.legend } : c)) }
}

export const gridOf = (layer: Layer): Grid => readGrid(layer.map, layer.legend)

/** Writes `grid` into a layer, keeping the legend characters it already had. */
export function withGrid(draft: Draft, layer: LayerId, grid: Grid): Draft {
  return withLayer(draft, layer, writeGrid(grid, layerOf(draft, layer)?.legend ?? {}))
}

export const mapSize = (draft: Draft) => {
  const grid = gridOf(draft)
  return { width: grid.width, height: grid.height }
}

/** Resizes the map and every overlay together, keeping the top-left corner. */
export function resizeDraft(draft: Draft, width: number, height: number): Draft {
  const fit = (layer: Layer): Layer => writeGrid(resizeGrid(gridOf(layer), width, height), layer.legend)
  const resized = { ...draft, ...fit(draft), solution: fit(draft.solution) }
  return draft.counterexamples ? { ...resized, counterexamples: draft.counterexamples.map((c) => ({ ...c, ...fit(c) })) } : resized
}

export const addCounterexample = (draft: Draft): Draft => {
  const { width, height } = mapSize(draft)
  return { ...draft, counterexamples: [...(draft.counterexamples ?? []), { why: "", ...writeGrid(emptyGrid(width, height), {}) }] }
}

export const removeCounterexample = (draft: Draft, index: number): Draft => ({
  ...draft,
  counterexamples: (draft.counterexamples ?? []).filter((_, i) => i !== index),
})

// ---------- validation ----------

/** A loader issue, with its path made relative to the draft when it is inside it. */
export interface DraftIssue {
  readonly path: string
  readonly message: string
}

export type Validation =
  | { readonly kind: "valid"; readonly pack: Pack; readonly scenario: Scenario }
  | { readonly kind: "invalid"; readonly issues: readonly DraftIssue[] }

/** Appends the draft to the pack's own scenarios and loads the result, so the draft passes exactly what `pack:check` would load. */
/** Check runs on the page's main thread, so the editor caps a level's length. The shipped levels run 900 ticks at most. */
export const tickLimit = 10_000

export function validate(source: PackSource, draft: Draft): Validation {
  // A draft restored from storage never passed through the Max ticks field, so the cap is checked here.
  const tooLong: DraftIssue[] = draft.maxTicks > tickLimit ? [{ path: "maxTicks", message: `at most ${tickLimit} ticks in the editor` }] : []
  const index = source.scenarios.length
  const loaded = Effect.runSync(Effect.result(loadPack({ ...source, scenarios: [...source.scenarios, draft] })))
  if (Result.isFailure(loaded)) return { kind: "invalid", issues: [...tooLong, ...loaded.failure.issues.map((issue) => relative(issue, index))] }
  if (tooLong.length > 0) return { kind: "invalid", issues: tooLong }
  const scenario = loaded.success.scenarios[index]
  return scenario ? { kind: "valid", pack: loaded.success, scenario } : { kind: "invalid", issues: [{ path: "scenarios", message: "the draft did not load" }] }
}

function relative(issue: PackIssue, index: number): DraftIssue {
  const prefix = `scenarios[${index}]`
  if (issue.path === prefix) return { path: "level", message: issue.message }
  return issue.path.startsWith(`${prefix}.`) ? { path: issue.path.slice(prefix.length + 1), message: issue.message } : issue
}

// ---------- the proof ----------

/** One run of the proof: the solution must win, each counterexample must lose. */
export interface ProofRun {
  readonly label: string
  readonly must: "win" | "lose"
  /** Null when the run never happened: counterexamples run only once the solution wins. */
  readonly won: boolean | null
  readonly detail: string
}

export interface Proof {
  readonly passed: boolean
  readonly runs: readonly ProofRun[]
}

/** Runs the same proof as `pack:check` on the draft, in the browser. */
export function prove(pack: Pack, scenario: Scenario): Proof | DraftIssue {
  const result = checkScenario(pack, scenario)
  if (Result.isFailure(result)) return relative(result.failure, pack.scenarios.indexOf(scenario))
  const verdict = result.success
  const ran = (report: { readonly ticks: number; readonly status: Parameters<typeof lossText>[1] }) => {
    const won = report.status.outcome.kind === "won"
    return { won, detail: won ? `Won at tick ${report.ticks}.` : `Lost at tick ${report.ticks}. ${lossText(pack, report.status) ?? ""}`.trim() }
  }
  const counterLabel = (index: number) => (index === 0 ? "Bare map" : `Counterexample ${index}`)
  const solution: ProofRun = { label: "Solution", must: "win", ...ran(verdict.kind === "solutionLost" ? verdict.report : verdict.solution) }
  const counters = scenario.counterexamples.map((c, index): ProofRun => {
    const label = counterLabel(index)
    const report = verdict.kind === "solutionLost" ? undefined : verdict.counterexamples[index]
    if (report === undefined) return { label, must: "lose", won: null, detail: "Not run: the solution has to win first." }
    const run = ran(report)
    const why = index === 0 ? "" : ` ${c.why}`
    return { label, must: "lose", won: run.won, detail: `${run.won ? `Won at tick ${report.ticks}, but it should lose.` : run.detail}${why}` }
  })
  return { passed: verdict.kind === "ok", runs: [solution, ...counters] }
}

// ---------- preview ----------

const previewId = "preview"

/** A one-level pack holding only the picture of a layer, for a live session the editor board paints from. */
export function previewPack(source: PackSource, draft: Draft, layer: LayerId): Pack | null {
  const kinds = new Set(Object.keys(source.catalog.kinds))
  const known = (cell: Cell): Cell => (cell.kind === "unknown" || (cell.kind === "building" && !kinds.has(cell.id)) ? { kind: "floor" } : cell)
  const base = gridOf(draft)
  const map = { ...base, cells: base.cells.map(known) }
  const overlayLayer = layer === "map" ? null : layerOf(draft, layer)
  const overlay = overlayLayer ? resizeGrid(gridOf(overlayLayer), map.width, map.height) : emptyGrid(map.width, map.height)
  const placed = { ...overlay, cells: overlay.cells.map((cell, i) => (map.cells[i]?.kind === "floor" && cell.kind !== "wall" ? known(cell) : { kind: "floor" as const })) }
  if (map.width === 0 || map.height === 0) return null
  const scenario: Draft = {
    id: previewId,
    title: draft.title,
    brief: "",
    seed: 0,
    maxTicks: 1,
    ...writeGrid(map, draft.legend),
    unlocked: ["belt", ...kinds],
    goals: [{ deliver: 1 }],
    solution: writeGrid(placed, overlayLayer?.legend ?? {}),
  }
  const loaded = Effect.runSync(Effect.result(loadPack({ ...source, scenarios: [scenario] })))
  return Result.isSuccess(loaded) ? loaded.success : null
}

