import { forwardRef, useLayoutEffect, useRef, type InputHTMLAttributes, type RefCallback, type RefObject } from "react"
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
// IT RISES AND FALLS AS THE KEYBOARD DOES, on the phone sheets' curve (lib/sheetMotion.tsx), and NOTHING IS
// LAID OUT WHILE IT MOVES. Until 2026-12-18 it appeared and went in one frame: opened with no keyboard up, the
// tool row jumped a third of the screen. Its first motion animated the slot's height, which resized the thread's
// transcript on every frame, and the transcript answers a resize by re-rendering (its virtualizer and its
// tail-follow): an iPhone visibly lagged. So the layout changes ONCE, and transforms carry the rest:
//
//   rising  — the composer is still laid out closed, and the tray hangs under it out of flow (`motion` other
//             than "settled"). What carries the prompt (the dock it sits in, `data-composer-dock`, else `rider`)
//             slides up by the tray's height, the tray with it. Once risen the tray takes its place in the
//             layout and every transform goes in the same frame.
//   falling — the layout goes back to closed first, an empty reply bar folding to its single row in the same
//             change (Composer.tsx), and the carrier starts raised by the tray's height, its bottom edge where
//             it was, and slides down to it.
//
// The transcript above (`data-composer-follower`, beside the dock) slides with the carrier when the change in
// layout would scroll it: a transcript at its tail follows the prompt up as the tray rises, and keeps its rows
// where they were as the tray falls. One read elsewhere stays where it is and the tray covers or uncovers it,
// as the keyboard does. Opened over a keyboard nothing moves: the keyboard goes down behind the tray. Under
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

export type TrayMotion = "settled" | "rising" | "falling"

/** The `id` of every animation that slides the tray and what rides with it. */
export const TRAY_SLIDE = "attach-tray-slide"

/** The transcript above the composer that slides with it (`data-composer-follower`, beside its dock). */
function composerFollower(root: HTMLElement | null): HTMLElement | null {
  return root?.closest("[data-composer-dock]")?.parentElement?.querySelector<HTMLElement>("[data-composer-follower]") ?? null
}

/** Where the transcript stood when the tap that moves the tray landed: read then, because the same render that
 *  starts the motion can change its layout (an empty bar opens into its box, a falling tray leaves the layout). */
export interface FollowerReading {
  top: number
  atTail: boolean
}

/** How tall the transcript's content is, its own bottom padding included. Read from its children while it
 *  fits in its box, since its scrollHeight never reports less than the box: a short thread has room to spare. */
function contentHeight(el: HTMLElement): number {
  if (el.scrollHeight > el.clientHeight + 1) return el.scrollHeight
  const origin = el.getBoundingClientRect().top - el.scrollTop
  let bottom = 0
  for (const child of el.children) {
    bottom = Math.max(bottom, child.getBoundingClientRect().bottom - origin + (parseFloat(getComputedStyle(child).marginBottom) || 0))
  }
  return bottom + (parseFloat(getComputedStyle(el).paddingBottom) || 0)
}

export function readFollower(root: HTMLElement | null): FollowerReading | null {
  const el = composerFollower(root)
  return el ? { top: el.scrollTop, atTail: el.scrollHeight - el.scrollTop - el.clientHeight <= 2 } : null
}

/** How far a slide has moved `el` so far. */
function offsetOf(el: HTMLElement): number {
  const transform = getComputedStyle(el).transform
  return transform && transform !== "none" ? new DOMMatrixReadOnly(transform).m42 : 0
}

/** A CSS length in px, `env()` and all, as the browser resolves it. */
function cssLengthPx(length: string): number {
  const probe = document.createElement("div")
  probe.style.cssText = `position:absolute;visibility:hidden;height:${length}`
  document.body.append(probe)
  const px = probe.getBoundingClientRect().height
  probe.remove()
  return px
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
  /** "settled": the tray is in the layout. "rising" / "falling": the composer is laid out closed, the tray
   *  hangs under it, and both slide (header). */
  motion: TrayMotion
  /** The composer's root, which the tray hangs under while it moves. */
  host: RefObject<HTMLElement | null>
  /** What carries the prompt when no dock holds the composer: the root, or the new-thread page's tool row. */
  rider: RefObject<HTMLElement | null>
  /** The space the composer draws under its tool row with no tray and no keyboard, as a CSS length (it
   *  carries the home indicator's inset, which only the phone knows): the moving tray hangs this far up. */
  closedGap: string
  /** The transcript as it stood at the tap that started this motion (readFollower). */
  followFrom: RefObject<FollowerReading | null>
  onRisen: () => void
  onFallen: () => void
}>(function PhoneAttachTray({ id, slot, onFloor, uploading, uploadingRow, onFiles, motion, host, rider, closedGap, followFrom, onRisen, onFallen }, forwardedRef) {
  const inputs = useRef<Partial<Record<AttachTrayRow, HTMLInputElement | null>>>({})
  const box = useRef<HTMLDivElement | null>(null)
  const onDoneRef = useRef({ onRisen, onFallen })
  onDoneRef.current = { onRisen, onFallen }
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

  // THE MOTION (header): transforms only, one set of them at a time.
  const slides = useRef<{ el: HTMLElement; animation: Animation }[]>([])
  // Each slide is retired whole: its finish handler goes with it, so a finish delivered late (a tab hidden
  // past the fallback) can never close an opening that came after it.
  const stop = () => {
    for (const { animation } of slides.current) {
      animation.onfinish = null
      animation.cancel()
    }
    slides.current = []
  }
  useLayoutEffect(() => stop, [])
  const previous = useRef<TrayMotion | null>(null)
  useLayoutEffect(() => {
    const was = previous.current
    previous.current = motion
    const tray = box.current
    const root = host.current
    // Settled: the layout is final, so every transform goes in this same frame.
    if (motion === "settled" || !tray || !root) {
      stop()
      return
    }
    // Reduced motion can turn on mid-fall, just before a tap reverses it.
    if (prefersReducedMotion()) {
      stop()
      if (motion === "falling") onDoneRef.current.onFallen()
      else onDoneRef.current.onRisen()
      return
    }
    const dock = root.closest<HTMLElement>("[data-composer-dock]")
    const carrier = dock ?? rider.current ?? root
    const follower = composerFollower(root)
    // Where each one stands now: a reversal starts from there, not from its end.
    const at = new Map(slides.current.map(({ el }) => [el, offsetOf(el)]))
    stop()
    const lift = tray.getBoundingClientRect().height - cssLengthPx(closedGap)
    let follow = 0
    const reading = followFrom.current
    if (follower) {
      if (motion === "rising") {
        // A transcript read at its tail scrolls, once the tray is up, by as much as its content no longer fits:
        // the whole lift for a long thread, part of it or none for a short one with room to spare.
        if (reading?.atTail) {
          const content = contentHeight(follower)
          const box = follower.clientHeight
          follow = Math.max(0, content - (box - lift)) - Math.max(0, content - box)
        }
      }
      else if (was === "settled" && reading) {
        // The layout has just grown the transcript: the rows it scrolled down are raised back to where they were.
        follow = Math.max(0, reading.top - (follower.scrollHeight - follower.clientHeight))
      } else follow = -(at.get(follower) ?? 0)
    }
    const rising = motion === "rising"
    const fresh = was === "settled"
    const moves: [HTMLElement, number, number][] = [
      [carrier, at.get(carrier) ?? (fresh ? -lift : 0), rising ? -lift : 0],
    ]
    if (!carrier.contains(tray)) moves.push([tray, at.get(tray) ?? (fresh ? -lift : 0), rising ? -lift : 0])
    if (follower && follow > 0) moves.push([follower, at.get(follower) ?? (fresh ? -follow : 0), rising ? -follow : 0])
    for (const [el, from, to] of moves) {
      if (typeof el.animate !== "function") continue
      const animation = el.animate([{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }], {
        id: TRAY_SLIDE,
        duration: rising ? SHEET_IN_MS : SHEET_OUT_MS,
        easing: SHEET_EASE,
        fill: "forwards",
      })
      slides.current.push({ el, animation })
    }
    const done = () => (rising ? onDoneRef.current.onRisen() : onDoneRef.current.onFallen())
    const lead = slides.current[0]?.animation
    if (!lead) {
      done()
      return
    }
    const listeners = new AbortController()
    const { signal } = listeners
    const detach = () => {
      listeners.abort()
      clearTimeout(fallback)
      lead.onfinish = null
    }
    const finish = () => {
      detach()
      done()
    }
    // A slide that never ends (the tab hidden mid-way) still lands.
    const delay = (rising ? SHEET_IN_MS : SHEET_OUT_MS) + 150
    let fallback = setTimeout(finish, delay)
    lead.onfinish = finish

    // A touch's click is hit-tested on release. Keep the moving + under the finger until then,
    // or a tap to reverse the slide can land in the prompt instead. A canceled tap just resumes.
    const toggle = root.querySelector<HTMLElement>("[data-phone-attach]")
    let held: number | undefined
    toggle?.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch" || !event.isPrimary || lead.playState !== "running") return
      held = event.pointerId
      clearTimeout(fallback)
      // pause() takes effect next frame. Seek back to the frame that received the touch.
      const at = lead.currentTime
      for (const { animation } of slides.current) {
        animation.pause()
        animation.currentTime = at
      }
    }, { signal })
    const resume = (event?: PointerEvent) => {
      if (held === undefined || (event && event.pointerId !== held)) return
      held = undefined
      for (const { animation } of slides.current) animation.play()
      fallback = setTimeout(finish, delay)
    }
    toggle?.addEventListener("pointerup", resume, { signal })
    toggle?.addEventListener("pointercancel", resume, { signal })
    toggle?.addEventListener("lostpointercapture", resume, { signal })
    document.addEventListener("visibilitychange", () => { if (document.hidden) resume() }, { signal })
    return detach
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a slide starts when `motion` turns, and only then
  }, [motion])
  // Under reduced motion the rows fade in instead.
  useLayoutEffect(() => {
    if (!prefersReducedMotion()) return
    const fade = box.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: SHEET_FADE_MS })
    return () => fade?.cancel()
  }, [])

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

  const floating = motion !== "settled"
  return (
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
      // A minimum, not a height: the rows are the floor (above). Moving, it hangs under the composer, out of the
      // layout, where the composer's closed bottom padding ends (header).
      style={floating ? { minHeight: slot, top: `calc(100% - ${closedGap})` } : { minHeight: slot }}
      data-attach-tray-moving={floating ? "" : undefined}
      // Falling, it takes no taps and no focus: what it was open for is over.
      inert={motion === "falling"}
      className={`${floating ? "absolute inset-x-0" : ""} shrink-0 overflow-y-auto overscroll-contain border-t border-border bg-panel pt-1.5 pb-[calc(0.375rem_+_env(safe-area-inset-bottom))] outline-none scrollbar-none`}
    >
      <div ref={rows} data-attach-tray-rows>
        {attachRows().map((r) => row(r))}
      </div>
      {ATTACH_ROWS.map(({ key, picker }) => picker && (
        <AttachPicker key={key} inputRef={(el) => { inputs.current[key] = el }} picker={picker} onPicked={(picked) => onFiles(picked, key)} />
      ))}
    </div>
  )
})
