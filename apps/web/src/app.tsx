import { PackDeclSchema, type PackInvalid } from "@event-factory/engine"
import { Option, Result, Schema } from "effect"
import { useSyncExternalStore } from "react"
import listed, { solo } from "virtual:pack"
import { parseRoute, parseShelfRoute, routeHash, shelfHash, type Route } from "./core/route"
import { shelve, type Shelved } from "./core/shelf"
import { Editor } from "./look/editor"
import { PlayLevel } from "./look/level"
import { LevelSelect } from "./look/select"
import { IssueList, Shelf } from "./look/shelf"

/** Every pack, each decoded once at startup on its own. */
const shelf = shelve(listed, solo)
/** Each pack as source, which the editor copies levels from and appends drafts to. Decodes whenever its pack loaded. */
const sources = new Map(listed.map((entry) => [entry.dir, "pack" in entry ? Schema.decodeUnknownOption(PackDeclSchema)(entry.pack) : Option.none()]))

const subscribeHash = (onChange: () => void) => {
  window.addEventListener("hashchange", onChange)
  return () => window.removeEventListener("hashchange", onChange)
}
const go = (hash: string) => {
  window.location.hash = hash
}
const shelfRoot = shelfHash({ pack: "", route: { kind: "level", id: "" } })

export function App() {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash)
  const [only] = shelf
  if (solo && only) return <PackScreens shelved={only} route={parseRoute(hash)} link={routeHash} />
  const { pack, route } = parseShelfRoute(hash)
  const shelved = shelf.find((s) => Result.isSuccess(s.loaded) && s.loaded.success.id === pack)
  // Keyed by pack, so a jump between two packs' levels of the same id starts the level afresh.
  return shelved ? (
    <PackScreens key={shelved.dir} shelved={shelved} route={route} link={(route) => shelfHash({ pack, route })} onShelf={() => go(shelfRoot)} />
  ) : (
    <Shelf shelf={shelf} />
  )
}

/** One pack's screens: its level list, a level or its endless run, or the editor. `link` turns a screen into the fragment that names it. */
function PackScreens({ shelved, route, link, onShelf }: { readonly shelved: Shelved; readonly route: Route; readonly link: (route: Route) => string; readonly onShelf?: () => void }) {
  if (Result.isFailure(shelved.loaded)) return <PackIssues error={shelved.loaded.failure} />
  const pack = shelved.loaded.success
  const source = sources.get(shelved.dir) ?? Option.none()
  const open = (scenarioId: string, endless = false) => go(link({ kind: endless ? "endless" : "level", id: scenarioId }))
  const edit = (from: string | null) => go(link({ kind: "edit", from }))
  if (route.kind === "edit" && Option.isSome(source)) {
    const { from } = route
    return <Editor key={link(route)} source={source.value} pack={pack} from={from} onExit={() => open(from ?? "")} />
  }
  const scenario = route.kind === "edit" ? undefined : pack.scenarios.find((s) => s.id === route.id)
  // Keyed by level only, so switching to the endless run and back keeps the session and its layout.
  return scenario ? (
    <PlayLevel
      key={scenario.id}
      pack={pack}
      scenario={scenario}
      endless={route.kind === "endless"}
      exitTo="levels"
      onExit={() => open("")}
      onOpen={open}
      onEdit={() => edit(scenario.id)}
    />
  ) : (
    <LevelSelect pack={pack} link={link} onOpen={open} onEdit={() => edit(null)} onShelf={onShelf} />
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
      <IssueList error={error} className="mt-6 space-y-3" />
    </main>
  )
}
