import { useEffect, useState } from "react"
import { Still } from "../core/board"
import { layerOf, withLayer } from "../core/draft"
import type { EditorController } from "../core/editor"
import { legendText, parseLegend } from "../core/legend-text"
import { paint } from "./paint"

const area = "w-full rounded-lg border-2 border-ink bg-white/85 p-2 font-mono text-sm leading-tight text-ink"

/**
 * Text first: the layer's rows and legend in text areas, as the pack file
 * writes them, with the engine's picture of the result beside them.
 */
export function TextEditor({ editor }: { readonly editor: EditorController }) {
  const { draft, layer, update, revision, preview } = editor
  const current = layerOf(draft, layer)
  const [rows, setRows] = useState("")
  const [legend, setLegend] = useState("")
  const [errors, setErrors] = useState<readonly string[]>([])

  // Re-read the layer when it switches or something other than these fields changed it.
  useEffect(() => {
    const now = layerOf(editor.draft, layer)
    setRows(now?.map.join("\n") ?? "")
    setLegend(now ? legendText(now.legend) : "")
    setErrors([])
  }, [layer, revision])

  if (!current) return null
  const write = (nextRows: string, nextLegend: string) => {
    const parsed = parseLegend(nextLegend)
    setErrors(parsed.errors)
    update((d) => withLayer(d, layer, { map: nextRows.split("\n"), legend: parsed.legend }), true)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 lg:flex-row">
      <div className="toy-board relative h-56 shrink-0 overflow-hidden lg:h-auto lg:min-h-0 lg:flex-1 lg:order-2">
        {preview ? <Still frame={preview.frame} paint={paint} pad={14} className="block size-full" /> : <p className="p-4 text-sm text-dim">Nothing to draw yet.</p>}
      </div>
      <div className="toy-plastic flex min-w-0 flex-col gap-2 bg-panel p-2.5 lg:w-[22rem] lg:overflow-y-auto" style={{ borderRadius: 16 }}>
        <label className="block font-display text-sm font-semibold">
          Rows
          <span className="block text-xs font-normal text-dim">
            <code>.</code> floor, <code>#</code> wall, <code>&gt; &lt; ^ v</code> belts, any other character from the legend.{layer !== "map" && " Here a dot keeps the map's cell."}
          </span>
          <textarea
            aria-label="Rows"
            spellCheck={false}
            wrap="off"
            className={`${area} min-h-32`}
            rows={Math.max(4, rows.split("\n").length + 1)}
            value={rows}
            onChange={(e) => {
              setRows(e.target.value)
              write(e.target.value, legend)
            }}
          />
        </label>
        <label className="block font-display text-sm font-semibold">
          Legend
          <span className="block text-xs font-normal text-dim">
            One per line: character, kind, facing, and <code>movable</code> if the player may move it. <code>P PaymentService east</code>
          </span>
          <textarea
            aria-label="Legend"
            spellCheck={false}
            wrap="off"
            className={`${area} min-h-20`}
            rows={Math.max(3, legend.split("\n").length + 1)}
            value={legend}
            onChange={(e) => {
              setLegend(e.target.value)
              write(rows, e.target.value)
            }}
          />
        </label>
        {errors.length > 0 && (
          <ul className="space-y-0.5 text-xs text-alarm">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
