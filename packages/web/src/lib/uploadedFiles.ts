import { useLayoutEffect, useState } from "react"

// THE PICTURES THIS TAB SENT, drawn from the file it still holds. The prompt box's tile showed an attached
// picture through /local-image, which downloaded in full the bytes the phone had just uploaded, for a 44px
// square: a 4 MB photo cost 4 MB more on mobile data (audit 2026-12-04). The tile now draws the File the person
// picked, through an object URL, and /local-image serves only a path this tab did not send (a draft restored
// after a reload, or one from another device).
//
// Kept by the path the board stored it at, a few dozen at a time: a draft can hold twenty pictures picked at once,
// and at 16 the first four of those were downloaded back from the board the moment they landed. A File the picker
// gave is a handle on the disk; a pasted screenshot is its bytes in memory.
const KEPT = 40
const sent = new Map<string, Blob>()

/** Note the file a successful upload stored at `path`, so its tile can draw it without reading it back. */
export function rememberUploadedFile(path: string, file: Blob): void {
  sent.delete(path)
  sent.set(path, file)
  for (const oldest of sent.keys()) {
    if (sent.size <= KEPT) break
    sent.delete(oldest)
  }
}

export function uploadedFile(path: string): Blob | undefined {
  return sent.get(path)
}

/**
 * The URL a tile draws `path` from: an object URL of the file this tab sent there, or `fallback` for any other
 * path. `null` for the one render before the object URL exists, so no request goes out for a file already here;
 * a layout effect makes it before the tile is painted. The URL is revoked when the tile goes away.
 */
export function useUploadedFileUrl(path: string, fallback: string): string | null {
  const file = uploadedFile(path)
  const [url, setUrl] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (!file) return
    const made = URL.createObjectURL(file)
    setUrl(made)
    return () => {
      URL.revokeObjectURL(made)
      setUrl(null)
    }
  }, [file])
  return file ? url : fallback
}
