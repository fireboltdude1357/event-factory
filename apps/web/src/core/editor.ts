import { createSession, type PackSource, type RenderFrame, type Scenario, type Session } from "@event-factory/engine"
import { useCallback, useMemo, useRef, useState } from "react"
import { loadDraft, previewPack, prove, saveDraft, startDraft, validate, type Draft, type DraftIssue, type LayerId, type Proof, type Validation } from "./draft"
import { scenarioLiteral } from "./literal"

/** The result of the last Check, and the draft it ran on, so a later edit can mark it out of date. */
export interface CheckResult {
  readonly draft: Draft
  readonly result: Proof | DraftIssue
}

/**
 * The level editor with no markup: the draft, the layer being edited, the
 * loader's verdict on every change, the in-browser proof and the export.
 * Every change is saved to localStorage for this pack and starting level.
 */
export interface EditorController {
  readonly source: PackSource
  /** The level the draft was copied from, or null for a new one. */
  readonly from: string | null
  readonly draft: Draft
  /** Bumped by every change that did not come from a text field, so text fields re-read the draft. */
  readonly revision: number
  /** Applies a change to the latest draft. Returns whether it changed anything. */
  update(change: (draft: Draft) => Draft, fromText?: boolean): boolean
  /** Throws the draft away and starts again from the level it came from. */
  reset(): void
  readonly layer: LayerId
  setLayer(layer: LayerId): void
  readonly validation: Validation
  readonly checked: CheckResult | null
  check(): void
  readonly exported: string
  /** The layer as the engine draws it, in a session that never plays. */
  readonly preview: { readonly session: Session; readonly scenario: Scenario; readonly frame: RenderFrame } | null
}

export function useEditor(source: PackSource, from: string | null): EditorController {
  const [draft, setDraft] = useState(() => loadDraft(source, from))
  const latest = useRef(draft)
  const [revision, setRevision] = useState(0)
  const [layer, setLayer] = useState<LayerId>("map")
  const [checked, setChecked] = useState<CheckResult | null>(null)

  const commit = useCallback(
    (next: Draft, fromText: boolean) => {
      latest.current = next
      setDraft(next)
      if (!fromText) setRevision((n) => n + 1)
      saveDraft(source, from, next)
    },
    [source, from],
  )

  const update = useCallback(
    (change: (draft: Draft) => Draft, fromText = false) => {
      const next = change(latest.current)
      if (next === latest.current) return false
      commit(next, fromText)
      return true
    },
    [commit],
  )

  const reset = useCallback(() => {
    saveDraft(source, from, null)
    commit(startDraft(source, from), false)
    setLayer("map")
    setChecked(null)
  }, [source, from, commit])

  const validation = useMemo(() => validate(source, draft), [source, draft])

  const check = useCallback(() => {
    if (validation.kind !== "valid") return
    setChecked({ draft, result: prove(validation.pack, validation.scenario) })
  }, [validation, draft])

  // A layer that no longer exists, after its counterexample was removed, falls back to the map.
  const shown: LayerId = typeof layer === "number" && (draft.counterexamples?.length ?? 0) <= layer ? "map" : layer

  const preview = useMemo(() => {
    const pack = previewPack(source, draft, shown)
    const scenario = pack?.scenarios[0]
    if (!pack || !scenario) return null
    const session = createSession(pack, scenario.id)
    if (shown !== "map") session.loadSolution()
    return { session, scenario, frame: session.frame() }
  }, [source, draft, shown])

  return {
    source,
    from,
    draft,
    revision,
    update,
    reset,
    layer: shown,
    setLayer,
    validation,
    checked,
    check,
    exported: useMemo(() => scenarioLiteral(draft), [draft]),
    preview,
  }
}
