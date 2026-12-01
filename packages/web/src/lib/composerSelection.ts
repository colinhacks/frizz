import { useLayoutEffect, useRef, type RefObject } from "react"

// A KEPT DRAFT COMES BACK WITH ITS CARET. The New thread box keeps its words when it closes (lib/drafts.ts),
// and it came back with the caret on the FIRST character, scrolled to the top: the first focus of a
// textarea that holds no selection of its own puts the caret at 0. WebKit says so in as many words
// (HTMLTextAreaElement::updateFocusAppearance: "If this is the first focus, set a caret at the beginning
// of the text"), Chromium does the same, and every reopen mounts a new textarea. Reported on an iPhone,
// 2026-12-01: "This is strictly worse than keeping it at the end or preserving the position."
//
// So a box that names its draft's key here leaves its selection behind as it moves, and a new box on the
// same key, mounting over a kept draft, takes it back: the selection the human left, or the END of the
// text when none was kept (a draft restored after a reload, or never focused). The caret's line is then
// scrolled into view, in the textarea and in whatever scroller holds a box that grows instead.
//
// Every composer whose draft outlives its textarea had the bug, not only the New thread box: a thread's
// reply box remounts when the pane moves to another thread and back, and every box remounts on a reload
// (measured on a real stack, 2026-12-01: caret 0 both times). So Composer runs this for every box, keyed
// by its `draftKey`, and a box with no key still opens with its caret at the end of its text.
//
// It is applied on the box's first focus that is NOT a press on the text: a tap or a click puts the caret
// where it lands, and that wins. Which focus that is depends on the surface: a dialog's autofocus focuses
// during the mount (the selection is applied in the same layout pass), the phone's page may focus it
// later from script (the focus handler applies it), and the selection is also set at mount on the
// unfocused box, so a browser that restores a cached selection on focus already has the right one.
//
// In memory, beside the draft: a reload keeps the words (localStorage) and loses the caret, and the
// fallback for that is the end, which is where the human most likely was.
type Kept = { start: number; end: number; direction: "forward" | "backward" | "none" }
const kept = new Map<string, Kept>()

function remember(key: string, el: HTMLTextAreaElement): void {
  if (!el.value) {
    kept.delete(key)
    return
  }
  kept.set(key, { start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection ?? "none" })
}

/** The selection a box mounting over `value` should take: the kept one, clamped to the text, else the end. */
export function restoredSelection(key: string | undefined, value: string): Kept {
  const length = value.length
  const k = key === undefined ? undefined : kept.get(key)
  if (!k) return { start: length, end: length, direction: "none" }
  return { start: Math.min(k.start, length), end: Math.min(k.end, length), direction: k.direction }
}

/** For tests: forget every kept selection. */
export function forgetKeptSelections(): void {
  kept.clear()
}

const MIRRORED = [
  "boxSizing", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "fontFamily", "fontSize", "fontStyle", "fontWeight", "fontVariant", "fontStretch", "fontFeatureSettings", "fontVariationSettings", "fontKerning",
  "lineHeight", "letterSpacing", "wordSpacing", "textIndent", "textTransform", "tabSize", "wordBreak", "hyphens",
] as const

/**
 * Where the caret at `index` sits in `el`, from the top of its padding box, ignoring scroll: the top of its
 * line and the line's height. Measured on an invisible copy of the text laid out as the textarea lays it out.
 */
export function caretLine(el: HTMLTextAreaElement, index: number): { top: number; height: number } {
  const style = getComputedStyle(el)
  const mirror = document.createElement("div")
  for (const prop of MIRRORED) mirror.style[prop] = style[prop]
  mirror.style.position = "absolute"
  mirror.style.visibility = "hidden"
  mirror.style.top = "0"
  mirror.style.left = "-9999px"
  mirror.style.overflow = "hidden"
  mirror.style.whiteSpace = "pre-wrap"
  mirror.style.overflowWrap = "break-word"
  // The textarea's own text width: its client width, which leaves out any scrollbar, plus its borders.
  mirror.style.boxSizing = "border-box"
  mirror.style.width = `${el.clientWidth + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)}px`
  mirror.textContent = el.value.slice(0, index)
  const marker = document.createElement("span")
  // The text after the caret, so the marker wraps where the caret's word does; a dot when there is none.
  marker.textContent = el.value.slice(index) || "."
  mirror.appendChild(marker)
  document.body.appendChild(mirror)
  const top = marker.offsetTop
  const lineHeight = parseFloat(style.lineHeight)
  const height = Number.isFinite(lineHeight) ? lineHeight : parseFloat(style.fontSize) * 1.2
  mirror.remove()
  return { top, height }
}

/** Scroll the caret's line into view: in the textarea, then in each scrolling ancestor up to the page. */
export function revealCaret(el: HTMLTextAreaElement): void {
  const index = el.selectionDirection === "backward" ? el.selectionStart : el.selectionEnd
  const line = caretLine(el, index)
  const style = getComputedStyle(el)
  const padTop = parseFloat(style.paddingTop) || 0
  const padBottom = parseFloat(style.paddingBottom) || 0
  // Within the textarea: the line, with the box's own padding around it, as typing there would show it.
  if (el.scrollHeight > el.clientHeight) {
    if (line.top - padTop < el.scrollTop) el.scrollTop = line.top - padTop
    else if (line.top + line.height + padBottom > el.scrollTop + el.clientHeight) el.scrollTop = line.top + line.height + padBottom - el.clientHeight
  }
  // A box that grows instead of scrolling hands the scroll to a scroller around it.
  const box = el.getBoundingClientRect()
  let top = box.top + el.clientTop + line.top - el.scrollTop - padTop
  let bottom = box.top + el.clientTop + line.top - el.scrollTop + line.height + padBottom
  for (let node = el.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    if (node.scrollHeight <= node.clientHeight) continue
    const overflow = getComputedStyle(node).overflowY
    if (overflow !== "auto" && overflow !== "scroll") continue
    const rect = node.getBoundingClientRect()
    const viewTop = rect.top + node.clientTop
    const viewBottom = viewTop + node.clientHeight
    let delta = 0
    if (bottom > viewBottom) delta = bottom - viewBottom
    if (top - delta < viewTop) delta = top - viewTop
    if (!delta) continue
    const before = node.scrollTop
    node.scrollTop = before + delta
    const moved = node.scrollTop - before
    top -= moved
    bottom -= moved
  }
}

/**
 * Keep a box's selection under `key` (see the header). With no key the box still opens with its caret at the
 * end of its text, and keeps nothing. Returns the handlers its textarea takes: `onFocus` applies a pending
 * restore, `onSelect` and `onBlur` keep the selection, and `onPointerDown` hands the caret to the press.
 */
export function useKeptSelection(ref: RefObject<HTMLTextAreaElement | null>, key: string | undefined) {
  // Moved on at commit, not in render: a render can be dropped or wait, and until it commits the box still
  // shows the old key's draft, which `onSelect` must keep under the old key.
  const keyRef = useRef(key)
  useLayoutEffect(() => {
    keyRef.current = key
  }, [key])
  // Whether this box still owes its first non-press focus a restore. A flag, not the target: the target is
  // read when it is applied, because another box on the same key (the sidebar's, under the dialog) can
  // have kept a newer selection since this one mounted.
  const pending = useRef(false)
  // The text the box held at the last commit. A key change runs the cleanup below after React has already
  // put the next draft's text in the box, and this tells the two apart.
  const shownValue = useRef<string | null>(null)
  const apply = (el: HTMLTextAreaElement) => {
    if (!pending.current) return
    pending.current = false
    const target = restoredSelection(keyRef.current, el.value)
    el.setSelectionRange(target.start, target.end, target.direction)
    revealCaret(el)
    // Once more after the box has settled: a first layout can precede its final height (Composer's own
    // rechecks) or the lead's indent, either of which moves the caret's line.
    requestAnimationFrame(() => {
      if (document.activeElement === el && el.selectionStart === target.start && el.selectionEnd === target.end) revealCaret(el)
    })
  }
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (el.value) {
      const target = restoredSelection(key, el.value)
      pending.current = true
      // Set on the unfocused box too, so a focus from anywhere (and a browser that restores a cached
      // selection on focus) starts from it.
      el.setSelectionRange(target.start, target.end, target.direction)
      // A box focused while it mounted (autoFocus) has had its focus already.
      if (document.activeElement === el) apply(el)
    }
    return () => {
      if (!key) return
      const current = ref.current ?? el
      // On a key change the box already holds the next draft, whose selection is not this key's; `onBlur`
      // kept this key's when focus left it. On an unmount the box still holds this key's text and caret.
      if (current.value !== shownValue.current) return
      remember(key, current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per box and key; `apply` reads refs only.
  }, [key])
  // After the effect above, every commit: its cleanup on the next key change runs before this updates.
  useLayoutEffect(() => {
    shownValue.current = ref.current?.value ?? null
  })
  // Kept as the caret moves too, not only on blur: a box handed another draft while it has focus (the
  // phone's thread page moving to the next thread) fires no blur before the cleanup above skips it.
  const keep = (el: HTMLTextAreaElement) => {
    if (keyRef.current) remember(keyRef.current, el)
  }
  return {
    onFocus: (el: HTMLTextAreaElement) => apply(el),
    onSelect: keep,
    onBlur: keep,
    onPointerDown: () => {
      pending.current = false
    },
  }
}
