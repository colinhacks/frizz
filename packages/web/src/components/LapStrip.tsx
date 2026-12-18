import { joinSharedLap } from "../lib/sharedLap.ts"

// THE TRAVELING SEGMENT EVERY RUNNING RING DRAWS — the rail's box spinner, the project rail's ring round a
// badge and its lone ring — as a FILM STRIP the compositor can play, not a stroke the page redraws.
//
// Each of them was a bright dash (`stroke-dasharray: 11 39`, a 50-unit cycle) whose `stroke-dashoffset` ran
// 50 → 0 over 1.1s. No browser can hand a stroke-dashoffset animation to the compositor, so while anything
// ran, the main thread recalculated style and repainted every one of them on every frame. With the working
// shimmer and the home screen's ring, which had the same problem (styles.css), they held a desktop pane over
// a running thread at 35% busy on a production build with the CPU slowed 4× (5% with them paused), and a
// phone's thread page at 13% (2026-12-18). Moved to the compositor: 10% and 3%.
//
// So each lap is drawn ONCE, as a strip of LAP_FRAMES frames side by side — frame k is the segment where the
// dash stood at k/LAP_FRAMES of the lap — and the strip slides under a one-frame window by whole frames
// (styles.css `.frizz-box-spinner-lap`: `transform`, `steps(LAP_FRAMES)`). A transform is the compositor's
// to run, on Chrome and on Safari, so the page has nothing to redraw from one frame to the next. 66 frames in 1.1s is one
// per 60Hz frame, so the lap reads as continuous where the old one was; on a 120Hz screen each frame is
// shown twice, a step of 0.76 units of the 50-unit lap at the spinner's 15px.
//
// Every strip laps in step with every other on the page, whenever it mounted (lib/sharedLap.ts).
//
// The strip is one <path>: every frame's segment computed here as an arc-length span of the rounded rect
// (lapSegment), not 66 dashed copies of the shape, so a spinner adds two nodes to the page and not 132.

/** Frames in one lap. styles.css `.frizz-box-spinner-lap` steps through exactly this many (lapStrip.test.ts). */
export const LAP_FRAMES = 66
/** The dash, in units of the 50-unit lap (`pathLength="50"`): `stroke-dasharray: 11 39`. */
const LAP_UNITS = 50
const DASH_UNITS = 11

/**
 * A rounded rect with one corner radius, in its viewBox's units: the box spinner's square, the rail badge's
 * pill (r = half its height) and a circle (a square with r = half its side). Every lap starts where a
 * `<rect>`'s path does, at the top edge's left end: twelve o'clock on a circle.
 */
export type LapShape = { x: number; y: number; width: number; height: number; r: number }

type Piece = { length: number; at: (d: number) => [number, number]; arc: boolean }

/** The shape's outline, clockwise from (x + r, y), as SVG 2 traces a `<rect>`. */
function pieces({ x, y, width: w, height: h, r }: LapShape): Piece[] {
  const line = (x0: number, y0: number, x1: number, y1: number): Piece => {
    const length = Math.hypot(x1 - x0, y1 - y0)
    return { length, arc: false, at: (d) => [x0 + ((x1 - x0) * d) / (length || 1), y0 + ((y1 - y0) * d) / (length || 1)] }
  }
  const arc = (cx: number, cy: number, from: number): Piece => ({
    length: (Math.PI / 2) * r,
    arc: true,
    at: (d) => {
      const angle = from + d / r
      return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)]
    },
  })
  const q = Math.PI / 2
  return [
    line(x + r, y, x + w - r, y),
    arc(x + w - r, y + r, -q),
    line(x + w, y + r, x + w, y + h - r),
    arc(x + w - r, y + h - r, 0),
    line(x + w - r, y + h, x + r, y + h),
    arc(x + r, y + h - r, q),
    line(x, y + h - r, x, y + r),
    arc(x + r, y + r, 2 * q),
  ]
}

const num = (n: number) => String(Math.round(n * 1000) / 1000)

/**
 * The path of the dash that starts `from` lap units along the shape (wrapping past the end, as a dash does
 * on a closed shape), offset `dx` to the right. Lines stay lines and corners stay arcs, so the browser draws
 * the same curve, caps and all, that it drew for the dashed shape.
 */
export function lapSegment(shape: LapShape, from: number, dx = 0): string {
  const parts = pieces(shape)
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const scale = total / LAP_UNITS
  let start = (((from % LAP_UNITS) + LAP_UNITS) % LAP_UNITS) * scale
  let left = DASH_UNITS * scale
  let i = 0
  while (start >= parts[i].length && i < parts.length - 1) start -= parts[i++].length
  const point = ([px, py]: [number, number]) => `${num(px + dx)} ${num(py)}`
  let d = `M${point(parts[i].at(start))}`
  while (left > 1e-9) {
    const piece = parts[i % parts.length]
    const take = Math.min(left, piece.length - start)
    if (take > 1e-9) d += piece.arc ? `A${num(shape.r)} ${num(shape.r)} 0 0 1 ${point(piece.at(start + take))}` : `L${point(piece.at(start + take))}`
    left -= take
    start = 0
    i++
  }
  return d
}

const strips = new Map<string, string>()

/** Every frame of one lap, frame k `k * frameWidth` to the right of frame 0, as one path. Computed once per shape. */
export function lapStripPath(shape: LapShape, frameWidth: number): string {
  const key = `${shape.x} ${shape.y} ${shape.width} ${shape.height} ${shape.r} ${frameWidth}`
  let d = strips.get(key)
  if (d === undefined) {
    d = ""
    for (let k = 0; k < LAP_FRAMES; k++) d += lapSegment(shape, (k * LAP_UNITS) / LAP_FRAMES, k * frameWidth)
    strips.set(key, d)
  }
  return d
}

/**
 * The segment of a running ring, as a strip sliding under its box. The parent is the window: positioned,
 * `overflow: hidden`, `width` × `height` CSS px, and it (or an ancestor) carries `pauseWhileOffscreen`, so a
 * strip out of view holds still (styles.css `[data-offscreen] .frizz-box-spinner-lap`). `viewWidth` ×
 * `viewHeight` is the box's viewBox, the coordinates `shape` is drawn in.
 */
export function LapStrip({ width, height, viewWidth, viewHeight, shape, strokeWidth, className = "" }: {
  width: number
  height: number
  viewWidth: number
  viewHeight: number
  shape: LapShape
  strokeWidth: number
  /** The segment's color, as a text color class (it strokes in `currentColor`). */
  className?: string
}) {
  return (
    <svg
      ref={joinSharedLap}
      aria-hidden
      width={width * LAP_FRAMES}
      height={height}
      viewBox={`0 0 ${viewWidth * LAP_FRAMES} ${viewHeight}`}
      className={`frizz-box-spinner-lap absolute left-0 top-0 block max-w-none ${className}`}
    >
      <path d={lapStripPath(shape, viewWidth)} fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    </svg>
  )
}
