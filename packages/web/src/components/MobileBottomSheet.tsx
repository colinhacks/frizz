import * as RadixDialog from "@radix-ui/react-dialog"
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ChevronLeft } from "lucide-react"
import { handleDialogEscape } from "../lib/selectOverlay.ts"
import { useKeyboardInset, useUndoKeyboardPan } from "../lib/keyboardInset.ts"
import { caretBox } from "../lib/touchPanGuard.ts"
import { keepMovedFocus, usePageCrossing, useSheetDrag, useSheetPhase } from "../lib/sheetMotion.tsx"
import { Z_MODAL } from "../lib/layers.ts"

// THE PHONE'S BOTTOM SHEET, on Radix Dialog rather than a hand-rolled fixed div, for one reason that
// decides it: the thread page it opens over IS a modal Radix dialog (ThreadSheet, `modal` below 700px).
// A plain portal beside it is outside that dialog's focus trap and its dismissable layer — a text field
// in it could not keep focus, and a tap on it read as a tap outside the thread, which closes the thread.
// A nested Radix dialog joins the same layer stack: Escape and outside taps go to the TOP layer only,
// its focus scope pauses the one under it, and the page under it stays exactly as it was.
//
// Chrome follows the two phone sheets already in the app (MobileBoard's ⋯, MobileAnswerSheet): 14px top
// radius, the 36×5 grab bar, `bg-panel`, the strong top rule, the upward shadow, `bg-scrim-50`. It slides
// up and fades its scrim in, and slides back down when its owner closes it inside <SheetPresence>; a
// swipe down closes it too (lib/sheetMotion.tsx).
//
// `onRequestClose` is every dismissal the sheet itself sees — a scrim tap, Escape and a swipe down. It
// does not close anything by itself: the caller decides (the ⋯ sheet routes it through the browser
// history, so that Back and a scrim tap are the same close). A caller that refuses returns `false`, so
// a swipe springs the sheet back instead of sliding it off while it stays open.
//
// `scrollKey` names what the sheet is showing, for a sheet that pages through several views in its one
// scroller (a question's steps, the ⋯ sheet's sub-pages): each new one starts at its top, rather than as
// far down as the last was scrolled. Required, so a sheet that comes to page cannot forget it: one that
// only ever shows one view passes a constant.
export function MobileBottomSheet({
  title,
  onRequestClose,
  children,
  footer,
  className = "",
  dataAttr,
  scrollKey,
}: {
  // The accessible name. Rendered by the caller inside the sheet (it is often a row with a back arrow);
  // this is the screen-reader title only.
  title: string
  onRequestClose: () => boolean | void
  children: ReactNode
  footer?: ReactNode
  className?: string
  dataAttr?: string
  scrollKey: string
}) {
  const { phase, onTransitionEnd } = useSheetPhase()
  // Elements as state, for the swipe's listeners: Radix's portal mounts them a commit after this.
  const [content, setContent] = useState<HTMLDivElement | null>(null)
  const [scrim, setScrim] = useState<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const setContentEl = useCallback((el: HTMLDivElement | null) => {
    contentRef.current = el
    setContent(el)
  }, [])
  const requestCloseRef = useRef(onRequestClose)
  requestCloseRef.current = onRequestClose
  useSheetDrag(content, scrim, () => requestCloseRef.current())
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  // The old page is taken before the scroll resets, so it leaves from where it was read.
  usePageCrossing(scrollKey, { scroller: () => scroller, active: phase === "open", resize: content })
  useLayoutEffect(() => {
    if (scroller) scroller.scrollTop = 0
  }, [scrollKey, scroller])
  const [footerSlot, setFooterSlot] = useState<HTMLDivElement | null>(null)
  const dataProps = dataAttr ? { [dataAttr]: "" } : {}
  return (
    <RadixDialog.Root open={phase !== "leaving"} onOpenChange={(open) => { if (!open) onRequestClose() }}>
      {/* Drawn through its exit, closed (lib/sheetMotion keepMovedFocus). */}
      <RadixDialog.Portal forceMount>
        <RadixDialog.Overlay ref={setScrim} data-sheet-phase={phase} className={`phone-sheet-scrim fixed inset-0 ${Z_MODAL} bg-scrim-50`} />
        <RadixDialog.Content
          ref={setContentEl}
          data-sheet-phase={phase}
          onTransitionEnd={onTransitionEnd}
          {...dataProps}
          aria-describedby={undefined}
          // Focus the sheet itself, not its first row: a row wearing focus on open reads as selected.
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            contentRef.current?.focus({ preventScroll: true })
          }}
          onCloseAutoFocus={keepMovedFocus}
          // Close THIS layer and stop there: the thread under it must not also unwind on one keystroke.
          onEscapeKeyDown={handleDialogEscape}
          className={`fixed inset-x-0 bottom-0 ${Z_MODAL} flex max-h-[86%] flex-col overflow-hidden rounded-t-[14px] border-t border-border-strong bg-panel [--sheet-gap:14px] pb-[calc(var(--sheet-gap)+env(safe-area-inset-bottom))] shadow-[0_-20px_60px_-10px_var(--sheet-shadow)] outline-none phone-sheet ${className}`}
        >
          <RadixDialog.Title className="sr-only">{title}</RadixDialog.Title>
          <div aria-hidden className="mx-auto mt-[6px] mb-[6px] h-[5px] w-[36px] shrink-0 rounded-full bg-muted/35" />
          <div ref={setScroller} data-scroll-view={scrollKey} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <FooterSlot.Provider value={footerSlot}>{children}</FooterSlot.Provider>
          </div>
          {/* Reset, so a sheet opened from inside another's body draws its footer here, not in the outer slot. */}
          <FooterSlot.Provider value={undefined}>{footer}</FooterSlot.Provider>
          <div ref={setFooterSlot} className="contents" />
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

// Where a SheetKeyboardFooter drawn inside a sheet's body goes: under the scroller, as the `footer` prop is drawn.
// Undefined outside a sheet's body, and null for the commit before the slot mounts.
const FooterSlot = createContext<HTMLElement | null | undefined>(undefined)

/** A sheet's pinned row of buttons, riding the software keyboard: a spacer under the buttons, sized to the
 *  strip the keyboard covers (lib/keyboardInset), lifts them above it while one of the sheet's own text
 *  fields has focus. The sheet is pinned to the layout viewport's bottom, which the keyboard does not move.
 *  The answer sheet's footer and the comment sheet's (TranscriptComments) are both this one.
 *  The spacer also carries the sheet's own bottom gap (`--sheet-gap`): the inset lifts the buttons' edge
 *  exactly to the keyboard's top, and the sheet's padding stays under the keyboard, so without it the
 *  buttons sat flush on the keys (2026-12-01). The safe area stays under the keyboard, where it belongs.
 *
 *  ALWAYS DRAWN UNDER THE SHEET'S SCROLLER, wherever the caller renders it. The inset is read off this box's
 *  bottom, which must stay pinned to the sheet's (lib/keyboardInset useKeyboardInset), and the comment sheet
 *  rendered it inside its body, under its field: on a sheet taller than what the keyboard left, the field and the
 *  buttons scrolled under the keyboard with nothing to bring them back (review on colinhacks/frizz#334). One
 *  rendered in a sheet's body is portaled to the slot beside the `footer` prop's. */
export function SheetKeyboardFooter({ children, dataAttr }: { children: ReactNode; dataAttr?: string }) {
  const slot = useContext(FooterSlot)
  const ref = useRef<HTMLDivElement>(null)
  // MEASURED ONLY WHILE ONE OF THE SHEET'S OWN FIELDS HAS FOCUS — the only time a keyboard can be up
  // over it. Measuring from mount read the sheet mid-slide: it enters at translate-y-full, so its
  // footer's bottom sat a whole sheet below the visible band and the "inset" came back as the sheet's
  // own height, which padded the footer with a sheet of empty space.
  const [typing, setTyping] = useState(false)
  useEffect(() => {
    let frame = 0
    const check = () => {
      cancelAnimationFrame(frame)
      // focusout fires before the next element takes focus; read activeElement once it has settled.
      frame = requestAnimationFrame(() => {
        const el = document.activeElement
        // An <input> too: a secret step's box is a password field.
        setTyping((el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && sheetOf(ref.current)?.contains(el) === true)
      })
    }
    check()
    document.addEventListener("focusin", check)
    document.addEventListener("focusout", check)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("focusin", check)
      document.removeEventListener("focusout", check)
    }
  }, [])
  const inset = useKeyboardInset(ref, typing)
  // The inset lifts the buttons, so iOS's pan to reveal the field is undone as the composer's is; left alone it
  // slid the sheet and its scrim up off the list behind, which showed between the sheet and the keyboard.
  const sheetRef = useRef<HTMLElement | null>(null)
  // Read again once the slot mounts: until then a footer rendered in the body draws nothing.
  useLayoutEffect(() => { sheetRef.current = sheetOf(ref.current) }, [slot])
  useUndoKeyboardPan(sheetRef, true)
  // The spacer shortens the scroller from the bottom, so on a sheet taller than what is left the field it was
  // opened for can end up under the buttons. Scrolled back into the scroller, by only as much as it is hidden. A
  // field taller than the scroller cannot all be shown, so there it is the caret's line that stays in view.
  useLayoutEffect(() => {
    const field = document.activeElement
    const scroller = sheetRef.current?.querySelector("[data-scroll-view]")
    if (inset === 0 || !field || !scroller?.contains(field)) return
    const view = scroller.getBoundingClientRect()
    const box = field.getBoundingClientRect()
    const caret = box.height > view.height && field instanceof HTMLTextAreaElement ? caretBox(field) : null
    // The caret is shorter than its line by the leading, half of it on each side.
    const leading = caret ? Math.max(0, parseFloat(getComputedStyle(field).lineHeight) - caret.height) / 2 || 0 : 0
    const [top, bottom] = caret ? [caret.top - leading, caret.top + caret.height + leading] : [box.top, box.bottom]
    if (bottom > view.bottom) scroller.scrollTop += bottom - view.bottom
    else if (caret && top < view.top) scroller.scrollTop -= view.top - top
  }, [inset])
  const dataProps = dataAttr ? { [dataAttr]: "" } : {}
  const footer = (
    <div ref={ref} {...dataProps} className="shrink-0">
      <div className="flex items-center gap-2.5 px-[18px] pt-3.5">{children}</div>
      {inset > 0 && <div aria-hidden style={{ height: `calc(${inset}px + var(--sheet-gap, 0px))` }} />}
    </div>
  )
  if (slot === undefined) return footer
  return slot ? createPortal(footer, slot) : null
}

/** The sheet a footer belongs to: its fields are what raise the keyboard over it. */
function sheetOf(footer: HTMLElement | null): HTMLElement | null {
  return footer?.closest<HTMLElement>("[role='dialog']") ?? footer?.parentElement ?? null
}

// The phone sheets' buttons (the answer sheet's and the comment sheet's): 46px tall, a 44px target with
// air, at the sheet's 15.5px type.
export const SHEET_BUTTON = "flex h-[46px] shrink-0 items-center justify-center rounded-[12px] text-[15.5px] font-semibold outline-none"
export const SHEET_BUTTON_QUIET = "px-[18px] text-muted active:bg-hover focus-visible:bg-hover"
export const SHEET_BUTTON_SOLID = "bg-fg text-bg active:opacity-90"

/**
 * A sheet's page past its first: ‹ back to the page before, then what the page is — its name (the thread's
 * ⋯ sheet: Snooze, Goal, Rename…), or the project it acts on (a project's Rename and Remove, whose header
 * names the folder they act on). Every sheet that pages heads its later pages with this, so the way back is
 * the same on all of them and no page needs a Back or Cancel button of its own. Escape, the scrim and the
 * phone's own Back still close the whole sheet.
 */
export function SheetPageTitle({ children, back, count }: { children: ReactNode; back: () => void; count?: number }) {
  return (
    <div className="flex items-center gap-0.5 pb-1 pl-[6px] pr-[18px]">
      <button type="button" aria-label="Back" data-sheet-back="" onClick={back} className="flex size-11 shrink-0 items-center justify-center rounded-full text-fg/85 outline-none active:bg-hover focus-visible:bg-hover">
        <ChevronLeft size={21} />
      </button>
      <div data-sheet-title="" className="min-w-0 flex-1 truncate text-[16px] font-semibold leading-[22px]">{children}</div>
      {count !== undefined && <span className="shrink-0 text-[12.5px] text-muted">{count}</span>}
    </div>
  )
}
