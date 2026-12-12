import { useEffect } from "react"
import { browserStorage, draftStore } from "../lib/drafts.ts"
import { browserDraftOrigin, DRAFT_ORIGIN_STORAGE_KEY, SharedDraftSync } from "../lib/sharedDrafts.ts"
import { rpc } from "./rpc.ts"
import { readAndAnswerHost, useReadAndAnswerHost } from "./supervisorStatus.ts"

// This page's half of the drafts shared between devices (lib/sharedDrafts.ts). `rpc` is the page's own
// project, or on the Console the launching one; the store is machine-wide, so either answers.
const mint = () => (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : Math.random().toString(36).slice(2))
const origin = browserDraftOrigin(browserStorage("localStorage"), mint)
export const sharedDraftSync = new SharedDraftSync(draftStore, () => rpc, origin)
// A session limited to reading and answering may not write drafts (server remote-gate.ts), and a page on a
// public name does not know yet which it is, so it writes none until the supervisor says (readAndAnswerHost).
sharedDraftSync.setWritable(readAndAnswerHost(undefined, typeof location === "undefined" ? undefined : location.href) === null)

/** Keeps `sharedDraftSync` writing only where the session may (components/PageHosts.tsx mounts it). */
export function useSharedDraftWrites(): void {
  const limited = useReadAndAnswerHost() !== null
  useEffect(() => sharedDraftSync.setWritable(!limited), [limited])
}

/**
 * Start sending and taking the shared draft. Settled again whenever the page comes back to the front, as
 * well as on each socket (re)connect (socket.ts, consoleFeed.ts): a phone in a pocket has no socket, and a
 * page on the SSE fallback never hears the push.
 */
export function startSharedDraftSync(): void {
  sharedDraftSync.start()
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    // Two cold tabs opening on empty storage can each mint an origin before the other's lands; adopting the
    // winner keeps both sending under one origin and ignoring each other's echoes.
    window.addEventListener("storage", (event) => {
      if (event.key === DRAFT_ORIGIN_STORAGE_KEY && event.newValue) sharedDraftSync.adoptOrigin(event.newValue)
    })
  }
  if (typeof document === "undefined") return
  // Only on coming back from hidden, not on every window focus: a page in front has its socket, which
  // pushes every change, and a read per click between windows would be one more request for nothing.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void sharedDraftSync.reconcile()
  })
}
