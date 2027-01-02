import * as RadixDialog from "@radix-ui/react-dialog"
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { createPortal } from "react-dom"
import { ChevronLeft } from "lucide-react"
import { handleDialogEscape } from "../lib/selectOverlay.ts"
import { useKeyboardInset, useUndoKeyboardPan } from "../lib/keyboardInset.ts"
import { caretBox } from "../lib/touchPanGuard.ts"
import { endSheetSlide, keepMovedFocus, usePageCrossing, useSheetDrag, useSheetPhase } from "../lib/sheetMotion.tsx"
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
//
// `page` makes it the whole screen, for a sheet that is a page to work through rather than a menu (the answer
// page, RegisteredAnswerSheet): the caller's header in place of the grab bar, and the new-thread page's own slide
// (NewThreadModal). There is no swipe on it, since nothing shows behind it to go back to; its × and Back close it.
// `opensAt` says how far down the sheet opens, for one that opens on something other than its top.
export function MobileBottomSheet({
  title,
  onRequestClose,
  children,
  footer,
  className = "",
  dataAttr,
  scrollKey,
  page,
  opensAt,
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
  page?: { header: ReactNode }
  opensAt?: (scroller: HTMLElement) => number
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
  useSheetDrag(page ? null : content, scrim, () => requestCloseRef.current())
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  // The old page is taken before the scroll resets, so it leaves from where it was read.
  usePageCrossing(scrollKey, { scroller: () => scroller, active: phase === "open", sheet: content })
  const opensAtRef = useRef(opensAt)
  opensAtRef.current = opensAt
  const placed = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (!scroller) return
    // A scroller that has just mounted is at its top already. Writing that to it laid the whole page out inside the
    // tap that opened the sheet, before its first frame.
    const mounted = placed.current !== scroller
    placed.current = scroller
    if (mounted && !opensAtRef.current) return
    scroller.scrollTop = 0
    scroller.scrollTop = opensAtRef.current?.(scroller) ?? 0
  }, [scrollKey, scroller])
  const [footerSlot, setFooterSlot] = useState<HTMLDivElement | null>(null)
  const inset = useSheetKeyboard(contentRef, scroller)
  const dataProps = dataAttr ? { [dataAttr]: "" } : {}
  return (
    <RadixDialog.Root open={phase !== "leaving"} onOpenChange={(open) => { if (!open) onRequestClose() }}>
      {/* Drawn through its exit, closed (lib/sheetMotion keepMovedFocus). */}
      <RadixDialog.Portal forceMount>
        <RadixDialog.Overlay ref={setScrim} data-sheet-phase={phase} className={page ? `phone-page-scrim fixed inset-0 ${Z_MODAL} bg-scrim-40` : `phone-sheet-scrim fixed inset-0 ${Z_MODAL} bg-scrim-50`} />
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
          className={page
            ? `fixed inset-0 ${Z_MODAL} flex flex-col overflow-hidden bg-bg [--sheet-gap:10px] [--sheet-pad:max(var(--sheet-gap),env(safe-area-inset-bottom))] pt-[env(safe-area-inset-top)] pb-[var(--sheet-pad)] outline-none phone-page ${className}`
            : `fixed inset-x-0 bottom-0 ${Z_MODAL} flex max-h-[86%] flex-col overflow-hidden rounded-t-[14px] border-t border-border-strong bg-panel [--sheet-gap:14px] [--sheet-pad:calc(var(--sheet-gap)+env(safe-area-inset-bottom))] pb-[var(--sheet-pad)] shadow-[0_-20px_60px_-10px_var(--sheet-shadow)] outline-none phone-sheet ${className}`}
        >
          <RadixDialog.Title className="sr-only">{title}</RadixDialog.Title>
          {page ? page.header : <div aria-hidden className="mx-auto mt-[6px] mb-[6px] h-[5px] w-[36px] shrink-0 rounded-full bg-muted/35" />}
          <div ref={setScroller} data-scroll-view={scrollKey} className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${page ? "bg-panel" : ""}`}>
            <FooterSlot.Provider value={footerSlot}>{children}</FooterSlot.Provider>
          </div>
          {/* What holds the bottom edge while the sheet slides between two pages' heights (lib/sheetMotion slideSheet). */}
          <div data-sheet-foot="" className="shrink-0">
            {/* Reset, so a sheet opened from inside another's body draws its footer here, not in the outer slot. */}
            <FooterSlot.Provider value={undefined}>{footer}</FooterSlot.Provider>
            <div ref={setFooterSlot} className="contents" />
            {/* The keyboard's strip, under the buttons (useSheetKeyboard). */}
            <div data-sheet-keyboard="" aria-hidden style={inset > 0 ? { height: `max(0px, calc(${inset}px + var(--sheet-gap) - var(--sheet-pad)))` } : undefined} />
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

// Where a SheetKeyboardFooter drawn inside a sheet's body goes: under the scroller, as the `footer` prop is drawn.
// Undefined outside a sheet's body, and null for the commit before the slot mounts.
const FooterSlot = createContext<HTMLElement | null | undefined>(undefined)

/** A sheet's pinned row of buttons. It rides the software keyboard because the sheet does (useSheetKeyboard):
 *  the keyboard's strip is the sheet's last row, under these buttons, so they sit on the keyboard while one of
 *  the sheet's fields has focus. The answer sheet's footer and the comment sheet's (TranscriptComments) are both
 *  this one.
 *
 *  ALWAYS DRAWN UNDER THE SHEET'S SCROLLER, wherever the caller renders it. The comment sheet rendered it inside
 *  its body, under its field: on a sheet taller than what the keyboard left, the field and the buttons scrolled
 *  under the keyboard with nothing to bring them back (review on colinhacks/frizz#334). One rendered in a sheet's
 *  body is portaled to the slot beside the `footer` prop's. */
export function SheetKeyboardFooter({ children, dataAttr }: { children: ReactNode; dataAttr?: string }) {
  const slot = useContext(FooterSlot)
  const dataProps = dataAttr ? { [dataAttr]: "" } : {}
  const footer = (
    <div {...dataProps} className="shrink-0">
      <div className="flex items-center gap-2.5 px-[18px] pt-3.5">{children}</div>
    </div>
  )
  if (slot === undefined) return footer
  return slot ? createPortal(footer, slot) : null
}

/**
 * EVERY SHEET RIDES THE SOFTWARE KEYBOARD while one of its own text fields has focus: the strip the keyboard covers
 * (lib/keyboardInset) is drawn as the sheet's last row, so the sheet's buttons sit on the keyboard and its scroller
 * takes what is left above them. The sheet is pinned to the layout viewport's bottom, which the keyboard does not
 * move. Returns how much of the sheet the keyboard covers, 0 with no keyboard up.
 *
 * Until 2026-12-19 this lived in SheetKeyboardFooter, so a sheet page with a field and no buttons under it (the ⋯
 * sheet's Labels, Custom snooze and Goal) never rode the keyboard: iOS panned the page to reveal the field instead,
 * and over a board longer than the screen the board showed between the sheet and the keyboard
 * (colinhacks/frizz#334). Held here, a new sheet with a field cannot leave it out.
 *
 * The strip is that, less the sheet's bottom padding under it (`--sheet-pad`), plus the sheet's own gap
 * (`--sheet-gap`), without which the buttons sat flush on the keys (2026-12-01). The safe area stays under the
 * keyboard, where it belongs.
 *
 * MEASURED FROM THE SHEET'S BOTTOM, NEVER THE STRIP'S. The strip was measured by its own until 2026-12-23. A thread's
 * Rename is a short page reached from a long one, so the keyboard rose while the sheet was still sliding down to it,
 * held at the longer page's height: page, strip and that height were more than the sheet may stand, the strip was
 * pushed out past the sheet's bottom, and it read its own overflow as more keyboard and grew. It took the title and
 * the field with it, and left Save over an empty sheet. A rising keyboard also ends the slide, which no longer knows
 * where the sheet is going.
 */
function useSheetKeyboard(sheet: RefObject<HTMLElement | null>, scroller: HTMLElement | null): number {
  // MEASURED ONLY WHILE ONE OF THE SHEET'S OWN FIELDS HAS FOCUS — the only time a keyboard can be up over it.
  // Measuring from mount read the sheet mid-slide: it enters at translate-y-full, so its bottom sat a whole sheet
  // below the visible band and the "inset" came back as the sheet's own height, which padded the footer with a
  // sheet of empty space.
  const [typing, setTyping] = useState(false)
  useEffect(() => {
    let frame = 0
    const check = () => {
      cancelAnimationFrame(frame)
      // focusout fires before the next element takes focus; read activeElement once it has settled.
      frame = requestAnimationFrame(() => {
        const el = document.activeElement
        // An <input> too: a secret step's box is a password field.
        setTyping((el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && sheet.current?.contains(el) === true)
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
  }, [sheet])
  const inset = useKeyboardInset(sheet, typing)
  useLayoutEffect(() => {
    if (inset > 0 && sheet.current) endSheetSlide(sheet.current)
  }, [inset, sheet])
  // The inset lifts the sheet's contents, so iOS's pan to reveal the field is undone as the composer's is; left
  // alone it slid the sheet and its scrim up off the list behind, which showed between the sheet and the keyboard.
  useUndoKeyboardPan(sheet, true)
  // The strip shortens the scroller from the bottom, so on a sheet taller than what is left the field can end up
  // under it. Scrolled back into the scroller, by only as much as it is hidden. A field taller than the scroller
  // cannot all be shown, so there it is the caret's line that stays in view.
  useLayoutEffect(() => {
    const field = document.activeElement
    if (inset === 0 || !field || !scroller?.contains(field)) return
    const view = scroller.getBoundingClientRect()
    const box = field.getBoundingClientRect()
    const caret = box.height > view.height && field instanceof HTMLTextAreaElement ? caretBox(field) : null
    // The caret is shorter than its line by the leading, half of it on each side.
    const leading = caret ? Math.max(0, parseFloat(getComputedStyle(field).lineHeight) - caret.height) / 2 || 0 : 0
    const [top, bottom] = caret ? [caret.top - leading, caret.top + caret.height + leading] : [box.top, box.bottom]
    if (bottom > view.bottom) scroller.scrollTop += bottom - view.bottom
    else if (caret && top < view.top) scroller.scrollTop -= view.top - top
  }, [inset, scroller])
  return inset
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
