import { draftStore } from "../lib/drafts.ts"
import { SharedDraftSync } from "../lib/sharedDrafts.ts"
import { rpc } from "./rpc.ts"

// This page's half of the prompt-box drafts shared between devices (lib/sharedDrafts.ts). `rpc` is the
// page's own project, or on the Console the launching one; the store is machine-wide, so either answers.
const origin = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : Math.random().toString(36).slice(2)
export const sharedDraftSync = new SharedDraftSync(draftStore, () => rpc, origin)

/**
 * Start sending and taking the shared draft. Settled again whenever the page comes back to the front, as
 * well as on each socket (re)connect (socket.ts, consoleFeed.ts): a phone in a pocket has no socket, and a
 * page on the SSE fallback never hears the push.
 */
export function startSharedDraftSync(): void {
  sharedDraftSync.start()
  if (typeof document === "undefined") return
  // Only on coming back from hidden, not on every window focus: a page in front has its socket, which
  // pushes every change, and a read per click between windows would be one more request for nothing.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void sharedDraftSync.reconcile()
  })
}
