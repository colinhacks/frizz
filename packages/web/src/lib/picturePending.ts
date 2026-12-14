import { useCallback, useState } from "react"
import { PICTURE_PENDING } from "../components/ImageFrame.tsx"

// ONE WAIT PER FILE, ON ONE CLOCK (ImageFrame PICTURE_PENDING, styles.css `.picture-pending`). A picture's
// placeholder is a CSS animation on its `<img>`, and a CSS animation starts when its element does, so every
// remount started it over: a gallery that went from rows to a strip while its files were still on the way
// dropped every bone from fully shown back to clear, and two pictures that began waiting at different
// moments breathed out of step (colinhacks/frizz#293's review, 2026-12-14). So the animations are moved onto
// shared start times once they exist. The fade-in starts when this FILE began to be waited for, which
// outlives the element: a remount in the middle of a wait carries on from where the last one got to, and a
// wait already past the fade shows the bone at once. The breath starts at the page's time origin, as every
// Bone's does (Skeleton.tsx), so every placeholder on the page breathes in one phase.
//
// React's pictures call this as their element mounts, before it paints (usePictureWait). The Markdown
// pictures are HTML strings with no mount to hook, so the delegated `animationstart` listener calls it
// for them (lib/local-file-links.ts): a frame later than React's, which only matters when one remounts
// mid-wait, and a Markdown picture only remounts when its message's HTML is drawn again.

const waits = new Map<string, number>()
// A board stays open for days; a wait that never ended (its picture unmounted before it loaded) is dropped
// with the oldest.
const REMEMBERED = 500

/** Puts a waiting picture's placeholder animations on the shared clock. `key` names the file. */
export function holdPictureWait(img: Element, key: string): void {
  if (!img.classList.contains(PICTURE_PENDING) || typeof img.getAnimations !== "function") return
  let since = waits.get(key)
  if (since === undefined) {
    since = document.timeline.currentTime === null ? performance.now() : Number(document.timeline.currentTime)
    waits.set(key, since)
    if (waits.size > REMEMBERED) waits.delete(waits.keys().next().value!)
  }
  for (const animation of img.getAnimations()) {
    if (!(animation instanceof CSSAnimation)) continue
    if (animation.animationName === "skeleton-breathe") animation.startTime = 0
    else if (animation.animationName.startsWith("picture-pending-")) animation.startTime = since
  }
}

/** The file has arrived: the next wait for it is a fresh one, and starts from clear. */
export function endPictureWait(key: string): void {
  waits.delete(key)
}

/**
 * A React picture's side of the wait: whether it is still pending, a ref that puts its placeholder on the
 * shared clock as it mounts, and what its `load` calls.
 */
export function usePictureWait(key: string): { pending: boolean; ref: (el: Element | null) => void; loaded: () => void } {
  const [pending, setPending] = useState(true)
  const ref = useCallback((el: Element | null) => {
    if (el) holdPictureWait(el, key)
  }, [key])
  const loaded = useCallback(() => {
    endPictureWait(key)
    setPending(false)
  }, [key])
  return { pending, ref, loaded }
}
