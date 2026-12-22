import { LAYER } from "./layers.ts"

// SAFARI'S OWN STRIPS FOLLOW A THEME SWITCH MADE UNDER A FULL-SCREEN LAYER (2026-12-23).
//
// iOS Safari paints the page's color behind its status bar and its toolbar, and it reads that color off the
// fixed elements at the screen's top and bottom, not off `theme-color` or the body. When the fixed element
// there is as big as the screen, it reads nothing and keeps the color it had (WebKit, LocalFrameView
// fixedContainerEdges, `preferExistingColor`), so that a modal does not recolor the browser. A phone's thread,
// Settings and search are all such layers: switch the theme with one open, by hand or by iOS at sunset, and
// a dark page sat between two white strips until the layer closed.
//
// An element that is not screen-sized is read again, so each switch shows Safari one at each edge, in the new
// color, for the frames it takes to look. Once they go, the layer is back on top and the color they left is the
// one it keeps. `filter` keeps them invisible, in every browser; hidden with `opacity: 0` or `visibility`, Safari
// would not read them either. No test here can run Safari: check a change on a phone or an iOS simulator, with a
// thread open.

/** WebKit ignores a box 10px thick or less. */
const THICKNESS_PX = 16

let cleanUp: (() => void) | undefined

export function recolorBrowserEdges(color: string): void {
  if (typeof document === "undefined" || !document.body || typeof requestAnimationFrame !== "function") return
  cleanUp?.()
  const strips = (["top", "bottom"] as const).map((edge) => {
    const strip = document.createElement("div")
    strip.setAttribute("aria-hidden", "true")
    Object.assign(strip.style, {
      position: "fixed",
      left: "0",
      right: "0",
      [edge]: "0",
      height: `${THICKNESS_PX}px`,
      background: color,
      filter: "opacity(0)",
      pointerEvents: "none",
      // Over every layer there is: Safari reads the topmost element at the edge.
      zIndex: LAYER.pageStopped,
    })
    return strip
  })
  document.body.append(...strips)
  // Two frames: one that draws them, and the commit Safari looks in. A hidden page has no frames, so a switch
  // iOS makes in the background is read when the page is next on screen.
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => cleanUp?.())
  })
  cleanUp = () => {
    cancelAnimationFrame(frame)
    for (const strip of strips) strip.remove()
    cleanUp = undefined
  }
}
