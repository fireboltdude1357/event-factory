import { loadPack, PackDeclSchema, PackInvalid } from "@event-factory/engine"
import { Effect, Option, Result, Schema } from "effect"
import { useSyncExternalStore } from "react"
import packSources, { solo } from "virtual:pack"
import { parseRoute, parseShelfRoute, routeHash, shelfHash, type Route } from "./core/route"
import { Editor } from "./look/editor"
import { PlayLevel } from "./look/level"
import { LevelSelect } from "./look/select"
import { IssueList, Shelf, type Shelved } from "./look/shelf"

const decoded: readonly Shelved[] = packSources.map(({ dir, pack }) => ({ dir, loaded: Effect.runSync(Effect.result(loadPack(pack))) }))
const idOf = ({ loaded }: Shelved) => (Result.isSuccess(loaded) ? loaded.success.id : undefined)
/** Every pack, each decoded once at startup on its own. A pack whose id an earlier directory took fails, since routes and progress key on the id. */
const shelf: readonly Shelved[] = decoded.map((shelved, i) => {
  const id = idOf(shelved)
  const taken = id === undefined ? undefined : decoded.slice(0, i).find((earlier) => idOf(earlier) === id)
  return taken ? { dir: shelved.dir, loaded: Result.fail(new PackInvalid({ issues: [{ path: "id", message: `pack id "${id}" is already used by packs/${taken.dir}` }] })) } : shelved
})
/** Each pack as source, which the editor copies levels from and appends drafts to. Decodes whenever its pack loaded. */
const sources = new Map(packSources.map(({ dir, pack }) => [dir, Schema.decodeUnknownOption(PackDeclSchema)(pack)]))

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
  return shelved ? (
    <PackScreens shelved={shelved} route={route} link={(route) => shelfHash({ pack, route })} onShelf={() => go(shelfRoot)} />
  ) : (
    <Shelf shelf={shelf} onOpen={(id) => go(shelfHash({ pack: id, route: { kind: "level", id: "" } }))} />
  )
}

/** One pack's screens: its level list, a level, or the editor. `link` turns a screen into the fragment that names it. */
function PackScreens({ shelved, route, link, onShelf }: { readonly shelved: Shelved; readonly route: Route; readonly link: (route: Route) => string; readonly onShelf?: () => void }) {
  if (Result.isFailure(shelved.loaded)) return <PackIssues error={shelved.loaded.failure} />
  const pack = shelved.loaded.success
  const source = sources.get(shelved.dir) ?? Option.none()
  const open = (scenarioId: string) => go(link({ kind: "level", id: scenarioId }))
  const edit = (from: string | null) => go(link({ kind: "edit", from }))
  if (route.kind === "edit" && Option.isSome(source)) {
    const { from } = route
    return <Editor key={link(route)} source={source.value} pack={pack} from={from} onExit={() => open(from ?? "")} />
  }
  const scenario = route.kind === "level" ? pack.scenarios.find((s) => s.id === route.id) : undefined
  return scenario ? (
    <PlayLevel key={scenario.id} pack={pack} scenario={scenario} exitTo="levels" onExit={() => open("")} onOpen={open} onEdit={() => edit(scenario.id)} />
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
