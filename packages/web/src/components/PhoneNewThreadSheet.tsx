import { useRef, useState } from "react"
import { openNewThread } from "../store.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { pasteImages } from "../lib/clipboardImages.ts"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"
import { ATTACH_ROW_CLASS, ATTACH_ROWS, AttachPicker, attachRows, type AttachTrayRow } from "./PhoneAttachTray.tsx"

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
