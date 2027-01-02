import { memo, useCallback, useEffect, useRef, useState } from "react"
import { Plus } from "lucide-react"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { openNewThread } from "../store.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { pasteImages } from "../lib/clipboardImages.ts"
import { Z_CHROME } from "../lib/layers.ts"
import { useLongPress } from "../lib/longPress.ts"
import { trackBottomFloat } from "../lib/queueDockInset.ts"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"
import { ATTACH_ROW_CLASS, ATTACH_ROWS, AttachPicker, attachRows, type AttachTrayRow } from "./PhoneAttachTray.tsx"

// THE + (2026-12-02, colinhacks/frizz#175): New, floating over the list's bottom-right corner — above the
// bar on a board (MobileBoard), or over the safe area on the Projects page (ProjectGrid MobileProjectList),
// where a thumb rests. It was the bar's center slot from colinhacks/frizz#91 until then. NOT the accent: a
// permanent yellow disc would out-shout every ask in the list, and the accent means exactly one thing in this
// product. The app's primary-button fill, as the slot's pill was. 56px, 16px clear of the bar or bottom edge
// and of the screen's right edge; the list pads its foot by FAB_CLEARANCE so its last row's right-hand
// reading scrolls out from under it. Its TARGET is bigger than the disc: down to the bar or edge, out to the
// screen's right edge, and FAB_HALO_PX on the two sides that face the list, so a thumb that just misses the
// + does not open the row in the gap around it.
const FAB_PX = 56
const FAB_GAP_PX = 16
const FAB_HALO_PX = 8
export const FAB_CLEARANCE = FAB_PX + FAB_GAP_PX + FAB_HALO_PX

/**
 * The phone's floating + button and its long-press attachment sheet (PhoneNewThreadSheet). Shared by every
 * phone list screen that starts a thread — the board (above its bottom bar) and the Projects page (over the
 * safe area) — so both keep the same tap, hold, hit halo and toast clearance. Memoized, so the board deltas that
 * re-render the board do not draw it again.
 */
export const PhoneNewThreadFab = memo(function PhoneNewThreadFab({ bottomOffset = 0 }: { bottomOffset?: number }) {
  const fabRef = useRef<HTMLButtonElement>(null)
  useEffect(() => (fabRef.current ? trackBottomFloat("phone-new-thread", fabRef.current) : undefined), [])
  // A HOLD ON THE + starts a thread with a picture (PhoneNewThreadSheet): a tap is still a blank one. Not on a
  // read-and-answer session, whose page draws no prompt box to take the picture.
  const [attachSheet, setAttachSheet] = useState(false)
  const readAndAnswer = useReadAndAnswerHost() !== null
  const fabPress = useLongPress(() => { if (!readAndAnswer) setAttachSheet(true) })
  const fabPressRef = fabPress.ref
  const fabRefs = useCallback((el: HTMLButtonElement | null) => {
    fabRef.current = el
    fabPressRef(el)
  }, [fabPressRef])
  return (
    <>
      <button
        {...fabPress}
        ref={fabRefs}
        type="button"
        data-mobile-new-thread
        aria-label="New thread"
        onClick={() => openNewThread(undefined, { typing: !readAndAnswer })}
        // No callout, no text selection: a hold on the + is the attach gesture.
        style={{ WebkitTouchCallout: "none", WebkitUserSelect: "none", userSelect: "none", right: FAB_GAP_PX, bottom: `calc(${bottomOffset + FAB_GAP_PX}px + env(safe-area-inset-bottom))`, width: FAB_PX, height: FAB_PX }}
        className={`button-outline fixed ${Z_CHROME} flex items-center justify-center rounded-full bg-fg text-bg shadow-[0_6px_18px_rgb(0_0_0/0.22)] active:brightness-90`}
      >
        <span aria-hidden className="absolute" style={{ inset: `${-FAB_HALO_PX}px ${-FAB_GAP_PX}px ${-FAB_GAP_PX}px ${-FAB_HALO_PX}px` }} />
        <Plus size={26} strokeWidth={2.2} />
      </button>
      <SheetPresence>{attachSheet ? <PhoneNewThreadSheet onClose={() => setAttachSheet(false)} /> : null}</SheetPresence>
    </>
  )
})

// A NEW THREAD THAT STARTS WITH A PICTURE — the sheet a long-press on the phone board's + opens (MobileBoard).
// A thread about a screenshot took five taps: the +, the prompt box's attach, "Photos and files", iOS's Photo
// Library, the picture (2026-12-03). Here it is the hold, a row, and the pick; a pasted screenshot needs no pick.
// The rows are the attach tray's own list (PhoneAttachTray ATTACH_ROWS), whose header says why there are these
// three and no more.
//
// THE SHEET STAYS UP THROUGH THE PICK, as the project sheet's icon row does (MobileProjectActionsSheet): iOS
// opens its picker menu over the row that was tapped, and a cancelled pick leaves the sheet where it was. What
// is picked closes the sheet and opens the new-thread page with it, where the prompt box uploads it and draws
// its chip as it would one attached there (store.ts newThreadIntake). The page opens without the keyboard: a
// pick lands after the tap, and iOS raises a keyboard only inside one, so the prompt waits for a tap.
//
// Every picker is clicked INSIDE the tap, and so is the clipboard read: Safari refuses either any later.

export function PhoneNewThreadSheet({ onClose }: { onClose: () => void }) {
  const dismiss = useBackDismiss(onClose)
  const inputs = useRef<Partial<Record<AttachTrayRow, HTMLInputElement | null>>>({})
  // The clipboard read waits on iOS's Paste callout; a second tap meanwhile would ask twice.
  const [pasting, setPasting] = useState(false)
  // After the sheet's history entry is gone, so the page's own entry is pushed in its place.
  const start = (picked: File[]) => dismiss(() => openNewThread(picked))

  const paste = async () => {
    setPasting(true)
    const images = await pasteImages()
    setPasting(false)
    if (images.length) start(images)
  }

  return (
    <MobileBottomSheet title="New thread with an attachment" onRequestClose={() => dismiss()} dataAttr="data-new-thread-sheet" scrollKey="attach">
      <div className="px-[18px] pb-2.5 pt-1 text-[16px] font-semibold leading-[22px]">New thread with…</div>
      {attachRows().map(({ key, icon: Icon, label, picker }) => (
        <button
          key={key}
          type="button"
          data-new-thread-sheet-row={key}
          disabled={pasting}
          onClick={picker ? () => inputs.current[key]?.click() : () => void paste()}
          className={ATTACH_ROW_CLASS}
        >
          <span aria-hidden className="flex w-[19px] shrink-0 items-center justify-center text-muted"><Icon size={19} /></span>
          <span className="min-w-0 flex-1 truncate">{label}</span>
        </button>
      ))}
      {ATTACH_ROWS.map(({ key, picker }) => picker && (
        <AttachPicker key={key} inputRef={(el) => { inputs.current[key] = el }} picker={picker} onPicked={start} />
      ))}
    </MobileBottomSheet>
  )
}
