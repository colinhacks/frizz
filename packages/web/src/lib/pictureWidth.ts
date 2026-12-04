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
 * (viewportPictureWidth). It runs in the same task that set the HTML, before the browser starts the fetch
 * the `src` it was parsed with queued, so the window-wide URL is never requested (checked 2026-12-04 on a
 * phone-sized page: only the narrowed copy was fetched). Only ever narrowed — a URL already as narrow is
 * left alone, so a re-run asks for nothing new.
 */
export function useMarkdownPictureWidths(ref: RefObject<HTMLElement | null>, html: string): void {
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    for (const img of root.querySelectorAll<HTMLImageElement>('img[data-local-image="true"][data-local-path]')) {
      const frame = img.parentElement
      if (!frame) continue
      const style = getComputedStyle(frame)
      const content = frame.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      if (!(content > 0)) continue
      const narrowed = localImageUrl(img.dataset.localPath!, { project: img.dataset.localProject, width: devicePixels(content) })
      const held = Number(new URLSearchParams(img.getAttribute("src")?.split("?")[1] ?? "").get("w")) || Infinity
      const wanted = Number(new URLSearchParams(narrowed.split("?")[1]).get("w")) || Infinity
      if (wanted < held) img.setAttribute("src", narrowed)
    }
  }, [ref, html])
}
