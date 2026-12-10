import { runScenario, type Pack, type Scenario } from "@event-factory/engine"
import { Result } from "effect"
import { useSyncExternalStore } from "react"

/** Per level id: the player's best score. A level with no entry has none yet. */
export type Bests = ReadonlyMap<string, number>

/**
 * One best score per level, kept in localStorage per pack and shared by every
 * tab. `beats(score, best)` says whether a new score replaces the stored one.
 */
function bestStore(prefix: string, beats: (score: number, best: number) => boolean) {
  const listeners = new Set<() => void>()
  const cache = new Map<string, Bests>()
  const storageKey = (pack: Pack) => `${prefix}${pack.id}`

  const load = (pack: Pack): Bests => {
    const bests = new Map<string, number>()
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(storageKey(pack)) ?? "{}")
      if (parsed !== null && typeof parsed === "object")
        for (const [id, v] of Object.entries(parsed)) if (v !== null && typeof v === "object" && "best" in v && typeof v.best === "number") bests.set(id, v.best)
    } catch {
      // Unreadable or blocked storage: start with nothing.
    }
    return bests
  }

  const read = (pack: Pack): Bests => {
    let bests = cache.get(pack.id)
    if (!bests) {
      bests = load(pack)
      cache.set(pack.id, bests)
    }
    return bests
  }

  /** Records a score. Returns true when it beat the stored best, or was the first. */
  const record = (pack: Pack, scenario: Scenario, score: number): boolean => {
    // Storage may hold scores another tab saved since this one loaded, and the cache may hold scores storage refused to keep.
    const before = new Map(load(pack))
    for (const [id, best] of read(pack)) {
      const stored = before.get(id)
      before.set(id, stored === undefined || beats(best, stored) ? best : stored)
    }
    const prior = before.get(scenario.id)
    const beat = prior === undefined || beats(score, prior)
    const next = beat ? new Map(before).set(scenario.id, score) : before
    cache.set(pack.id, next)
    // Written every time, not only on a new best: an earlier write may have been refused, and this one may get through.
    try {
      localStorage.setItem(storageKey(pack), JSON.stringify(Object.fromEntries([...next].map(([id, best]) => [id, { best }]))))
    } catch {
      // Kept for this page only.
    }
    for (const notify of listeners) notify()
    return beat
  }

  const subscribe = (onChange: () => void) => {
    // Another tab saved a score: drop the cache so the next read sees it.
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && !e.key.startsWith(prefix)) return
      cache.clear()
      onChange()
    }
    listeners.add(onChange)
    window.addEventListener("storage", onStorage)
    return () => {
      listeners.delete(onChange)
      window.removeEventListener("storage", onStorage)
    }
  }

  const use = (pack: Pack): Bests => useSyncExternalStore(subscribe, () => read(pack))
  return { record, use }
}

/** Wins: the fewest ticks the player has won each level in. A level with no entry is not yet won. */
const wins = bestStore("event-factory:progress:", (ticks, best) => ticks < best)
export const recordWin = wins.record
export const useProgress = wins.use

/** Endless runs: the most ticks the player's own layout has survived on each endless level. */
const runs = bestStore("event-factory:endless:", (ticks, best) => ticks > best)
export const recordRun = runs.record
export const useBestRuns = runs.use

const pars = new WeakMap<Scenario, number | null>()

/** Ticks the pack's reference solution takes: the time to beat. Run once per level and kept. */
export function parOf(pack: Pack, scenario: Scenario): number | null {
  if (!pars.has(scenario)) {
    const report = runScenario(pack, scenario, { kind: "solution" })
    pars.set(scenario, Result.isSuccess(report) && report.success.status.outcome.kind === "won" ? report.success.ticks : null)
  }
  return pars.get(scenario) ?? null
}
