import type { Pack, PackSource } from "@event-factory/engine"
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react"
import { addCounterexample, decodeDraft, mapSize, removeCounterexample, resizeDraft, tickLimit, type Draft, type LayerId, type Proof } from "../core/draft"
import { useEditor, type EditorController } from "../core/editor"
import { Result } from "effect"
import { PaintEditor } from "./editor-paint"
import { PlayLevel } from "./level"

const key = "toy-key font-display font-semibold"
const small = `${key} bg-panel px-2.5 py-1 text-sm text-ink`
const field = "w-full rounded-lg border-2 border-ink bg-white/80 px-2 py-1 text-sm text-ink"

/**
 * The level editor. It edits one draft level of the loaded pack, proves it
 * the way `pack:check` does, plays it on the level screen, and exports it as
 * source to paste into the pack file. The catalog is the pack's and is read
 * only here.
 */
export function Editor({ source, pack, from, onExit }: { readonly source: PackSource; readonly pack: Pack; readonly from: string | null; readonly onExit: () => void }) {
  const editor = useEditor(source, from)
  const [playing, setPlaying] = useState(false)
  const [endless, setEndless] = useState(false)
  const { validation } = editor

  // A draft is the only level here: the endless switch flips the run in place, and any other open returns to the editor.
  if (playing && validation.kind === "valid")
    return (
      <PlayLevel
        pack={validation.pack}
        scenario={validation.scenario}
        endless={endless}
        exitTo="editor"
        onExit={() => setPlaying(false)}
        onOpen={(_, next) => (next === undefined ? setPlaying(false) : setEndless(next))}
      />
    )

  return (
    <div className="toy-bench flex min-h-dvh flex-col font-sans text-ink lg:h-dvh lg:overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center gap-2 px-2 pb-1 pt-2 sm:gap-3 sm:px-3">
        <button type="button" onClick={onExit} aria-label={from === null ? "Back to levels" : "Back to the level"} className={`${key} flex h-10 shrink-0 items-center gap-1 bg-panel px-3 text-ink`}>
          <span aria-hidden="true" className="text-xl leading-none">‹</span>
          <span className="hidden text-sm sm:inline">{from === null ? "Levels" : "Level"}</span>
        </button>
        <div className="toy-tape min-w-0 max-w-[60%] -rotate-1 px-3 py-1 sm:max-w-none">
          <p className="font-mono text-[0.7rem] font-bold uppercase leading-none tracking-widest text-dim">Level editor</p>
          <h1 className="truncate font-display text-lg font-semibold leading-tight sm:text-xl">{editor.draft.title || editor.draft.id}</h1>
        </div>
        <div className="ml-auto flex w-full gap-2 sm:w-auto">
          <button type="button" disabled={validation.kind !== "valid"} onClick={editor.check} className={`${key} flex-1 bg-[#ffbe0b] px-4 py-2 text-base sm:flex-none`}>
            Check
          </button>
          <button type="button" disabled={validation.kind !== "valid"} onClick={() => setPlaying(true)} className={`${key} flex-1 bg-[#2ec36b] px-4 py-2 text-base text-white sm:flex-none`} style={{ borderRadius: 999 }}>
            ▶ Play
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3 px-2 pb-3 sm:px-3 lg:flex-row">
        <section className="flex min-h-0 min-w-0 flex-col gap-2.5 lg:flex-1" aria-label="Layers">
          <LayerBar editor={editor} />
          <PaintEditor editor={editor} pack={pack} />
        </section>
        <SidePanel editor={editor} pack={pack} />
      </div>
    </div>
  )
}

const layerName = (layer: LayerId) => (layer === "map" ? "Map" : layer === "solution" ? "Solution" : `Counterexample ${layer + 1}`)

/** Which layer the board or the text fields edit: the map, the solution, or one counterexample, with its lesson. */
function LayerBar({ editor }: { readonly editor: EditorController }) {
  const { draft, layer, setLayer, update } = editor
  const counters = draft.counterexamples ?? []
  const layers: readonly LayerId[] = ["map", "solution", ...counters.map((_, i) => i)]
  return (
    <div className="toy-plastic flex flex-col gap-2 bg-[#3d5a80] p-2" style={{ borderRadius: 16 }}>
      <div className="flex flex-wrap gap-1.5">
        <div role="tablist" aria-label="Layer" className="flex flex-wrap gap-1.5" onKeyDown={(e) => arrowKeys(e, layers, layer, setLayer)}>
          {layers.map((l) => (
            <button
              key={String(l)}
              type="button"
              role="tab"
              data-tab={String(l)}
              aria-selected={layer === l}
              tabIndex={layer === l ? 0 : -1}
              onClick={() => setLayer(l)}
              className={`${key} px-2.5 py-1 text-sm ${layer === l ? "bg-[#ffd60a]" : "bg-panel"}`}
            >
              {layerName(l)}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`${key} bg-raised px-2.5 py-1 text-sm`}
          onClick={() => {
            update(addCounterexample)
            setLayer(counters.length)
          }}
        >
          + Counterexample
        </button>
      </div>
      {typeof layer === "number" && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold text-panel">
            Why it loses
            <input className={field} value={counters[layer]?.why ?? ""} placeholder="The mistake this layout makes" onChange={(e) => update((d) => ({ ...d, counterexamples: (d.counterexamples ?? []).map((c, i) => (i === layer ? { ...c, why: e.target.value } : c)) }), true)} />
          </label>
          <button
            type="button"
            className={`${key} bg-[#ffd9d9] px-2.5 py-1 text-sm`}
            onClick={() => {
              update((d) => removeCounterexample(d, layer))
              setLayer("map")
            }}
          >
            Remove
          </button>
        </div>
      )}
      <p className="text-xs text-panel/80">
        {layer === "map"
          ? "The level as it opens: floor, walls, the belts and buildings it starts with."
          : "Pieces the player would place. They go on the map's empty floor, and must be unlocked and within budget."}
      </p>
    </div>
  )
}

type Page = "level" | "rules" | "export"
const pages: readonly Page[] = ["level", "rules", "export"]
const pageNames: Record<Page, string> = { level: "Level", rules: "Rules", export: "Export" }

/** ArrowLeft and ArrowRight step through a tablist's tabs and focus the new one, as the level screen's tabs do. */
function arrowKeys<T extends string | number>(e: KeyboardEvent<HTMLElement>, tabs: readonly T[], current: T, select: (tab: T) => void) {
  const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
  if (step === 0) return
  e.preventDefault()
  const next = tabs[(tabs.indexOf(current) + step + tabs.length) % tabs.length] ?? current
  select(next)
  e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus()
}

/** The clipboard: what the loader and the check say, then the level's settings, its rules and the export. */
function SidePanel({ editor, pack }: { readonly editor: EditorController; readonly pack: Pack }) {
  const [page, setPage] = useState<Page>("level")
  return (
    <aside className="toy-clipboard relative flex min-h-0 flex-col px-2.5 pb-2.5 pt-3 lg:w-[26rem] lg:flex-none">
      <section className="toy-paper min-h-0 flex-1 overflow-y-auto px-3.5 pb-4 pt-3">
        <Issues editor={editor} />
        {editor.checked && <ProofBlock editor={editor} />}
        <div role="tablist" aria-label="Editor pages" className="mt-4 flex gap-1 border-b-2 border-ink" onKeyDown={(e) => arrowKeys(e, pages, page, setPage)}>
          {pages.map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              data-tab={p}
              aria-selected={page === p}
              tabIndex={page === p ? 0 : -1}
              onClick={() => setPage(p)}
              className={`-mb-0.5 rounded-t-lg border-2 border-b-0 px-3 py-1 font-display text-sm font-semibold ${page === p ? "border-ink bg-[#fffdf6]" : "border-transparent text-dim hover:text-ink"}`}
            >
              {pageNames[p]}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={pageNames[page]} className="space-y-4 pt-3">
          {page === "level" ? <LevelPage editor={editor} /> : page === "rules" ? <RulesPage editor={editor} pack={pack} /> : <ExportPage editor={editor} />}
        </div>
      </section>
    </aside>
  )
}

function Issues({ editor }: { readonly editor: EditorController }) {
  const { validation } = editor
  if (validation.kind === "valid")
    return (
      <p className="flex items-center gap-2 font-display text-sm font-semibold text-ok" role="status">
        <span aria-hidden="true">✓</span> The pack loads with this level.
      </p>
    )
  return (
    <section aria-label="Issues">
      <h2 className="font-display text-sm font-bold text-alarm">
        {validation.issues.length} {validation.issues.length === 1 ? "issue" : "issues"} to fix before it loads
      </h2>
      <ul className="mt-1.5 space-y-1.5">
        {validation.issues.map((issue, i) => (
          <li key={i} className="border-l-2 border-alarm pl-2">
            <code className="block break-all font-mono text-xs text-ink">{issue.path}</code>
            <span className="text-sm text-ink/80">{issue.message}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function ProofBlock({ editor }: { readonly editor: EditorController }) {
  const { checked } = editor
  if (!checked) return null
  const stale = checked.draft !== editor.draft
  const result = checked.result
  const proof: Proof | null = "runs" in result ? result : null
  return (
    <section aria-label="Check" className={`mt-3 rounded-xl border-[2.5px] border-ink p-2.5 ${stale ? "bg-raised/60" : "bg-white/70"}`}>
      <h2 className={`font-display text-base font-bold ${proof?.passed ? "text-ok" : "text-alarm"}`}>{proof === null ? "The engine refused a placement" : proof.passed ? "Check passed" : "Check failed"}</h2>
      {stale && <p className="text-xs text-dim">The level changed since this check. Check again.</p>}
      {proof === null && "path" in result ? (
        <p className="mt-1 text-sm">
          <code className="font-mono text-xs">{result.path}</code> {result.message}
        </p>
      ) : (
        <ul className="mt-1.5 space-y-1.5">
          {proof?.runs.map((run) => {
            const good = run.won === null ? null : run.won === (run.must === "win")
            return (
              <li key={run.label} className="flex items-start gap-2 text-sm" data-proof={run.label}>
                <span aria-hidden="true" className={`mt-0.5 font-bold ${good === null ? "text-faint" : good ? "text-ok" : "text-alarm"}`}>
                  {good === null ? "–" : good ? "✓" : "✗"}
                </span>
                <span>
                  <span className="font-semibold">
                    {run.label} must {run.must}
                  </span>
                  <span className="block text-dim">{run.detail}</span>
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

type NumberFieldProps = {
  readonly label: string
  /** The accessible name when the visible label is elsewhere. */
  readonly ariaLabel?: string
  readonly value: number | undefined
  readonly min: number
  readonly max?: number
  readonly placeholder?: string
  /** Apply the value on blur or Enter instead of on every keystroke, for changes that lose data on the way, such as a resize. */
  readonly onCommitOnly?: boolean
} & ({ readonly optional: true; readonly onChange: (n: number | undefined) => void } | { readonly optional?: false; readonly onChange: (n: number) => void })

/**
 * A whole-number input. It keeps what the author types, marks text outside
 * `min`..`max` as invalid, and puts the value in effect back on blur when the
 * text was not accepted. Empty text means undefined only when `optional`.
 */
function NumberField(props: NumberFieldProps) {
  const { label, ariaLabel, value, min, max, placeholder, onCommitOnly = false } = props
  const shown = value === undefined ? "" : String(value)
  const [text, setText] = useState(shown)
  useEffect(() => {
    setText((t) => (Number(t) === value && t !== "" ? t : shown))
  }, [value])
  /** The value the text stands for, or null when the field rejects it. */
  const read = (t: string): { readonly n: number | undefined } | null => {
    if (t.trim() === "") return props.optional ? { n: undefined } : null
    const n = Number(t)
    return Number.isInteger(n) && n >= min && (max === undefined || n <= max) ? { n } : null
  }
  const emit = (n: number | undefined) => (props.optional ? props.onChange(n) : n !== undefined && props.onChange(n))
  const settle = () => {
    const accepted = read(text)
    if (accepted === null) setText(shown)
    else if (onCommitOnly && accepted.n !== value) emit(accepted.n)
  }
  const invalid = read(text) === null
  return (
    <label className="block text-xs font-semibold text-dim">
      {label}
      <input
        className={`${field} aria-invalid:border-alarm`}
        inputMode="numeric"
        aria-label={ariaLabel}
        aria-invalid={invalid}
        title={invalid ? (max === undefined ? `A whole number, ${min} or more` : `A whole number from ${min} to ${max}`) : undefined}
        value={text}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value)
          const accepted = read(e.target.value)
          if (accepted !== null && !onCommitOnly) emit(accepted.n)
        }}
        onBlur={settle}
        onKeyDown={(e) => e.key === "Enter" && settle()}
      />
    </label>
  )
}

function TextField({ label, value, onChange, area = false }: { readonly label: string; readonly value: string; readonly onChange: (text: string) => void; readonly area?: boolean }) {
  return (
    <label className="block text-xs font-semibold text-dim">
      {label}
      {area ? <textarea className={`${field} min-h-20 font-sans`} value={value} onChange={(e) => onChange(e.target.value)} /> : <input className={field} value={value} onChange={(e) => onChange(e.target.value)} />}
    </label>
  )
}

function Block({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 font-display text-xs font-semibold uppercase tracking-[0.18em] text-dim">{title}</h3>
      {children}
    </section>
  )
}

/** The largest map side the editor makes. */
const maxSide = 40

function LevelPage({ editor }: { readonly editor: EditorController }) {
  const { draft, update } = editor
  const set = (patch: Partial<Draft>) => update((d) => ({ ...d, ...patch }), true)
  const { width, height } = mapSize(draft)
  const [confirm, setConfirm] = useState(false)
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <TextField label="Id" value={draft.id} onChange={(id) => set({ id })} />
        <TextField label="Title" value={draft.title} onChange={(title) => set({ title })} />
        <NumberField label="Seed" value={draft.seed} min={0} onChange={(seed) => set({ seed })} />
        <NumberField label="Max ticks" value={draft.maxTicks} min={1} max={tickLimit} onChange={(maxTicks) => set({ maxTicks })} />
        <NumberField label="Width" value={width} min={1} max={maxSide} onCommitOnly onChange={(w) => update((d) => resizeDraft(d, w, mapSize(d).height))} />
        <NumberField label="Height" value={height} min={1} max={maxSide} onCommitOnly onChange={(h) => update((d) => resizeDraft(d, mapSize(d).width, h))} />
      </div>
      <TextField label="Brief (Markdown, shown before the level)" area value={draft.brief} onChange={(brief) => set({ brief })} />
      <TextField
        label="Debrief (Markdown, shown when it is won)"
        area
        value={draft.debrief ?? ""}
        onChange={(debrief) => update((d) => (debrief === "" ? withoutKey(d, "debrief") : { ...d, debrief }), true)}
      />
      <div className="flex items-center gap-2 border-t-2 border-rule pt-3">
        <button type="button" className={`${small} shrink-0 whitespace-nowrap ${confirm ? "bg-[#ffd9d9]" : ""}`} onClick={() => (confirm ? (editor.reset(), setConfirm(false)) : setConfirm(true))}>
          {confirm ? "Really start over?" : "Start over"}
        </button>
        <p className="text-xs text-dim">{editor.from === null ? "Saved in this browser. Starting over clears it." : `Saved in this browser. Starting over copies "${editor.from}" again.`}</p>
      </div>
    </>
  )
}

/** Drops an optional key, so the export leaves it out rather than printing an empty value. */
const withoutKey = (d: Draft, k: "debrief" | "faults" | "hints"): Draft => omit(d, k)

function RulesPage({ editor, pack }: { readonly editor: EditorController; readonly pack: Pack }) {
  const { draft, update, source } = editor
  const events = Object.keys(source.catalog.events)
  const kinds = Object.entries(source.catalog.kinds)
  const externals = kinds.filter(([, k]) => k.archetype === "sink" && k.role.kind === "external").map(([id]) => id)
  const title = (id: string) => source.catalog.kinds[id]?.title ?? id
  const set = (patch: Partial<Draft>) => update((d) => ({ ...d, ...patch }), true)
  const constraints = draft.constraints ?? []
  type Constraint = NonNullable<Draft["constraints"]>[number]
  const fresh = (kind: Constraint["kind"]): Constraint =>
    kind === "maxDeadLettered" ? { kind, n: 0 } : kind === "maxLatency" ? { kind, ticks: 100 } : { kind }
  const unlocked = new Set(draft.unlocked)
  const budget = draft.budget ?? {}

  return (
    <>
      <Block title="Parts the player gets">
        <ul className="space-y-1">
          {[["belt", pack.belt.title] as const, ...kinds.map(([id]) => [id, title(id)] as const)].map(([id, name]) => (
            <li key={id} className="flex items-center gap-2 text-sm">
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input
                  type="checkbox"
                  checked={unlocked.has(id)}
                  onChange={(e) => set({ unlocked: e.target.checked ? [...draft.unlocked, id] : draft.unlocked.filter((u) => u !== id) })}
                />
                <span className="truncate">{name}</span>
              </label>
              {id !== "belt" && unlocked.has(id) && (
                <div className="w-24">
                  <NumberField
                    label=""
                    ariaLabel={`Budget for ${name}`}
                    placeholder="no limit"
                    value={budget[id]}
                    min={0}
                    optional
                    onChange={(n) => {
                      const { [id]: _, ...rest } = budget
                      set({ budget: n === undefined ? rest : { ...rest, [id]: n } })
                    }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      </Block>

      <Block title="Goals">
        <ul className="space-y-2">
          {draft.goals.map((g, i) => (
            <li key={i} className="grid grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-1.5" data-goal={i}>
              <NumberField label="Deliver" value={g.deliver} min={1} onChange={(n) => set({ goals: replace(draft.goals, i, { ...g, deliver: n }) })} />
              <Select label="Event" value={g.type ?? ""} options={[["", "any event"], ...events.map((e) => [e, e] as const)]} onChange={(type) => set({ goals: replace(draft.goals, i, type === "" ? omit(g, "type") : { ...g, type }) })} />
              <Select label="At" value={g.at ?? ""} options={[["", "any external"], ...externals.map((k) => [k, title(k)] as const)]} onChange={(at) => set({ goals: replace(draft.goals, i, at === "" ? omit(g, "at") : { ...g, at }) })} />
              <button type="button" aria-label={`Remove goal ${i + 1}`} disabled={draft.goals.length === 1} className={small} onClick={() => set({ goals: removeAt(draft.goals, i) })}>
                ✕
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className={`${small} mt-2`} onClick={() => set({ goals: [...draft.goals, { deliver: 1 }] })}>
          + Goal
        </button>
      </Block>

      <Block title="Rules that lose the level">
        <ul className="space-y-2">
          {constraints.map((c, i) => (
            <li key={i} className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] items-end gap-1.5">
              <Select
                label="Rule"
                value={c.kind}
                options={[
                  ["noLoss", "drop nothing"],
                  ["noDuplicateEffects", "no side effect twice"],
                  ["maxDeadLettered", "at most n dead-lettered"],
                  ["maxLatency", "max latency"],
                  ["inOrder", "in order"],
                ]}
                onChange={(kind) => isConstraintKind(kind) && set({ constraints: replace(constraints, i, fresh(kind)) })}
              />
              {c.kind === "maxDeadLettered" ? (
                <NumberField label="n" value={c.n} min={0} onChange={(n) => set({ constraints: replace(constraints, i, { ...c, n }) })} />
              ) : c.kind === "maxLatency" ? (
                <NumberField label="Ticks" value={c.ticks} min={1} onChange={(ticks) => set({ constraints: replace(constraints, i, { ...c, ticks }) })} />
              ) : c.kind === "inOrder" ? (
                <Select label="At" value={c.at ?? ""} options={[["", "any external"], ...externals.map((k) => [k, title(k)] as const)]} onChange={(at) => set({ constraints: replace(constraints, i, at === "" ? { kind: "inOrder" } : { kind: "inOrder", at }) })} />
              ) : (
                <span />
              )}
              <button type="button" aria-label={`Remove rule ${i + 1}`} className={small} onClick={() => set({ constraints: removeAt(constraints, i) })}>
                ✕
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className={`${small} mt-2`} onClick={() => set({ constraints: [...constraints, { kind: "noLoss" }] })}>
          + Rule
        </button>
      </Block>

      <JsonField editor={editor} name="faults" label="Faults (JSON)" />
      <JsonField editor={editor} name="hints" label="Hints (JSON)" />
    </>
  )
}

const constraintKinds = ["noLoss", "noDuplicateEffects", "maxDeadLettered", "maxLatency", "inOrder"] as const
const isConstraintKind = (k: string): k is (typeof constraintKinds)[number] => constraintKinds.some((c) => c === k)

function replace<T>(items: readonly [T, ...T[]], i: number, item: T): readonly [T, ...T[]]
function replace<T>(items: readonly T[], i: number, item: T): readonly T[]
function replace<T>(items: readonly T[], i: number, item: T): readonly T[] {
  return items.map((x, j) => (j === i ? item : x))
}

/** Removes one goal, keeping at least the first, since a level needs a goal. */
function removeAt<T>(items: readonly [T, ...T[]], i: number): readonly [T, ...T[]]
function removeAt<T>(items: readonly T[], i: number): readonly T[]
function removeAt<T>(items: readonly T[], i: number): readonly T[] {
  return items.filter((_, j) => j !== i)
}

const omit = <T extends object, K extends keyof T>(o: T, k: K): Omit<T, K> => {
  const { [k]: _, ...rest } = o
  return rest
}

function Select({ label, value, options, onChange }: { readonly label: string; readonly value: string; readonly options: readonly (readonly [string, string])[]; readonly onChange: (v: string) => void }) {
  return (
    <label className="block min-w-0 text-xs font-semibold text-dim">
      {label}
      <select className={field} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, name]) => (
          <option key={v} value={v}>
            {name}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Faults and hints as JSON in the pack's own format. Text that does not decode stays here with its error and leaves the draft alone. */
function JsonField({ editor, name, label }: { readonly editor: EditorController; readonly name: "faults" | "hints"; readonly label: string }) {
  const value = editor.draft[name]
  const [text, setText] = useState(() => (value === undefined ? "" : JSON.stringify(value, null, 2)))
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const current = editor.draft[name]
    setText(current === undefined ? "" : JSON.stringify(current, null, 2))
    setError(null)
    // Re-read only when something other than this field changed the draft.
  }, [editor.revision])
  return (
    <Block title={label}>
      <textarea
        aria-label={label}
        spellCheck={false}
        className={`${field} min-h-24 font-mono text-xs`}
        value={text}
        placeholder="[]"
        onChange={(e) => {
          setText(e.target.value)
          let parsed: unknown
          try {
            parsed = e.target.value.trim() === "" ? undefined : JSON.parse(e.target.value)
          } catch {
            return setError("Not valid JSON yet.")
          }
          const decoded = decodeDraft(parsed === undefined ? withoutKey(editor.draft, name) : { ...editor.draft, [name]: parsed })
          if (Result.isFailure(decoded)) return setError(decoded.failure)
          setError(null)
          editor.update(() => decoded.success, true)
        }}
      />
      {error && <p className="mt-1 whitespace-pre-wrap font-mono text-xs text-alarm">{error}</p>}
    </Block>
  )
}

function ExportPage({ editor }: { readonly editor: EditorController }) {
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null)
  return (
    <>
      <p className="text-sm text-dim">
        Paste this into the pack file's <code className="font-mono text-xs">scenarios: [...]</code>, then run <code className="font-mono text-xs">pnpm pack:check</code> on the pack.
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={`${key} bg-[#2ec36b] px-3 py-1.5 text-sm text-white`}
          onClick={() => {
            // Outside a secure context the browser has no clipboard API at all.
            const clipboard: Clipboard | undefined = navigator.clipboard
            if (clipboard === undefined) return setCopied("failed")
            clipboard.writeText(editor.exported).then(
              () => setCopied("copied"),
              () => setCopied("failed"),
            )
          }}
        >
          Copy
        </button>
        {copied && <span className="text-xs text-dim" role="status">{copied === "copied" ? "Copied." : "The browser refused. Select the text and copy it."}</span>}
      </div>
      <pre aria-label="Exported level" className="max-h-[60vh] overflow-auto rounded-lg border-2 border-ink bg-white/80 p-2 font-mono text-[0.72rem] leading-snug">
        {editor.exported}
      </pre>
    </>
  )
}
