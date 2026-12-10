import type { Pack, RenderFrame } from "@event-factory/engine"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { BoardModel, Ghost } from "./board"
import { gridOf, layerOf, withGrid, type Draft, type LayerId } from "./draft"
import type { EditorController } from "./editor"
import { createFx } from "./fx"
import { turn, type Facing, type Point } from "./geometry"
import { cellAt, setCell, type Cell } from "./grid"
import type { IconSubject } from "./icon"
import { lookOf } from "./level"

/** What a click paints: floor erases, the rest place a wall, a belt or a building of a catalog kind. */
export type Piece = { readonly kind: "floor" } | { readonly kind: "wall" } | { readonly kind: "belt" } | { readonly kind: "building"; readonly id: string }

export interface PieceItem {
  readonly piece: Piece
  readonly key: string
  readonly title: string
  /** The tray icon: the kind's block, a belt, a wall, or the eraser. */
  readonly icon: IconSubject
}

/** The editor's board: the game's canvas, painting the current layer of the draft. */
export interface PaintBoard extends BoardModel {
  readonly pieces: readonly PieceItem[]
  readonly piece: PieceItem
  readonly facing: Facing
  pick(key: string): void
  rotate(by: 1 | -1): void
  readonly toast: { readonly text: string; readonly id: number } | null
}

const keyOf = (piece: Piece) => (piece.kind === "building" ? piece.id : `#${piece.kind}`)

const taken = "That cell is part of the map. Change it on the Map layer."

/**
 * Turns the board's clicks into edits of one layer. The map layer takes any
 * piece. An overlay places only onto the map's empty floor, as the loader
 * requires, so the board refuses the rest with a toast.
 */
export function usePaintBoard(editor: EditorController, pack: Pack): PaintBoard | null {
  const { update, layer, preview } = editor
  const [pickedKey, setPicked] = useState("#belt")
  const [facing, setFacing] = useState<Facing>("east")
  const [toast, setToast] = useState<{ readonly text: string; readonly id: number } | null>(null)
  const dirty = useRef(true)
  const hover = useRef<Point | null>(null)
  const tickLabel = useRef<HTMLElement | null>(null)
  const fx = useMemo(() => createFx(), [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 2200)
    return () => clearTimeout(timer)
  }, [toast])

  const pieces = useMemo((): readonly PieceItem[] => {
    const kinds = [...pack.kinds.values()].map((k): PieceItem => ({ piece: { kind: "building", id: k.id }, key: k.id, title: k.title, icon: lookOf(pack, k.id) ?? "belt" }))
    return [
      { piece: { kind: "floor" }, key: "#floor", title: "Erase", icon: "erase" },
      ...(layer === "map" ? [{ piece: { kind: "wall" }, key: "#wall", title: "Wall", icon: "wall" } as const] : []),
      { piece: { kind: "belt" }, key: "#belt", title: pack.belt.title, icon: "belt" },
      ...kinds,
    ]
  }, [pack, layer])
  const piece = pieces.find((p) => p.key === pickedKey) ?? pieces.find((p) => p.key === "#belt") ?? pieces[0]

  /** Whether a layer may change the cell at `at`: an overlay only on the map's empty floor. */
  const free = useCallback((draft: Draft, at: Point) => layer === "map" || cellAt(gridOf(draft), at).kind === "floor", [layer])

  const paint = useCallback(
    (at: Point, cell: (current: Cell) => Cell | null, quiet: boolean): boolean => {
      let refused = false
      let painted: Cell | null = null
      const changed = update((draft) => {
        const current = layerOf(draft, layer)
        if (!current) return draft
        if (!free(draft, at)) {
          refused = true
          return draft
        }
        const grid = gridOf(current)
        const next = cell(cellAt(grid, at))
        painted = next
        return next === null || sameCell(next, cellAt(grid, at)) ? draft : withGrid(draft, layer, setCell(grid, at, next))
      })
      dirty.current = true
      const kind = (painted as Cell | null)?.kind
      if (changed) fx.add(kind === "floor" ? "removed" : "placed", at, "", performance.now())
      else if (refused && !quiet) {
        fx.add("rejected", at, "", performance.now())
        setToast({ text: taken, id: Date.now() })
      }
      return changed
    },
    [update, layer, free, fx],
  )

  const pieceCell = (p: Piece, f: Facing): Cell =>
    p.kind === "building" ? { kind: "building", id: p.id, facing: f, locked: true } : p.kind === "belt" ? { kind: "belt", facing: f } : { kind: p.kind }

  const rotate = useCallback((by: 1 | -1) => setFacing((f) => turn(f, by)), [])
  const pick = useCallback((key: string) => setPicked(key), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null
      if (target?.closest("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key.toLowerCase() === "r") rotate(e.shiftKey ? -1 : 1)
      else if (e.key.toLowerCase() === "x") pick("#floor")
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [rotate, pick])

  if (!preview || !piece) return null

  return {
    session: preview.session,
    scenario: preview.scenario,
    fx,
    dirty,
    hover,
    tickLabel,
    tool: { facing, drag: piece.piece.kind === "belt" ? "run" : piece.piece.kind === "building" ? null : "paint" },
    selected: null,
    actions: {
      use: (at, f, quiet) => paint(at, () => pieceCell(piece.piece, f), quiet),
      rotate: (at, to) => void paint(at, (c) => (c.kind === "belt" || c.kind === "building" ? { ...c, facing: to } : null), true),
      remove: (at) => void paint(at, () => ({ kind: "floor" }), false),
      inspect: () => {},
      facingChanged: setFacing,
    },
    ghostAt: (_frame: RenderFrame, at: Point): Ghost | null => {
      const ok = free(editor.draft, at)
      const { icon } = piece
      if (typeof icon === "object") return { at, facing, ok, what: { kind: "building", look: icon } }
      return { at, facing, ok, what: { kind: icon } }
    },
    pieces,
    piece,
    facing,
    pick,
    rotate,
    toast,
  }
}

function sameCell(a: Cell, b: Cell): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === "belt" && b.kind === "belt") return a.facing === b.facing
  if (a.kind === "building" && b.kind === "building") return a.id === b.id && a.facing === b.facing && a.locked === b.locked
  if (a.kind === "unknown" && b.kind === "unknown") return a.char === b.char
  return true
}
