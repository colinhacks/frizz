// BACK TO THE TOP OF A THREAD. On a phone the transcript is a panel that scrolls inside the page, and
// iOS's tap on the status bar scrolls only the page's own scroll, so it never reached the transcript.
// The page hears nothing of that tap either. The phone header's tap stands in for it
// (MobileThreadHeader), and the transcript answers it (ChatView), the way it answers a reader's scroll.
export const TRANSCRIPT_TOP_EVENT = "frizz:transcript-top"

/** Scroll the transcript of the thread `from` sits in to the top of what is loaded. */
export function scrollTranscriptToTop(from: Element): void {
  from.closest("[data-thread-surface]")?.querySelector("[data-drawer-transcript-scroll]")?.dispatchEvent(new Event(TRANSCRIPT_TOP_EVENT))
}
