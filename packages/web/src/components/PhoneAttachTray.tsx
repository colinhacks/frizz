import { forwardRef, useRef, type ReactNode } from "react"
import { Camera, ClipboardPaste, FolderOpen, Images, Loader2 } from "lucide-react"
import { ATTACHMENT_ACCEPT } from "@frizz/shared"
import { showToast } from "../store.ts"

// THE PHONE'S ATTACH TRAY, in the keyboard's place under the composer's tool row (lib/attachTray.ts has
// why, and Composer.tsx the state). Its rows are the three choices iOS's own file menu offers, each a picker
// of its own so a tap goes straight there, plus a paste:
//
//   Photo library — `accept="image/*"`, which iOS opens as the photo picker.
//   Take photo    — `capture="environment"`, which goes straight to the rear camera with no menu first.
//   Choose file   — the composer's own allowlist (ATTACHMENT_ACCEPT), the Files app on iOS.
//   Paste image   — the clipboard's images, read with the async Clipboard API. Hidden where the page cannot
//                   read the clipboard at all (no API, or not a secure context: a phone on the LAN address).
//
// Every picker is clicked INSIDE the tap: Safari refuses a file picker opened any later. What they pick goes
// to the composer's one intake (`onFiles`, Composer's takeFiles), so the chips, the upload and its spinner
// are the same as a paste or a drop. The tray stays open through the pick and the upload, the row that was
// picked saying "Uploading…", as the project sheet's icon row does (MobileProjectActionsSheet).

export type AttachTrayRow = "photos" | "camera" | "files" | "paste"

// The thread sheet's row (MobileThreadActionsSheet ROW_CLASS): a 50px finger target, a 19px icon in a 19px
// column, 14px to its 15.5px label, so the tray reads as the phone's other sheets do.
const ROW_CLASS =
  "flex min-h-[50px] w-full items-center gap-[14px] px-[18px] text-left text-[15.5px] leading-[21px] text-fg outline-none transition-colors active:bg-hover focus-visible:bg-hover disabled:opacity-45"

const canPaste = () => typeof navigator !== "undefined" && typeof navigator.clipboard?.read === "function"

export const PhoneAttachTray = forwardRef<HTMLDivElement, {
  id: string
  height: number
  /** An upload is in flight (from here, or a paste or drop into the box): the rows wait for it. */
  uploading: boolean
  /** The row whose pick is uploading, which says so. */
  uploadingRow: AttachTrayRow | null
  onFiles: (files: File[], row: AttachTrayRow) => void
}>(function PhoneAttachTray({ id, height, uploading, uploadingRow, onFiles }, ref) {
  const photos = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  const files = useRef<HTMLInputElement>(null)

  const picker = (row: AttachTrayRow, input: React.RefObject<HTMLInputElement | null>, props: React.InputHTMLAttributes<HTMLInputElement>) => (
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
        if (picked.length) onFiles(picked, row)
      }}
    />
  )

  const paste = async () => {
    try {
      const items = await navigator.clipboard.read()
      const images: File[] = []
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith("image/"))
        // No name: the intake names a nameless image by its type (`pasted.png`), as it does a pasted screenshot.
        if (type) images.push(new File([await item.getType(type)], "", { type }))
      }
      if (images.length) onFiles(images, "paste")
      else showToast("There's no image on the clipboard")
    } catch (error) {
      // Refused: iOS's Paste callout dismissed, or the browser's permission denied.
      showToast(error instanceof DOMException && error.name === "NotAllowedError"
        ? "Frizz wasn't allowed to read the clipboard"
        : "Couldn't read the clipboard")
    }
  }

  const row = (key: AttachTrayRow, icon: ReactNode, label: string, onClick: () => void) => {
    const busy = uploading && uploadingRow === key
    return (
      <button
        type="button"
        data-attach-tray-row={key}
        // Busy, not disabled, on the row that is uploading: a disabled row is drawn at 45%, and "Uploading…"
        // is what it has to say. The others are disabled: the intake takes one batch at a time.
        disabled={uploading && !busy}
        aria-disabled={busy || undefined}
        onClick={() => { if (!uploading) onClick() }}
        className={ROW_CLASS}
      >
        <span aria-hidden className="flex w-[19px] shrink-0 items-center justify-center text-muted">
          {busy ? <Loader2 size={19} className="animate-spin" /> : icon}
        </span>
        <span className="min-w-0 flex-1 truncate">{busy ? "Uploading…" : label}</span>
      </button>
    )
  }

  return (
    <div
      ref={ref}
      id={id}
      data-attach-tray
      role="group"
      aria-label="Attach"
      // Focused when it opens: that is what takes the focus off the prompt and puts the keyboard away, and it
      // gives an Escape typed on a hardware keyboard somewhere to land that the composer can claim
      // (Composer.tsx, and ThreadSheet's `data-claims-escape`).
      tabIndex={-1}
      data-claims-escape
      style={{ height }}
      className="shrink-0 overflow-y-auto overscroll-contain border-t border-border bg-panel pt-1.5 outline-none scrollbar-none"
    >
      {row("photos", <Images size={19} />, "Photo library", () => photos.current?.click())}
      {row("camera", <Camera size={19} />, "Take photo", () => camera.current?.click())}
      {row("files", <FolderOpen size={19} />, "Choose file", () => files.current?.click())}
      {canPaste() && row("paste", <ClipboardPaste size={19} />, "Paste image", () => void paste())}
      {picker("photos", photos, { accept: "image/*", multiple: true })}
      {picker("camera", camera, { accept: "image/*", capture: "environment" })}
      {picker("files", files, { accept: ATTACHMENT_ACCEPT, multiple: true })}
    </div>
  )
})
