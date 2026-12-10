import type { Pack } from "@event-factory/engine"
import { Board, type Insets } from "../core/board"
import type { EditorController } from "../core/editor"
import { Icon } from "../core/icon"
import { usePaintBoard, type PaintBoard } from "../core/paint-board"
import { useWide } from "./level"
import { paint, paintIcon } from "./paint"

const key = "toy-key font-display font-semibold"
const boardInsets: Insets = { top: 14, right: 14, bottom: 16, left: 14 }
const arrows = { north: "↑", east: "→", south: "↓", west: "←" } as const

/** Paint on the board: the game's own canvas shows the layer, and a click or drag paints the picked piece onto it. */
export function PaintEditor({ editor, pack }: { readonly editor: EditorController; readonly pack: Pack }) {
  const board = usePaintBoard(editor, pack)
  const wide = useWide()
  const scenario = editor.preview?.scenario
  return (
    <>
      <div
        className="toy-board relative min-h-[140px] overflow-hidden lg:min-h-0 lg:flex-1"
        style={wide || !scenario ? undefined : { aspectRatio: `${scenario.width + 1.1} / ${scenario.height + 1.2}`, maxHeight: "45dvh" }}
      >
        {board ? <Board level={board} paint={paint} insets={boardInsets} maxCell={wide ? 96 : 64} /> : <p className="p-4 text-sm text-dim">Set a width and height to draw the map.</p>}
        {board?.toast && (
          <p key={board.toast.id} role="status" className="ef-rise toy-plastic pointer-events-none absolute left-1/2 top-2 z-10 max-w-[90%] -translate-x-1/2 bg-[#ffe873] px-3 py-1 text-center text-sm font-semibold" style={{ borderRadius: 12 }}>
            {board.toast.text}
          </p>
        )}
      </div>
      {board && <Tray board={board} />}
    </>
  )
}

/** Every piece the layer can take, then rotate. A tile shows exactly what lands on the board. */
function Tray({ board }: { readonly board: PaintBoard }) {
  const tile = "relative flex h-[5.2rem] w-[4.6rem] shrink-0 flex-col items-center px-1 pb-1 pt-1.5"
  return (
    <div className="toy-plastic flex min-w-0 flex-wrap gap-x-1.5 gap-y-2.5 bg-[#3d5a80] p-2 pb-3 lg:flex-nowrap lg:overflow-x-auto" style={{ borderRadius: 16 }} role="group" aria-label="Pieces">
      {board.pieces.map((item) => (
        <button key={item.key} type="button" aria-pressed={board.piece.key === item.key} onClick={() => board.pick(item.key)} className={`${key} ${tile} ${board.piece.key === item.key ? "bg-[#ffd60a]" : "bg-panel"} text-ink`} title={item.title}>
          <Icon draw={paintIcon} what={item.icon} size={42} />
          <span className="mt-0.5 line-clamp-2 max-w-full text-center text-[0.68rem] font-semibold leading-[1.1] [overflow-wrap:anywhere]">{item.title}</span>
        </button>
      ))}
      <button type="button" onClick={() => board.rotate(1)} className={`${key} ${tile} bg-panel text-ink`} title="Rotate (R)" aria-label={`Rotate, facing ${board.facing}`}>
        <kbd className="absolute left-1 top-0.5 font-mono text-[0.65rem] font-bold text-faint">R</kbd>
        <span className="grid size-[42px] place-items-center font-display text-3xl font-bold">{arrows[board.facing]}</span>
        <span className="mt-0.5 text-[0.7rem] font-semibold leading-tight">Rotate</span>
      </button>
    </div>
  )
}
