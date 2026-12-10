import { loadPack, PackDeclSchema, type PackInvalid } from "@event-factory/engine"
import { Effect, Option, Result, Schema } from "effect"
import { useSyncExternalStore } from "react"
import packSource from "virtual:pack"
import { Editor } from "./look/editor"
import { PlayLevel } from "./look/level"
import { LevelSelect } from "./look/select"

/** Decoded once at startup. A broken pack renders its issue list instead of the game. */
const loaded = Effect.runSync(Effect.result(loadPack(packSource)))
/** The same pack as source, which the editor copies levels from and appends drafts to. Decodes whenever `loaded` succeeded. */
const source = Schema.decodeUnknownOption(PackDeclSchema)(packSource)

const subscribeHash = (onChange: () => void) => {
  window.addEventListener("hashchange", onChange)
  return () => window.removeEventListener("hashchange", onChange)
}
/** A fragment with malformed percent-encoding names no level, so it shows the level list. */
const readHash = () => {
  try {
    return decodeURIComponent(window.location.hash.replace(/^#\/?/, ""))
  } catch {
    return ""
  }
}

const open = (scenarioId: string) => {
  window.location.hash = scenarioId === "" ? "" : `/${encodeURIComponent(scenarioId)}`
}

/** `#/edit` starts a new level and `#/edit/<scenarioId>` a copy of that level. The editor route wins over a level called `edit`. */
const edit = (scenarioId: string | null) => {
  window.location.hash = scenarioId === null ? "/edit" : `/edit/${encodeURIComponent(scenarioId)}`
}

export function App() {
  const route = useSyncExternalStore(subscribeHash, readHash)
  if (Result.isFailure(loaded)) return <PackIssues error={loaded.failure} />
  const pack = loaded.success
  if ((route === "edit" || route.startsWith("edit/")) && Option.isSome(source)) {
    const from = route === "edit" ? null : route.slice("edit/".length)
    return <Editor key={route} source={source.value} pack={pack} from={from} onExit={() => open(from ?? "")} />
  }
  const scenario = pack.scenarios.find((s) => s.id === route)
  return scenario ? (
    <PlayLevel key={scenario.id} pack={pack} scenario={scenario} exitTo="levels" onExit={() => open("")} onOpen={open} onEdit={() => edit(scenario.id)} />
  ) : (
    <LevelSelect pack={pack} onOpen={open} onEdit={() => edit(null)} />
  )
}

function PackIssues({ error }: { readonly error: PackInvalid }) {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <h1 className="font-display text-3xl font-bold text-alarm">This pack did not load</h1>
      <p className="mt-2 text-dim">
        Fix each issue in the pack file and save. The page reloads on its own. {error.issues.length}{" "}
        {error.issues.length === 1 ? "issue" : "issues"}:
      </p>
      <ul className="mt-6 space-y-3">
        {error.issues.map((issue, i) => (
          <li key={i} className="border-l-2 border-alarm pl-3">
            <code className="block break-all font-mono text-sm text-ink">{issue.path}</code>
            <span className="text-sm text-ink/80">{issue.message}</span>
          </li>
        ))}
      </ul>
    </main>
  )
}
