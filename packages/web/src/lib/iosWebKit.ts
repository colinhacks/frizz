// WHETHER THE TRANSCRIPT'S VIRTUALIZER TAKES ITS iOS PATH. TanStack Virtual (virtual-core's
// `isIOSWebKit`) saves up the scroll corrections it would make during a scroll on an iPhone or iPad,
// because Safari runs a flick's glide itself and drops a scroll position the page writes during it. What
// the transcript does about that (ChatView, "THE ROWS ABOVE, MEASURED BEFORE THE READER REACHES THEM")
// has to agree with the library on which browsers those are, so this is its test, word for word: an
// iPhone, iPod or iPad by name, or an iPad that calls itself a Mac and has a touch screen.
let cached: boolean | undefined

export function isIOSWebKit(): boolean {
  if (cached !== undefined) return cached
  if (typeof navigator === "undefined") return (cached = false)
  if (/iP(hone|od|ad)/.test(navigator.userAgent)) return (cached = true)
  return (cached = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 0)
}

/** The virtualizer members the library keeps private, which the hook below reads and writes exactly as the
 *  library's own `_flushIosDeferredIfReady` does. Pinned to @tanstack/virtual-core 3.17 (iosWebKit.test.ts
 *  fails if a newer one renames them). */
interface HeldCorrections {
  _iosDeferredAdjustment: number
  scrollAdjustments: number
  getScrollOffset(): number
  getMaxScrollOffset(): number
  getVirtualDistanceFromEnd(): number
  _scrollToOffset(offset: number, options: { adjustments?: number; behavior?: ScrollBehavior }): void
}

// A CORRECTION THE LIBRARY HOLDS BACK IS WRITTEN AT ONCE, UNLESS SOMETHING THE PAGE MUST NOT INTERRUPT IS
// MOVING THE SCROLL (ChatView, THE PAGE'S OWN SCROLL HOLDS NOTHING BACK): the reader's finger or its glide, which
// Safari drops a write during, or a smooth jump the page asked for, which an instant write cuts short
// (lib/smoothScroll). `holdBack()` says which. Every path that holds a correction back adds it to
// `_iosDeferredAdjustment` (a resized row, and the end anchor in `_willUpdate`), so the hook sits on that
// counter: when something is added and nothing holds it, the sum is written there and then, as the library's
// flush would write it 150ms later, with the flush's two guards. An offset out of range keeps it waiting.
// A pull up at the very bottom is dropped, but only once the batch it came in has measured: a row above
// shrinking and a row on screen growing in one batch leave room for the pull, and the bottom the library
// reads (the DOM's scrollHeight) is a render behind until then, so it is judged on the virtualizer's own
// sizes after the batch. Returns the unhook, which puts the plain field back with whatever is still held, so
// an effect's cleanup and a new `holdBack` both take.
export function applyHeldCorrectionsUnlessReaderScrolls(virtualizer: object, holdBack: () => boolean): () => void {
  const library = virtualizer as unknown as HeldCorrections
  let held = library._iosDeferredAdjustment ?? 0
  let judging = false
  let hooked = true
  const write = (afterBatch: boolean) => {
    if (!hooked || held === 0 || holdBack()) return
    const offset = library.getScrollOffset()
    const max = library.getMaxScrollOffset()
    if (offset < 0 || offset > max) return
    if (held < 0 && (afterBatch ? library.getVirtualDistanceFromEnd() <= 1 : offset >= max - 1)) {
      if (afterBatch) held = 0
      else if (!judging) {
        judging = true
        queueMicrotask(() => {
          judging = false
          write(true)
        })
      }
      return
    }
    const delta = held
    held = 0
    library._scrollToOffset(offset, { adjustments: (library.scrollAdjustments += delta), behavior: undefined })
  }
  Object.defineProperty(library, "_iosDeferredAdjustment", {
    configurable: true,
    enumerable: true,
    get: () => held,
    set: (value: number) => {
      held = value
      write(false)
    },
  })
  return () => {
    hooked = false
    delete (library as Partial<HeldCorrections>)._iosDeferredAdjustment
    library._iosDeferredAdjustment = held
  }
}
