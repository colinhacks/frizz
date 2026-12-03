import { useRef, useState, type ReactNode } from "react"
import { Camera, ClipboardPaste, Images } from "lucide-react"
import { ATTACHMENT_ACCEPT } from "@frizz/shared"
import { openNewThread } from "../store.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { canPasteImages, pasteImages } from "../lib/clipboardImages.ts"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"

// A NEW THREAD THAT STARTS WITH A PICTURE — the sheet a long-press on the phone board's + opens (MobileBoard).
// A thread about a screenshot took five taps: the +, the prompt box's attach, "Photos and files", iOS's Photo
// Library, the picture (2026-12-03). Here it is the hold, a row, and the pick; a pasted screenshot needs no pick.
// The rows are the attach tray's (PhoneAttachTray), whose header says why there are these three and no more.
//
// THE SHEET STAYS UP THROUGH THE PICK, as the project sheet's icon row does (MobileProjectActionsSheet): iOS
// opens its picker menu over the row that was tapped, and a cancelled pick leaves the sheet where it was. What
// is picked closes the sheet and opens the new-thread page with it, where the prompt box uploads it and draws
// its chip as it would one attached there (store.ts newThreadIntake). The page opens without the keyboard: a
// pick lands after the tap, and iOS raises a keyboard only inside one, so the prompt waits for a tap.
//
// Every picker is clicked INSIDE the tap, and so is the clipboard read: Safari refuses either any later.

type Row = "files" | "camera" | "paste"

// The phone's other sheets' row (MobileThreadActionsSheet ROW_CLASS).
const ROW_CLASS =
  "flex min-h-[50px] w-full items-center gap-[14px] px-[18px] text-left text-[15.5px] leading-[21px] text-fg outline-none transition-colors active:bg-hover focus-visible:bg-hover disabled:opacity-45"

export function PhoneNewThreadSheet({ onClose }: { onClose: () => void }) {
  const dismiss = useBackDismiss(onClose)
  const files = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  // The clipboard read waits on iOS's Paste callout; a second tap meanwhile would ask twice.
  const [pasting, setPasting] = useState(false)
  // After the sheet's history entry is gone, so the page's own entry is pushed in its place.
  const start = (picked: File[]) => dismiss(() => openNewThread(picked))

  const picker = (input: React.RefObject<HTMLInputElement | null>, props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input
      ref={input}
      type="file"
      className="hidden"
      tabIndex={-1}
      aria-hidden
      {...props}
      onChange={(e) => {
        const picked = e.target.files ? [...e.target.files] : []
        e.target.value = "" // reset, so picking the same file again fires a change
        if (picked.length) start(picked)
      }}
    />
  )

  const paste = async () => {
    setPasting(true)
    const images = await pasteImages()
    setPasting(false)
    if (images.length) start(images)
  }

  const row = (key: Row, icon: ReactNode, label: string, onClick: () => void) => (
    <button type="button" data-new-thread-sheet-row={key} disabled={pasting} onClick={onClick} className={ROW_CLASS}>
      <span aria-hidden className="flex w-[19px] shrink-0 items-center justify-center text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  )

  return (
    <MobileBottomSheet title="New thread with an attachment" onRequestClose={() => dismiss()} dataAttr="data-new-thread-sheet" scrollKey="attach">
      <div className="px-[18px] pb-2.5 pt-1 text-[16px] font-semibold leading-[22px]">New thread with…</div>
      {row("files", <Images size={19} />, "Photos and files", () => files.current?.click())}
      {row("camera", <Camera size={19} />, "Take photo", () => camera.current?.click())}
      {canPasteImages() && row("paste", <ClipboardPaste size={19} />, "Paste image", () => void paste())}
      {picker(files, { accept: ATTACHMENT_ACCEPT, multiple: true })}
      {picker(camera, { accept: "image/*", capture: "environment" })}
    </MobileBottomSheet>
  )
}
