import type { BuildingShape } from "@event-factory/engine"
import { angles, opposite, vectors, type Building, type BuildingLink, type Facing } from "../core/geometry"
import type { Look } from "../core/level"
import { shapeIndex, token } from "./belts"
import { arrowHead, bad, display, ink, line, ok, rubber, shade, shadow, toyColor, warn, white } from "./draw"

/** A wall: a wooden building block with grain on its face. */
export function woodBlock(ctx: CanvasRenderingContext2D, c: number) {
  const s = c * 0.9
  const d = Math.max(2, Math.round(c * 0.1))
  const lw = Math.max(1.5, c * 0.035)
  const path = () => {
    ctx.beginPath()
    ctx.roundRect(-s / 2, -s / 2, s, s, c * 0.1)
  }
  extrude(ctx, path, d, lw, "#9a7550", "#c9a171")
  ctx.save()
  ctx.translate(0, -d / 2)
  path()
  ctx.clip()
  ctx.strokeStyle = "#b58b5c"
  ctx.lineWidth = Math.max(1, c * 0.022)
  ctx.beginPath()
  for (let k = -2; k <= 2; k++) {
    const y = k * s * 0.18
    ctx.moveTo(-s / 2, y)
    ctx.bezierCurveTo(-s * 0.15, y - s * 0.07, s * 0.15, y + s * 0.07, s / 2, y)
  }
  ctx.stroke()
  ctx.restore()
}

/**
 * Draws a block: a hard shadow, a side face `d` pixels deep and a top face, all
 * outlined in ink. `path` traces the silhouette centered on the origin; the top
 * face ends up centered on (0, -d/2) so the block as a whole sits on the cell.
 */
function extrude(ctx: CanvasRenderingContext2D, path: () => void, d: number, lw: number, sideColor: string, topColor: string) {
  ctx.save()
  ctx.translate(d * 0.7, d * 1.3)
  path()
  ctx.fillStyle = shadow
  ctx.fill()
  ctx.restore()

  ctx.strokeStyle = ink
  for (let i = d; i >= 0; i--) {
    ctx.save()
    ctx.translate(0, i - d / 2)
    path()
    ctx.lineWidth = lw * 2
    ctx.stroke()
    ctx.fillStyle = i === 0 ? topColor : sideColor
    ctx.fill()
    ctx.restore()
  }
}

/** A building's silhouette, centered on the origin. Each shape reads differently before color or glyph. */
export function silhouette(ctx: CanvasRenderingContext2D, shape: BuildingShape, s: number) {
  ctx.beginPath()
  switch (shape) {
    case "producer":
      ctx.arc(0, 0, s * 0.5, 0, Math.PI * 2)
      return
    case "queue":
      ctx.roundRect(-s / 2, -s * 0.42, s, s * 0.84, s * 0.12)
      return
    case "partitioned": {
      // A queue with its corners cut off, so it reads apart from a plain queue before color.
      const w = s / 2
      const h = s * 0.44
      const k = s * 0.16
      poly(ctx, [
        [-w + k, -h],
        [w - k, -h],
        [w, -h + k],
        [w, h - k],
        [w - k, h],
        [-w + k, h],
        [-w, h - k],
        [-w, -h + k],
      ])
      return
    }
    case "topic":
      poly(ctx, [0, 1, 2, 3, 4, 5].map((k) => [Math.cos((k * Math.PI) / 3) * s * 0.55, Math.sin((k * Math.PI) / 3) * s * 0.55] as const))
      return
    case "handler":
      ctx.roundRect(-s / 2, -s / 2, s, s, s * 0.2)
      return
    case "router":
      poly(ctx, [
        [0, -s * 0.58],
        [s * 0.58, 0],
        [0, s * 0.58],
        [-s * 0.58, 0],
      ])
      return
    case "external":
      poly(ctx, [
        [-s / 2, s * 0.46],
        [-s / 2, -s * 0.1],
        [0, -s * 0.54],
        [s / 2, -s * 0.1],
        [s / 2, s * 0.46],
      ])
      return
    case "deadLetter":
      poly(ctx, [
        [-s * 0.52, -s * 0.44],
        [s * 0.52, -s * 0.44],
        [s * 0.38, s * 0.48],
        [-s * 0.38, s * 0.48],
      ])
      return
  }
}

export function poly(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
  ctx.closePath()
}

interface Live {
  readonly work: number | null
  readonly fill: number | null
  readonly time: number
  readonly partitions: Building["partitions"]
}

const blockSize = 0.74
const depthOf = (c: number) => Math.max(2, Math.round(c * 0.11))

/** The plastic body every building shares plus the motif that says what it does. Also the palette icon and the ghost. */
/** What a block is drawn from. A placed building and a palette entry both have it. */
type Face = Pick<Look, "shape" | "glyph" | "color">

export function block(ctx: CanvasRenderingContext2D, c: number, look: Face, state: Building["state"], live: Live | null) {
  const s = c * blockSize
  const d = depthOf(c)
  const lw = Math.max(1.5, c * 0.038)
  const color = toyColor(look)
  extrude(ctx, () => silhouette(ctx, look.shape, s), d, lw, shade(color, 0.38), color)

  ctx.save()
  ctx.translate(0, -d / 2)
  // A plastic gloss, top-left.
  ctx.save()
  silhouette(ctx, look.shape, s)
  ctx.clip()
  ctx.fillStyle = "rgba(255,255,255,0.28)"
  ctx.beginPath()
  ctx.ellipse(-s * 0.22, -s * 0.26, s * 0.24, s * 0.1, -0.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  if (state === "stalled" || state === "failing") {
    ctx.save()
    ctx.scale(1.2, 1.2)
    silhouette(ctx, look.shape, s)
    ctx.restore()
    ctx.strokeStyle = state === "failing" ? bad : warn
    ctx.lineWidth = Math.max(2, c * 0.05)
    ctx.setLineDash([c * 0.09, c * 0.06])
    ctx.stroke()
    ctx.setLineDash([])
  }

  motif(ctx, c, s, look, color, live)
  ctx.restore()
}

function motif(ctx: CanvasRenderingContext2D, c: number, s: number, look: Face, color: string, live: Live | null) {
  const lw = Math.max(1, c * 0.025)
  let stickerY = 0
  switch (look.shape) {
    case "producer": {
      ctx.strokeStyle = shade(color, 0.3)
      ctx.lineWidth = Math.max(1.5, c * 0.035)
      ctx.beginPath()
      ctx.arc(0, 0, s * 0.37, 0, Math.PI * 2)
      ctx.stroke()
      break
    }
    case "queue":
    case "topic": {
      // A window of four slots that fill white as the broker's buffer fills.
      stickerY = -s * 0.07
      const cells = 4
      const total = s * (look.shape === "topic" ? 0.5 : 0.62)
      const gap = s * 0.035
      const w = (total - gap * (cells - 1)) / cells
      const y = s * 0.24
      const full = live?.fill == null ? 0 : Math.ceil(live.fill * cells - 1e-9)
      for (let i = 0; i < cells; i++) {
        ctx.beginPath()
        ctx.roundRect(-total / 2 + i * (w + gap), y, w, s * 0.11, s * 0.03)
        ctx.fillStyle = i < full ? (live?.fill === 1 ? "#ffe066" : white) : shade(color, 0.45)
        ctx.fill()
        ctx.strokeStyle = ink
        ctx.lineWidth = lw
        ctx.stroke()
      }
      break
    }
    case "partitioned": {
      // One lane per partition (four at most). A lane fills with its share of the buffer, and its arrow points at
      // the consumer that owns it, so linking a consumer visibly swings lanes over. A lane nobody owns is hollow.
      stickerY = -s * 0.22
      const lanes = live?.partitions ?? [null, null, null].map(() => ({ owner: null, held: 0 }))
      const shown = lanes.slice(0, 4)
      const total = lanes.reduce((n, l) => n + l.held, 0)
      const w = s * 0.52
      const gap = s * 0.03
      const h = Math.min(s * 0.11, (s * 0.44 - gap * (shown.length - 1)) / shown.length)
      const top = s * 0.38 - shown.length * h - (shown.length - 1) * gap
      const x = -w / 2 - s * 0.1
      const arrow = Math.max(h * 0.9, s * 0.075)
      shown.forEach((lane, i) => {
        const y = top + i * (h + gap)
        ctx.beginPath()
        ctx.roundRect(x, y, w, h, h / 2)
        ctx.fillStyle = lane.owner === null ? "#efe6d2" : shade(color, 0.45)
        ctx.fill()
        const share = total === 0 || live?.fill == null ? 0 : (live.fill * lane.held) / total
        if (share > 0) {
          ctx.save()
          ctx.clip()
          ctx.fillStyle = live?.fill === 1 ? "#ffe066" : white
          ctx.fillRect(x, y, w * Math.min(1, share * lanes.length), h)
          ctx.restore()
        }
        ctx.strokeStyle = ink
        ctx.lineWidth = lw
        if (lane.owner === null) ctx.setLineDash([h * 0.4, h * 0.3])
        ctx.beginPath()
        ctx.roundRect(x, y, w, h, h / 2)
        ctx.stroke()
        ctx.setLineDash([])
        if (lane.owner !== null) arrowHead(ctx, x + w + arrow * 1.6, y + h / 2, angles[lane.owner], arrow, white, true)
      })
      if (lanes.length > shown.length) pill(ctx, x + w, top - h, s, `×${lanes.length}`, white, ink)
      break
    }
    case "handler": {
      // A cog that turns only while a job runs.
      const turnBy = live?.work == null ? 0 : live.time * 0.7
      gear(ctx, s * 0.34, s * 0.42, 8, turnBy, shade(color, 0.2), lw)
      break
    }
    case "router": {
      ctx.fillStyle = shade(color, 0.3)
      for (const f of ["north", "east", "south", "west"] as const) {
        ctx.beginPath()
        ctx.arc(vectors[f].x * s * 0.4, vectors[f].y * s * 0.4, s * 0.04, 0, Math.PI * 2)
        ctx.fill()
      }
      break
    }
    case "external": {
      // An awning across the roof, and a door that fills as the effect is applied.
      ctx.save()
      silhouette(ctx, look.shape, s)
      ctx.clip()
      ctx.fillStyle = "rgba(255,255,255,0.85)"
      for (let x = -s; x < s; x += s * 0.2) {
        ctx.beginPath()
        ctx.moveTo(x, -s * 0.6)
        ctx.lineTo(x + s * 0.1, -s * 0.6)
        ctx.lineTo(x + s * 0.1, -s * 0.12)
        ctx.lineTo(x, -s * 0.12)
        ctx.fill()
      }
      ctx.restore()
      ctx.strokeStyle = ink
      ctx.lineWidth = lw
      ctx.beginPath()
      ctx.moveTo(-s / 2, -s * 0.1)
      ctx.lineTo(s / 2, -s * 0.1)
      ctx.stroke()
      stickerY = s * 0.12
      if (live?.work != null) progressBar(ctx, -s * 0.3, s * 0.34, s * 0.6, s * 0.08, live.work, lw)
      break
    }
    case "deadLetter": {
      ctx.save()
      silhouette(ctx, look.shape, s)
      ctx.clip()
      ctx.fillStyle = "#ffd43b"
      ctx.fillRect(-s, -s * 0.5, s * 2, s * 0.2)
      ctx.strokeStyle = ink
      ctx.lineWidth = s * 0.07
      ctx.beginPath()
      for (let x = -s; x < s; x += s * 0.18) line(ctx, x, -s * 0.3, x + s * 0.2, -s * 0.5)
      ctx.stroke()
      ctx.lineWidth = lw
      ctx.beginPath()
      line(ctx, -s, -s * 0.3, s, -s * 0.3)
      ctx.stroke()
      ctx.restore()
      stickerY = s * 0.08
      break
    }
  }

  sticker(ctx, 0, stickerY, c * 0.165, look.glyph, lw)

  if (look.shape === "handler" && live?.work != null) {
    ctx.lineCap = "round"
    ctx.strokeStyle = ink
    ctx.lineWidth = c * 0.075
    ctx.beginPath()
    ctx.arc(0, 0, c * 0.205, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * live.work)
    ctx.stroke()
    ctx.strokeStyle = white
    ctx.lineWidth = c * 0.04
    ctx.stroke()
    ctx.lineCap = "butt"
  }
}

export function sticker(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, glyph: string, lw: number) {
  ctx.fillStyle = white
  ctx.strokeStyle = ink
  ctx.lineWidth = lw
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = ink
  ctx.font = `700 ${Math.round(r * 1.3)}px ${display}`
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.fillText(glyph, x, y + r * 0.06)
}

function gear(ctx: CanvasRenderingContext2D, inner: number, outer: number, teeth: number, rotation: number, color: string, lw: number) {
  ctx.save()
  ctx.rotate(rotation)
  ctx.beginPath()
  const step = (Math.PI * 2) / teeth
  for (let i = 0; i < teeth; i++) {
    const a = i * step
    ctx.lineTo(Math.cos(a - step * 0.3) * inner, Math.sin(a - step * 0.3) * inner)
    ctx.lineTo(Math.cos(a - step * 0.18) * outer, Math.sin(a - step * 0.18) * outer)
    ctx.lineTo(Math.cos(a + step * 0.18) * outer, Math.sin(a + step * 0.18) * outer)
    ctx.lineTo(Math.cos(a + step * 0.3) * inner, Math.sin(a + step * 0.3) * inner)
  }
  ctx.closePath()
  ctx.fillStyle = color
  ctx.fill()
  ctx.strokeStyle = ink
  ctx.lineWidth = lw
  ctx.stroke()
  ctx.restore()
}

function progressBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, share: number, lw: number) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, h / 2)
  ctx.fillStyle = "rgba(42,31,23,0.35)"
  ctx.fill()
  ctx.save()
  ctx.clip()
  ctx.fillStyle = white
  ctx.fillRect(x, y, w * share, h)
  ctx.restore()
  ctx.strokeStyle = ink
  ctx.lineWidth = lw
  ctx.stroke()
}

/** An output chute: solid with an arrow when it leads somewhere, a hollow dashed stub when it does not. */
export function tab(ctx: CanvasRenderingContext2D, c: number, facing: Facing, color: string, linked: boolean) {
  const lw = Math.max(1.5, c * 0.035)
  ctx.save()
  ctx.rotate(angles[facing])
  ctx.beginPath()
  ctx.roundRect(c * 0.22, -c * 0.14, c * 0.28, c * 0.28, c * 0.05)
  ctx.fillStyle = linked ? color : "#efe6d2"
  ctx.fill()
  ctx.strokeStyle = ink
  ctx.lineWidth = lw
  if (!linked) ctx.setLineDash([c * 0.05, c * 0.04])
  ctx.stroke()
  ctx.setLineDash([])
  if (linked) arrowHead(ctx, c * 0.43, 0, 0, c * 0.08, white)
  ctx.restore()
}

/** The input mouth on a building's back: a dark slot when a belt feeds it, an empty dashed one when nothing does. */
function mouth(ctx: CanvasRenderingContext2D, c: number, side: Facing, fed: boolean) {
  ctx.save()
  ctx.rotate(angles[side])
  ctx.beginPath()
  ctx.roundRect(c * 0.28, -c * 0.19, c * 0.2, c * 0.38, c * 0.06)
  ctx.fillStyle = fed ? rubber : "#efe6d2"
  ctx.fill()
  ctx.strokeStyle = ink
  ctx.lineWidth = Math.max(1.5, c * 0.035)
  if (!fed) ctx.setLineDash([c * 0.05, c * 0.04])
  ctx.stroke()
  ctx.setLineDash([])
  ctx.restore()
}

export function building(ctx: CanvasRenderingContext2D, c: number, link: BuildingLink, time: number) {
  const b = link.building
  const color = toyColor(b)
  if (b.shape !== "producer") mouth(ctx, c, opposite(b.facing), link.fed)
  for (const out of link.outs) tab(ctx, c, out.facing, color, out.linked)
  block(ctx, c, b, b.state, { work: b.work, fill: b.fill, time, partitions: b.partitions })

  if (b.locked) {
    const s = c * blockSize
    for (const sx of [-1, 1]) screw(ctx, sx * s * 0.36, -depthOf(c) / 2 + (b.shape === "router" ? 0 : s * 0.3), c * 0.045, Math.max(1, c * 0.025))
  }
}

/**
 * A building's status badges, centred on the building like `building`. The painter draws them after every
 * building, crate and tag, because they can reach into the cell above, where a later neighbour would hide them.
 */
export function badges(ctx: CanvasRenderingContext2D, c: number, link: BuildingLink) {
  const b = link.building
  const d = depthOf(c)
  const lw = Math.max(1, c * 0.025)
  const corner = c * blockSize * 0.46
  // Status badges sit above whatever takes the top edge, the title or a join's shelf, so neither hides them.
  const top = b.waiting.length > 0 ? shelfBottom(link, c) - shelfHeight * c - c * 0.17 : -d / 2 - corner - (titleOnTop(link) && c >= titleMinCell ? c * 0.3 : 0)
  const r = c * 0.13
  // A tag beside a timer ends left of it, however wide the smallest font makes the tag.
  const besideTimer = (x: number, text: string) => Math.min(x, corner - r - lw * 2 - pillWidth(ctx, c, text) / 2)

  let right = 0
  // An open breaker's timer is its cooldown, and its tag replaces the retry's: nothing retries until it half-opens.
  if (b.breaker?.state === "open") {
    timer(ctx, corner, top, r, lw, b.breaker.left, bad)
    pill(ctx, besideTimer(-corner * 0.8, "breaker open"), top, c, "breaker open", bad, white)
    right = 1
  } else if (b.retry) {
    // A kitchen timer: the wedge is the wait still to go. Its tag says which attempt is next.
    const text = b.breaker?.state === "halfOpen" ? "half-open" : `try ${b.retry.attempt}/${b.retry.of}`
    timer(ctx, corner, top, r, lw, b.retry.wait, warn)
    pill(ctx, besideTimer(-corner * 0.55, text), top, c, text, warn, ink)
    right = 1
  } else if (b.breaker?.state === "halfOpen") {
    pill(ctx, -corner * 0.55, top, c, "half-open", warn, ink)
    right = 1
  } else if (b.state === "failing") pill(ctx, -corner * 0.7, top, c, "!", bad, white)
  else if (b.state === "stalled") warning(ctx, -corner, top, c * 0.15, lw)

  if (b.load > 1) pill(ctx, corner, right ? -d / 2 + corner * 0.75 : top, c, String(b.load), white, ink)
}

/** A kitchen timer at `x, y`: the wedge is the share of the wait still to go. */
function timer(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, lw: number, left: number, color: string) {
  ctx.fillStyle = white
  ctx.strokeStyle = ink
  ctx.lineWidth = lw * 1.2
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.arc(x, y, r * 0.82, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left)
  ctx.closePath()
  ctx.fill()
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.stroke()
}

const shelfShown = 4
const shelfHeight = 0.4

/** Where a join's shelf bottom sits, from the building's centre: above the title when the title takes the top edge, so neither hides the other. */
const shelfBottom = (link: BuildingLink, c: number) => (titleOnTop(link) && c >= titleMinCell ? -c * 0.63 : -c * 0.4)

/**
 * A join's waiting halves, oldest first, on a tray whose bottom edge is at
 * `bottom`. The bar under each half is the share of its window still left.
 */
function shelf(ctx: CanvasRenderingContext2D, cx: number, bottom: number, waiting: Building["waiting"], c: number) {
  const step = c * 0.26
  const shown = waiting.slice(0, shelfShown)
  const more = waiting.length > shelfShown
  const w = (shown.length + (more ? 1 : 0)) * step + c * 0.06
  const h = c * shelfHeight
  const lw = Math.max(1, c * 0.022)
  const left = cx - w / 2
  ctx.fillStyle = shadow
  ctx.beginPath()
  ctx.roundRect(left + 2, bottom - h + 2, w, h, c * 0.07)
  ctx.fill()
  ctx.fillStyle = white
  ctx.strokeStyle = ink
  ctx.lineWidth = lw * 1.4
  ctx.beginPath()
  ctx.roundRect(left, bottom - h, w, h, c * 0.07)
  ctx.fill()
  ctx.stroke()
  const y = bottom - h * 0.6
  shown.forEach((half, i) => {
    const x = left + c * 0.03 + step * (i + 0.5)
    token(ctx, x, y, c * 0.72, half.color, shapeIndex(half.typeIndex))
    const bar = step * 0.72
    const by = bottom - h * 0.16
    ctx.fillStyle = "rgba(42,31,23,0.25)"
    ctx.fillRect(x - bar / 2, by - c * 0.022, bar, c * 0.044)
    ctx.fillStyle = half.left < 0.25 ? warn : ok
    ctx.fillRect(x - bar / 2, by - c * 0.022, bar * half.left, c * 0.044)
  })
  if (more) pill(ctx, left + c * 0.03 + step * (shelfShown + 0.5), y + h * 0.1, c * 0.7, `+${waiting.length - shelfShown}`, white, ink)
}

function screw(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, lw: number) {
  ctx.fillStyle = "#e6e0d4"
  ctx.strokeStyle = ink
  ctx.lineWidth = lw
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.stroke()
  ctx.beginPath()
  line(ctx, x - r * 0.6, y - r * 0.6, x + r * 0.6, y + r * 0.6)
  line(ctx, x + r * 0.6, y - r * 0.6, x - r * 0.6, y + r * 0.6)
  ctx.stroke()
}

function warning(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, lw: number) {
  ctx.beginPath()
  ctx.moveTo(x, y - r)
  ctx.lineTo(x + r * 1.1, y + r * 0.85)
  ctx.lineTo(x - r * 1.1, y + r * 0.85)
  ctx.closePath()
  ctx.fillStyle = "#ffd43b"
  ctx.fill()
  ctx.strokeStyle = ink
  ctx.lineWidth = lw * 1.4
  ctx.stroke()
  ctx.fillStyle = ink
  ctx.font = `700 ${Math.round(r * 1.25)}px ${display}`
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.fillText("!", x, y + r * 0.22)
}

const pillFont = (c: number) => Math.max(9, Math.round(c * 0.15))

/** How wide `pill` draws `text` at cell size `c`. */
function pillWidth(ctx: CanvasRenderingContext2D, c: number, text: string) {
  const size = pillFont(c)
  ctx.font = `700 ${size}px ${display}`
  return Math.max(size * 1.45, ctx.measureText(text).width + size * 0.75)
}

export function pill(ctx: CanvasRenderingContext2D, x: number, y: number, c: number, text: string, fill: string, color: string) {
  const size = pillFont(c)
  const w = pillWidth(ctx, c, text)
  ctx.fillStyle = fill
  ctx.strokeStyle = ink
  ctx.lineWidth = Math.max(1.5, c * 0.028)
  ctx.beginPath()
  ctx.roundRect(x - w / 2, y - size * 0.72, w, size * 1.44, size * 0.72)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = color
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.fillText(text, x, y + size * 0.06)
}

/** The smallest cell size that shows building titles. */
const titleMinCell = 44

/** Whether a building's title moves to its top edge because something leaves or enters from below. */
const titleOnTop = (link: BuildingLink) => link.outs.some((o) => o.facing === "south") || (link.building.shape !== "producer" && link.building.facing === "north")

/**
 * Paper labels: a building's title on its front face, and port names when a
 * machine has more than one output. The title moves to the top edge when
 * something leaves or enters from below. Side port names take the other edge,
 * and top or bottom port names sit to the left of their chute.
 */
export function tags(ctx: CanvasRenderingContext2D, link: BuildingLink, c: number) {
  const b = link.building
  const cx = (b.at.x + 0.5) * c
  const cy = (b.at.y + 0.5) * c
  const below = titleOnTop(link)
  if (c >= titleMinCell) label(ctx, cx, below ? cy - c * 0.5 : cy + c * 0.47, b.title, Math.max(10, Math.round(c * 0.145)), ink, c * 1.7)
  if (b.waiting.length > 0) shelf(ctx, cx, cy + shelfBottom(link, c), b.waiting, c)
  if (c < 30 || link.outs.filter((o) => o.port !== null).length < 2) return
  for (const out of link.outs) {
    if (out.port === null) continue
    const v = vectors[out.facing]
    const side = v.y === 0
    const px = cx + (side ? v.x * c * 0.42 : -c * 0.44)
    const py = cy + (side ? (below ? c * 0.32 : -c * 0.36) : v.y * c * 0.42)
    label(ctx, px, py, out.port, Math.max(9, Math.round(c * 0.13)), out.linked ? ink : "#8a7a66", c * 1.1)
  }
}

function label(ctx: CanvasRenderingContext2D, x: number, y: number, text: string, size: number, color: string, max: number) {
  ctx.font = `600 ${size}px ${display}`
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  // By code point, so a cut never splits an emoji or an accented letter in half.
  const chars = [...text]
  let shown = text
  for (let keep = chars.length - 1; keep >= 3 && ctx.measureText(shown).width > max; keep--) shown = `${chars.slice(0, keep).join("").trimEnd()}…`
  const w = ctx.measureText(shown).width + size * 0.9
  const h = size * 1.5
  ctx.fillStyle = shadow
  ctx.beginPath()
  ctx.roundRect(x - w / 2 + 2, y - h / 2 + 2, w, h, size * 0.3)
  ctx.fill()
  ctx.fillStyle = white
  ctx.strokeStyle = ink
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.roundRect(x - w / 2, y - h / 2, w, h, size * 0.3)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = color
  ctx.fillText(shown, x, y + size * 0.05)
}
