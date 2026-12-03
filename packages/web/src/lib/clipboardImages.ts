import { showToast } from "../store.ts"

// THE CLIPBOARD'S IMAGES, for a phone's "Paste image" rows: the composer's attach tray (PhoneAttachTray) and the
// board's new-thread sheet (PhoneNewThreadSheet). Read with the async Clipboard API, which iOS asks about with
// its own Paste callout, so it is called INSIDE the tap.

/** False where the page cannot read the clipboard at all (no API, or not a secure context: a phone on the LAN
 *  address), so the row is not drawn. */
export const canPasteImages = () => typeof navigator !== "undefined" && typeof navigator.clipboard?.read === "function"

/** The clipboard's images, or none, with a toast saying why. */
export async function pasteImages(): Promise<File[]> {
  try {
    const items = await navigator.clipboard.read()
    const images: File[] = []
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith("image/"))
      // No name: the intake names a nameless image by its type (`pasted.png`), as it does a pasted screenshot.
      if (type) images.push(new File([await item.getType(type)], "", { type }))
    }
    if (!images.length) showToast("There's no image on the clipboard")
    return images
  } catch (error) {
    // Refused: iOS's Paste callout dismissed, or the browser's permission denied.
    showToast(error instanceof DOMException && error.name === "NotAllowedError"
      ? "Frizz wasn't allowed to read the clipboard"
      : "Couldn't read the clipboard")
    return []
  }
}
