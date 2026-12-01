// WHETHER THE TRANSCRIPT'S VIRTUALIZER TAKES ITS iOS PATH. TanStack Virtual (virtual-core's
// `isIOSWebKit`) saves up the scroll corrections it would make during a scroll on an iPhone or iPad,
// because Safari runs a flick's glide itself and drops a scroll position the page writes during it. What
// the transcript does about that (ChatView, "THE ROWS ABOVE, MEASURED BEFORE THE READER REACHES THEM")
// has to agree with the library on which browsers those are, so this is its test, word for word: an
// iPhone, iPod or iPad by name, or an iPad that calls itself a Mac and has a touch screen.
let cached: boolean | undefined

export function isIOSWebKit(): boolean {
  if (cached !== undefined) return cached
  if (typeof navigator === "undefined") return (cached = false)
  if (/iP(hone|od|ad)/.test(navigator.userAgent)) return (cached = true)
  return (cached = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 0)
}
