import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { flushSync } from "react-dom"
import { isPageScrollLocked } from "./pageScrollLock.ts"

// A LONG LIST DRAWS IN FULL ONLY THE ROWS NEAR THE SCREEN (2026-12-22).
//
// Opening anything over the phone's board changes styles the whole page inherits: a modal's
// `pointer-events: none` on <body>, its scroll lock's stylesheet, the page pinned under Settings. The browser
// then works out the style of every element again before the layer's first frame, so a sheet took longer to
// start the more rows the list under it held. A phone row is about 30 elements, and a Done list read down to
// its end holds hundreds: Settings started to move 0.11s after the tap over 18 rows and 0.55s after it over
// 860 (iOS 27.2 simulator). `content-visibility: auto` does not help, since Safari styles what it skips.
//
// So a row away from the screen is a plain link with its words, at its own height, and it is drawn in full as it
// comes within NEAR_PX. Its words stay in the page because find in page and a screen reader read them there. The row's own element always stands, which is what the list's motion, its order and the page's
// height are read from (MobileBoard ThreadRows).

/** How far off the screen a row is drawn: over a screen of a tall phone each way, so a flick meets drawn rows. */
const NEAR_PX = 1200

type Watched = { set: (near: boolean) => void; measure: (el: Element) => void }

const watched = new WeakMap<Element, Watched>()
let observer: IntersectionObserver | null = null
// Rows that went out of reach and could not be undrawn then. The observer says so once, so they are looked at
// again whenever it next speaks: a row that had the focus as it left would otherwise be drawn for good.
const lingering = new Set<Element>()

function isNear(el: Element): boolean {
  const { top, bottom } = el.getBoundingClientRect()
  return bottom > -NEAR_PX && top < window.innerHeight + NEAR_PX
}

function watch(el: Element, row: Watched): () => void {
  observer ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) {
        lingering.delete(target)
        watched.get(target)?.set(true)
      } else lingering.add(target)
    }
    // Under a layer the page is pinned and clipped to the screen, so every row past its edge reads as gone.
    // It is not: undrawing them would cost the layer its first frames, and closing it would draw them again.
    if (isPageScrollLocked()) return
    for (const el of lingering) {
      if (el.contains(document.activeElement)) continue // undrawing it would drop the focus
      lingering.delete(el)
      const row = watched.get(el)
      if (!row || isNear(el)) continue
      row.measure(el)
      row.set(false)
    }
  }, { rootMargin: `${NEAR_PX}px 0px` })
  watched.set(el, row)
  observer.observe(el)
  return () => {
    watched.delete(el)
    lingering.delete(el)
    observer?.unobserve(el)
  }
}

// The observer first reports a frame after a row is mounted. A list mounted already scrolled (Back to it) would
// paint that frame empty, so what is near is drawn before it, for every row mounted in this commit at once.
const mounting = new Map<Element, Watched>()
function drawBeforePaint(el: Element, row: Watched): void {
  if (mounting.size === 0) {
    requestAnimationFrame(() => {
      const near = [...mounting].filter(([el]) => isNear(el))
      mounting.clear()
      if (near.length > 0) flushSync(() => near.forEach(([, row]) => row.set(true)))
    })
  }
  mounting.set(el, row)
}

/**
 * Whether the element is near enough to the screen to draw what is in it, and the height its content last had,
 * to stand in for it when it is not: undefined until it has been drawn once. `start` is the answer for the first
 * render, before anything can be measured.
 */
export function useNearScreen(ref: RefObject<HTMLElement | null>, start: boolean): { near: boolean; height: number | undefined } {
  const [near, setNear] = useState(start)
  const shown = useRef(near)
  shown.current = near
  const height = useRef<number | undefined>(undefined)
  // The far row's link gives way to the row's own, which takes over the focus a keyboard or a screen reader left on it.
  const focused = useRef(false)
  const measure = useCallback((el: Element) => {
    // Only content that was drawn: an element never near holds its stand-in, whose height is no news, and
    // taking it would hand the stand-in a new height on the list's next render, every one of them at once.
    if (!shown.current) return
    // The content's own height, never the element's: a row still folding open is not as tall as it will be.
    const content = el.firstElementChild
    const drawn = content?.getBoundingClientRect().height
    if (drawn) height.current = drawn
  }, [])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true)
      return
    }
    const row = {
      set: (near: boolean) => {
        focused.current = near && el.contains(document.activeElement)
        setNear(near)
      },
      measure,
    }
    if (!start) drawBeforePaint(el, row)
    const stop = watch(el, row)
    return () => {
      stop()
      mounting.delete(el)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `start` is the first render's alone
  }, [ref, measure])
  useLayoutEffect(() => {
    if (focused.current) ref.current?.querySelector<HTMLElement>("a[href]")?.focus({ preventScroll: true })
    focused.current = false
  }, [near, ref])
  return { near, height: height.current }
}
