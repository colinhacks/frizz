// What every picture's SIZE is before its file has arrived (server image-size.ts). A transcript message
// carries `imageSizes` — the drawn [width, height] of each local picture it shows, keyed by the absolute
// path this page resolves its text to — and the thread's message list hands each one here before any of
// its rows render (ThreadSurface useThreadMessages). A ```lightbox gallery then tiles every picture at
// its real shape on its first frame, and a lone picture (BlockImage, a Markdown image, a tool's
// screenshot) reserves its box, so nothing in the message grows as the files come in.
//
// Module-level, like the gallery's own shape cache it feeds: a size is a fact about the file, on the one
// machine the server reads, and the same picture drawn in a message, a done card and the drawer is one
// entry. Bounded, because a board stays open for days over thousands of screenshots.

import { isShrunkCopy } from "./markdownTargets.ts"

export type ImageSize = readonly [width: number, height: number]

const sizes = new Map<string, ImageSize>()
const REMEMBERED = 4000

function remember(path: string, size: ImageSize) {
  const known = sizes.get(path)
  if (known && known[0] === size[0] && known[1] === size[1]) return
  sizes.delete(path)
  sizes.set(path, size)
  if (sizes.size > REMEMBERED) sizes.delete(sizes.keys().next().value!)
}

/** Take in the sizes a transcript message carries. Idempotent, so a render may call it. */
export function learnImageSizes(known: Readonly<Record<string, readonly [number, number]>> | undefined): void {
  if (!known) return
  for (const path in known) {
    const [width, height] = known[path]
    if (width > 0 && height > 0) remember(path, [width, height])
  }
}

/**
 * A picture's size as the browser decoded it from `src`: the authority, over anything the server said.
 * True when what is known changed.
 *
 * A shrunken copy (`&w=`, server/local-image-renditions.ts) decodes at the copy's size, not the file's, so
 * only its SHAPE can correct what is known: within what rounding can move its shape, the known size stands,
 * and past it the known width is kept at the copy's shape. A copy is rounded to whole pixels, and under a
 * `srcset` the browser reports its size corrected for density with the fraction dropped: up to a pixel and a
 * half each way, which is past 1% for a picture drawn under 150px tall. Taken as the file's, a copy's
 * size capped a framed picture at the copy's width (framedImageBox) on a surface wider than the one that
 * asked for it, and opened the viewer at it.
 */
export function learnLoadedImageSize(path: string, width: number, height: number, src: string): boolean {
  if (!(width > 0 && height > 0)) return false
  const known = sizes.get(path)
  if (isShrunkCopy(src)) {
    const slack = Math.max(0.01, 1.5 / width + 1.5 / height)
    if (!known || Math.abs(known[0] / known[1] / (width / height) - 1) <= slack) return false
    remember(path, [known[0], Math.round((known[0] * height) / width)])
    return true
  }
  if (known && known[0] === width && known[1] === height) return false
  remember(path, [width, height])
  return true
}

export function knownImageSize(path: string | null | undefined): ImageSize | undefined {
  return path ? sizes.get(path) : undefined
}

// The `max-h-[420px]` of FRAMED_IMAGE (components/ImageFrame.tsx), which this box has to agree with.
const FRAMED_MAX_HEIGHT = 420

/**
 * The box a FRAMED_IMAGE picture of a known size settles into once loaded — its own pixel width, never
 * wider than the mat nor taller than the cap, at its own aspect — set before it loads, so the frame is
 * already that tall. Undefined when the size is unknown: the picture is laid out on load, as before.
 *
 * The width is plain pixels, and FRAMED_IMAGE's `max-w-full` keeps it inside the mat. It was
 * `min(100%, …px)` until 2026-12-08, which reserved nothing inside the human's own message: that bubble
 * shrinks to fit what it holds, and while it measures its contents a percentage inside `min()` counts as
 * zero, so a photo attached from a phone drew 0px wide and 0px tall until its file decoded, then grew its
 * row by its whole height (228px a photo, logged by an iPhone's open-jump recorder). A `max-width`
 * percentage is left out of that measuring instead, so the bubble sizes to the picture and the mat then
 * clamps it, which in a box of definite width is the same `min()` as before.
 */
export function framedImageBox(path: string | null | undefined): { width: string; aspectRatio: string } | undefined {
  const size = knownImageSize(path)
  if (!size) return undefined
  const [width, height] = size
  const capped = (FRAMED_MAX_HEIGHT * width) / height
  return {
    width: width <= capped ? `${width}px` : `${capped.toFixed(2)}px`,
    aspectRatio: `${width} / ${height}`,
  }
}

/**
 * What every FRAMED_IMAGE `<img>` takes from its known size, in one place so the box and the wait cannot
 * part: the box (framedImageBox), and `loading`. Lazy only while that box is reserved. A picture whose box
 * is its own size, arriving as the reader scrolls up from a thread's bottom, grows its row under them, so
 * one of unknown size loads at once (see Lightbox's `lazy`, which decides the same from its tiles' shapes).
 */
export function framedImageProps(path: string | null | undefined): {
  style?: { width: string; aspectRatio: string }
  loading: "lazy" | "eager"
} {
  const style = framedImageBox(path)
  return style ? { style, loading: "lazy" } : { loading: "eager" }
}
