import type { Pack, PackInvalid } from "@event-factory/engine"
import { Result } from "effect"
import { Still } from "../core/board"
import { Markdown } from "../core/markdown"
import { useProgress } from "../core/progress"
import { shelfHash } from "../core/route"
import { startFrame } from "../core/stills"
import { confettiColors } from "./draw"
import { paint } from "./paint"

/** One pack on the shelf, decoded on its own so a broken pack shows its issues on its own card while the others play. */
export type Shelved = { readonly dir: string; readonly loaded: Result.Result<Pack, PackInvalid> }

/** The root screen when no pack was chosen: a card per pack in `packs/`, each opening that pack's level list. */
export function Shelf({ shelf, onOpen }: { readonly shelf: readonly Shelved[]; readonly onOpen: (packId: string) => void }) {
  return (
    <div className="toy-bench min-h-dvh font-sans text-ink">
      <main className="mx-auto max-w-5xl px-4 pb-16 pt-8 sm:pt-12">
        <header className="toy-plastic bg-panel p-5 sm:p-7" style={{ borderRadius: 24 }}>
          <p className="font-mono text-xs font-bold uppercase tracking-[0.3em] text-dim">Event Factory · packs</p>
          <h1 className="mt-1 font-display text-4xl font-bold leading-none tracking-tight sm:text-6xl">Pick a pack</h1>
          <p className="mt-3 max-w-[60ch] text-base leading-relaxed text-dim sm:text-lg">
            Each pack is one event system with its own levels. {shelf.length} {shelf.length === 1 ? "pack" : "packs"} on the shelf.
          </p>
        </header>
        <ol className="mt-8 grid gap-6 sm:grid-cols-2">
          {shelf.map((shelved, i) => (
            <li key={shelved.dir} data-pack={shelved.dir}>
              {Result.isSuccess(shelved.loaded) ? (
                <PackCard pack={shelved.loaded.success} color={confettiColors[i % confettiColors.length] ?? "#3a86ff"} onOpen={onOpen} />
              ) : (
                <BrokenCard dir={shelved.dir} error={shelved.loaded.failure} />
              )}
            </li>
          ))}
        </ol>
      </main>
    </div>
  )
}

function PackCard({ pack, color, onOpen }: { readonly pack: Pack; readonly color: string; readonly onOpen: (packId: string) => void }) {
  const progress = useProgress(pack)
  const done = pack.scenarios.filter((s) => progress.has(s.id)).length
  const [first] = pack.scenarios
  return (
    <a
      href={`#${shelfHash({ pack: pack.id, route: { kind: "level", id: "" } })}`}
      onClick={(e) => {
        e.preventDefault()
        onOpen(pack.id)
      }}
      className="toy-key group flex h-full flex-col overflow-hidden bg-panel"
      style={{ borderRadius: 22 }}
    >
      <div className="flex items-center justify-between border-b-[3px] border-ink px-4 py-2" style={{ background: color }}>
        <span className="font-display text-sm font-bold uppercase tracking-[0.2em] text-ink">
          {pack.scenarios.length} {pack.scenarios.length === 1 ? "level" : "levels"}
        </span>
        {done > 0 && (
          <span className="rounded-full border-2 border-ink bg-white px-2.5 py-0.5 font-display text-xs font-bold text-ok">
            {done === pack.scenarios.length ? "✓ All built" : `${done} built`}
          </span>
        )}
      </div>
      {first && (
        <div className="relative h-36 overflow-hidden border-b-[3px] border-ink">
          <Still frame={startFrame(pack, first)} paint={paint} pad={16} className="block size-full" />
        </div>
      )}
      <div className="flex flex-1 flex-col p-4">
        <h2 className="font-display text-2xl font-semibold leading-tight">{pack.title}</h2>
        <Markdown text={pack.doc} className="mt-1.5 text-[0.95rem] leading-snug text-dim" />
        <div className="mt-auto flex items-end justify-between gap-3 pt-4">
          <p className="font-mono text-sm text-dim">
            {done} of {pack.scenarios.length} complete
          </p>
          <span className="toy-key shrink-0 bg-raised px-4 py-2 font-display text-sm font-bold" style={{ borderRadius: 999 }}>
            {done > 0 ? "Continue" : "Open pack"}
          </span>
        </div>
      </div>
    </a>
  )
}

function BrokenCard({ dir, error }: { readonly dir: string; readonly error: PackInvalid }) {
  return (
    <section aria-label={`${dir} did not load`} className="toy-plastic flex h-full flex-col bg-panel p-4" style={{ borderRadius: 22 }}>
      <p className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-alarm">Did not load</p>
      <h2 className="mt-1 break-all font-display text-2xl font-semibold leading-tight">packs/{dir}</h2>
      <p className="mt-1.5 text-sm text-dim">
        Fix {error.issues.length === 1 ? "this issue" : `these ${error.issues.length} issues`} in its pack.ts and save.
      </p>
      <IssueList error={error} className="mt-3 space-y-2" />
    </section>
  )
}

/** Each of a broken pack's issues at its path. */
export function IssueList({ error, className }: { readonly error: PackInvalid; readonly className: string }) {
  return (
    <ul className={className}>
      {error.issues.map((issue, i) => (
        <li key={i} className="border-l-2 border-alarm pl-3">
          <code className="block break-all font-mono text-sm text-ink">{issue.path}</code>
          <span className="text-sm text-ink/80">{issue.message}</span>
        </li>
      ))}
    </ul>
  )
}
