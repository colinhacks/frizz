import { forwardRef, useLayoutEffect, useRef, type InputHTMLAttributes, type RefCallback } from "react"
import { Camera, ClipboardPaste, Images, Loader2, type LucideIcon } from "lucide-react"
import { ATTACHMENT_ACCEPT } from "@frizz/shared"
import { canPasteImages, pasteImages } from "../lib/clipboardImages.ts"
import { prefersReducedMotion } from "../lib/sheet.ts"
import { SHEET_EASE, SHEET_FADE_MS, SHEET_IN_MS, SHEET_OUT_MS } from "../lib/sheetMotion.tsx"

// THE PHONE'S ATTACH TRAY, in the keyboard's place under the composer's tool row (lib/attachTray.ts has
// why, and Composer.tsx the state). Its rows are the pickers a web page can actually reach on iOS, plus a paste:
//
//   Photos and files — the composer's own allowlist (ATTACHMENT_ACCEPT), no `capture`. On iOS Safari a file
//                      input without `capture` ALWAYS opens iOS's own menu first (Photo Library, Take Photo,
//                      Choose Files), whatever its `accept` says: no page can open the photo library or the
//                      Files app directly. So this one row is all three in one step.
//   Take photo       — `capture="environment"`, the one input iOS opens with no menu: straight to the camera.
//   Paste image      — the clipboard's images, read with the async Clipboard API. Hidden where the page cannot
//                      read the clipboard at all (no API, or not a secure context: a phone on the LAN address).
//
// Until 2026-12-01 "Photo library" (`accept="image/*"`) and "Choose file" were rows of their own, as iOS's
// menu names them. Both opened that same menu, so a tap on either was a choice made twice: the second time in
// iOS's menu, which offered Photo Library again.
//
// Every picker is clicked INSIDE the tap: Safari refuses a file picker opened any later. What they pick goes
// to the composer's one intake (`onFiles`, Composer's takeFiles), so the chips, the upload and its spinner
// are the same as a paste or a drop. The tray stays open through the pick and the upload, the row that was
// picked saying "Uploading…", as the project sheet's icon row does (MobileProjectActionsSheet).
//
// ITS HEIGHT is the keyboard's slot (`slot`), but never less than its rows: the slot is a MINIMUM and the rows,
// their padding and the home indicator's inset are the box's own height, so a keyboard measured short (an
// iPhone on 2026-12-01 drew two of the rows and clipped the rest) can only make it taller, never clip it. The
// browser lays that floor out, at whatever size the phone renders the rows, and the tray reports it
// (`onFloor`) so the composer's arithmetic uses the height it actually draws at (lib/attachTray.ts).
//
// IT RISES AND FALLS AS THE KEYBOARD DOES, on the phone sheets' curve (lib/sheetMotion.tsx). Until 2026-12-18
// it appeared and went in one frame: opened with no keyboard up, the tool row jumped a third of the screen,
// and a tap outside dropped it back the same way. Its SLOT (the box around the tray) grows from what the
// composer drew under itself before (`enterFrom`: the keyboard's strip, else `closedGap`) to the tray's
// height, and shrinks back to `closedGap` before the composer lets it go (`leaving`, then `onLeft`). The tray
// inside is laid out at its full height and clipped, so its rows ride up with its top edge as a keyboard's
// keys do. Opened over a keyboard of its own height nothing moves: the keyboard goes down behind it. Under
// reduced motion the rows fade in and the tray goes at once.

export type AttachTrayRow = "files" | "camera" | "paste"

// The thread sheet's row (MobileThreadActionsSheet ROW_CLASS): a 50px finger target, a 19px icon in a 19px
// column, 14px to its 15.5px label, so the tray reads as the phone's other sheets do.
export const ATTACH_ROW_CLASS =
  "flex min-h-[50px] w-full items-center gap-[14px] px-[18px] text-left text-[15.5px] leading-[21px] text-fg outline-none transition-colors active:bg-hover focus-visible:bg-hover disabled:opacity-45"

// THE ROWS, ONCE, for both sheets that offer them: this tray and the board's new-thread sheet (PhoneNewThreadSheet,
// a hold on the +). Each row's label, icon and picker live here, so the two cannot drift. `picker: null` is the
// paste, which reads the clipboard instead (lib/clipboardImages.ts).
export const ATTACH_ROWS: readonly { key: AttachTrayRow; icon: LucideIcon; label: string; picker: InputHTMLAttributes<HTMLInputElement> | null }[] = [
  { key: "files", icon: Images, label: "Photos and files", picker: { accept: ATTACHMENT_ACCEPT, multiple: true } },
  { key: "camera", icon: Camera, label: "Take photo", picker: { accept: "image/*", capture: "environment" } },
  { key: "paste", icon: ClipboardPaste, label: "Paste image", picker: null },
]

/** The rows this page can offer: Paste image only where the clipboard can be read. */
export const attachRows = () => ATTACH_ROWS.filter((row) => row.picker !== null || canPasteImages())

/** A row's hidden file input. Clicked inside the row's tap (Safari refuses a picker opened any later); what is
 *  picked goes to `onPicked`, and a cancelled pick fires nothing. */
export function AttachPicker({ inputRef, picker, onPicked }: { inputRef: RefCallback<HTMLInputElement>; picker: InputHTMLAttributes<HTMLInputElement>; onPicked: (files: File[]) => void }) {
  return (
    <input
      ref={inputRef}
      type="file"
      className="hidden"
      tabIndex={-1}
      aria-hidden
      {...picker}
      onChange={(e) => {
        const picked = e.target.files ? [...e.target.files] : []
        e.target.value = "" // reset, so picking the same file again fires a change
        if (picked.length) onPicked(picked)
      }}
    />
  )
}

export const PhoneAttachTray = forwardRef<HTMLDivElement, {
  id: string
  /** The keyboard's slot (lib/attachTray.ts keyboardSlot): the tray is at least this tall, taller when its
   *  rows need more. */
  slot: number
  /** The height the rows need (rows, padding, the home indicator's inset), measured once laid out and again
   *  whenever it changes. */
  onFloor: (px: number) => void
  /** An upload is in flight (from here, or a paste or drop into the box): the rows wait for it. */
  uploading: boolean
  /** The row whose pick is uploading, which says so. */
  uploadingRow: AttachTrayRow | null
  onFiles: (files: File[], row: AttachTrayRow) => void
  /** What the composer drew under its tool row when the tray opened, in px: the keyboard's strip. `null`
   *  when no keyboard was up, and the tray rises from `closedGap`. */
  enterFrom: number | null
  /** The space the composer draws under its tool row with no tray and no keyboard, as a CSS length (it
   *  carries the home indicator's inset, which only the phone knows): where the tray rises from and falls to. */
  closedGap: string
  /** The composer is closing the tray: it falls to `closedGap`, then `onLeft`. Back to false mid-fall (the +
   *  tapped again), it rises again from where it was. */
  leaving: boolean
  onLeft: () => void
}>(function PhoneAttachTray({ id, slot, onFloor, uploading, uploadingRow, onFiles, enterFrom, closedGap, leaving, onLeft }, forwardedRef) {
  const inputs = useRef<Partial<Record<AttachTrayRow, HTMLInputElement | null>>>({})
  const box = useRef<HTMLDivElement | null>(null)
  const slotBox = useRef<HTMLDivElement>(null)
  const motion = useRef<Animation | null>(null)
  const onLeftRef = useRef(onLeft)
  onLeftRef.current = onLeft
  const rows = useRef<HTMLDivElement>(null)
  const onFloorRef = useRef(onFloor)
  onFloorRef.current = onFloor
  // The floor is the rows' block plus the tray's own border and padding, read from the box rather than
  // summed from constants: the padding carries `env(safe-area-inset-bottom)`, which only the phone knows.
  // In a layout effect, so the composer has it before the first paint.
  useLayoutEffect(() => {
    const el = box.current
    const inner = rows.current
    if (!el || !inner) return
    const measure = () => {
      const cs = getComputedStyle(el)
      const edges = ["borderTopWidth", "paddingTop", "paddingBottom", "borderBottomWidth"] as const
      onFloorRef.current(Math.ceil(inner.getBoundingClientRect().height + edges.reduce((sum, k) => sum + (parseFloat(cs[k]) || 0), 0)))
    }
    measure()
    if (typeof ResizeObserver === "undefined") return
    // The rows' block, and the box (whose padding moves with the safe area when the phone turns).
    const observer = new ResizeObserver(measure)
    observer.observe(inner)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // THE MOTION (header). The slot's height is animated, never set: once an animation ends the slot is its
  // content's height again, so the floor, the keyboard's slot and a phone turned mid-way all still apply.
  const gapPx = () => {
    const probe = document.createElement("div")
    probe.style.cssText = `position:absolute;visibility:hidden;height:${closedGap}`
    document.body.append(probe)
    const px = probe.getBoundingClientRect().height
    probe.remove()
    return px
  }
  const glide = (from: number, to: number, duration: number) => {
    const el = slotBox.current
    motion.current?.cancel()
    motion.current = null
    if (!el || typeof el.animate !== "function" || Math.abs(from - to) < 1) return null
    const animation = el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration, easing: SHEET_EASE, fill: "forwards" })
    motion.current = animation
    return animation
  }
  useLayoutEffect(() => {
    const el = slotBox.current
    if (!el) return
    if (prefersReducedMotion()) {
      box.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: SHEET_FADE_MS })
      return
    }
    const rise = glide(enterFrom ?? gapPx(), el.getBoundingClientRect().height, SHEET_IN_MS)
    // Risen, the slot follows its content again (a `fill` would pin it at this height).
    if (rise) rise.onfinish = () => { if (motion.current === rise) { rise.cancel(); motion.current = null } }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on mount only: the props it reads are where the tray came from
  }, [])
  const wasLeaving = useRef(false)
  useLayoutEffect(() => {
    const el = slotBox.current
    const was = wasLeaving.current
    wasLeaving.current = leaving
    if (!el || leaving === was) return
    const at = el.getBoundingClientRect().height
    if (!leaving) {
      // Opened again mid-fall: rise from where it got to.
      motion.current?.cancel()
      motion.current = null
      const rise = glide(at, el.getBoundingClientRect().height, SHEET_IN_MS)
      if (rise) rise.onfinish = () => { if (motion.current === rise) { rise.cancel(); motion.current = null } }
      return
    }
    const fall = prefersReducedMotion() ? null : glide(at, gapPx(), SHEET_OUT_MS)
    if (!fall) {
      onLeftRef.current()
      return
    }
    // A fall that never ends (the tab hidden mid-way) still lets the tray go.
    const fallback = setTimeout(() => onLeftRef.current(), SHEET_OUT_MS + 150)
    fall.onfinish = () => {
      clearTimeout(fallback)
      if (motion.current === fall) onLeftRef.current()
    }
    return () => clearTimeout(fallback)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a fall starts when `leaving` turns, and only then
  }, [leaving])

  const paste = async () => {
    const images = await pasteImages()
    if (images.length) onFiles(images, "paste")
  }

  const row = ({ key, icon: Icon, label, picker }: (typeof ATTACH_ROWS)[number]) => {
    const onClick = picker ? () => inputs.current[key]?.click() : () => void paste()
    const busy = uploading && uploadingRow === key
    return (
      <button
        key={key}
        type="button"
        data-attach-tray-row={key}
        // Busy, not disabled, on the row that is uploading: a disabled row is drawn at 45%, and "Uploading…"
        // is what it has to say. The others are disabled: the intake takes one batch at a time.
        disabled={uploading && !busy}
        aria-disabled={busy || undefined}
        onClick={() => { if (!uploading) onClick() }}
        className={ATTACH_ROW_CLASS}
      >
        <span aria-hidden className="flex w-[19px] shrink-0 items-center justify-center text-muted">
          {busy ? <Loader2 size={19} className="animate-spin" /> : <Icon size={19} />}
        </span>
        <span className="min-w-0 flex-1 truncate">{busy ? "Uploading…" : label}</span>
      </button>
    )
  }

  return (
    // The slot: the box whose height moves. The tray inside keeps its own.
    <div ref={slotBox} data-attach-tray-slot className="shrink-0 overflow-hidden">
    <div
      ref={(el) => {
        box.current = el
        if (typeof forwardedRef === "function") forwardedRef(el)
        else if (forwardedRef) forwardedRef.current = el
      }}
      id={id}
      data-attach-tray
      data-scroll-view="one"
      role="group"
      aria-label="Attach"
      // Focused when it opens: that is what takes the focus off the prompt and puts the keyboard away, and it
      // gives an Escape typed on a hardware keyboard somewhere to land that the composer can claim
      // (Composer.tsx, and ThreadSheet's `data-claims-escape`).
      tabIndex={-1}
      data-claims-escape
      // A minimum, not a height: the rows are the floor (above).
      style={{ minHeight: slot }}
      className="shrink-0 overflow-y-auto overscroll-contain border-t border-border bg-panel pt-1.5 pb-[calc(0.375rem_+_env(safe-area-inset-bottom))] outline-none scrollbar-none"
    >
      <div ref={rows} data-attach-tray-rows>
        {attachRows().map((r) => row(r))}
      </div>
      {ATTACH_ROWS.map(({ key, picker }) => picker && (
        <AttachPicker key={key} inputRef={(el) => { inputs.current[key] = el }} picker={picker} onPicked={(picked) => onFiles(picked, key)} />
      ))}
    </div>
    </div>
  )
})
