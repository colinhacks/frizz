import { useCallback, useLayoutEffect, useState, type RefObject } from "react"
import { localImageUrl } from "./markdownTargets.ts"

// HOW WIDE A TRANSCRIPT PICTURE IS ASKED FOR, in device pixels (lib/markdownTargets localImageUrl `width`).
//
// A framed picture (ImageFrame's FRAMED_IMAGE) is `w-auto`, capped at its frame: its box comes from the
// picture, so it cannot take a `srcset` (localImageSrcSet says why). It asks for ONE width instead, the
// frame's content width at this screen's density: the most it can ever be drawn at. A copy that wide is
// as sharp as the original wherever the cap binds, and a file narrower than that is served as itself, so
// the picture lays out exactly as the original did.

/** Device pixels across `cssWidth` CSS px on this screen. */
export function devicePixels(cssWidth: number): number {
  return Math.ceil(cssWidth * (typeof window === "undefined" ? 1 : window.devicePixelRatio || 1))
}

/**
 * The widest a picture drawn in Markdown can be, for prose rendered to an HTML string (lib/markdown.ts),
 * where there is no element to measure yet: the window's width. A surface that mounts the string through
 * LinkedHtml narrows it to the picture's own frame before anything is fetched (useMarkdownPictureWidths);
 * one that does not still asks for a copy no wider than the screen.
 */
export function viewportPictureWidth(): number | undefined {
  return typeof window === "undefined" || !window.innerWidth ? undefined : devicePixels(window.innerWidth)
}

/**
 * A framed picture's width to ask for, read off the element its `<img>` sits in (the mat) before the first
 * paint, and kept current while it grows: a rotated phone or a widened pane asks for a wider copy. It never
 * shrinks, since the wider copy is already in hand. Undefined until the frame has a width, and the caller
 * leaves `src` unset until then, so nothing is fetched at the wrong size first.
 */
export function useFramedPictureWidth(): [(img: HTMLImageElement | null) => void, number | undefined] {
  const [frame, setFrame] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState<number | undefined>(undefined)
  const ref = useCallback((img: HTMLImageElement | null) => setFrame(img?.parentElement ?? null), [])
  useLayoutEffect(() => {
    if (!frame) return
    const read = () => {
      const style = getComputedStyle(frame)
      const content = frame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      if (content > 0) setWidth((held) => Math.max(held ?? 0, devicePixels(content)))
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [frame])
  return [ref, width]
}

/**
 * The Markdown pictures in `ref`'s HTML, each asked for at its own frame's width rather than the window's
 * (viewportPictureWidth), and asked for again when that frame GROWS: a widened pane, a rotated phone.
 *
 * The first pass runs in the same task that set the HTML, before the browser starts the fetch the `src` it
 * was parsed with queued, so the window-wide URL is never requested (checked 2026-12-04 on a phone-sized
 * page: only the narrowed copy was fetched). It only ever narrows, so a re-run asks for nothing new. After
 * it, a frame's growth asks for the wider copy it now needs, or the original once that is past the widest
 * copy, and a frame that shrinks asks for nothing: the wider copy is already in hand. As
 * useFramedPictureWidth does for a picture drawn from a path.
 */
export function useMarkdownPictureWidths(ref: RefObject<HTMLElement | null>, html: string): void {
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    const pictures = [...root.querySelectorAll<HTMLImageElement>('img[data-local-image="true"][data-local-path]')]
      .filter((img) => img.parentElement)
    for (const img of pictures) {
      const wanted = wantedUrl(img)
      if (wanted && wanted.width < askedWidth(img.getAttribute("src"))) img.setAttribute("src", wanted.url)
    }
    if (!pictures.length || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        for (const img of pictures) {
          if (img.parentElement !== target) continue
          const wanted = wantedUrl(img)
          if (wanted && wanted.width > askedWidth(img.getAttribute("src"))) img.setAttribute("src", wanted.url)
        }
      }
    })
    for (const frame of new Set(pictures.map((img) => img.parentElement!))) observer.observe(frame)
    return () => observer.disconnect()
  }, [ref, html])
}

/** The URL for `img` at its frame's content width now, with the width it names (Infinity: the original). */
function wantedUrl(img: HTMLImageElement): { url: string; width: number } | undefined {
  const frame = img.parentElement
  if (!frame) return undefined
  const style = getComputedStyle(frame)
  const content = frame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  if (!(content > 0)) return undefined
  const url = localImageUrl(img.dataset.localPath!, { project: img.dataset.localProject, width: devicePixels(content) })
  return { url, width: askedWidth(url) }
}

/** The width a `/local-image` URL asks for; Infinity for the original, which has no `w`. */
function askedWidth(url: string | null): number {
  return Number(new URLSearchParams(url?.split("?")[1] ?? "").get("w")) || Infinity
}
