import { proxy } from "valtio"
import type { AccountBackend, DispatchInput } from "@frizz/shared"
import { rpcFor } from "../api/rpc.ts"
import { showToast, store } from "../store.ts"
import { draftKey, draftStore } from "./drafts.ts"
import { encodeAccountPick, type AccountPick } from "./threadAccounts.ts"
import { rememberDispatchedPrompt } from "./dispatchedPrompt.ts"
import { openStartedThread, openStartedThreadOnProject, screenNow } from "./openStartedThread.ts"
import { beginDispatch, dispatchAnswered, dispatchedThreadId, dispatchFailed } from "./pendingDispatch.ts"
import { isProjectsPage } from "./router.ts"
import { runtimeDownloadNote } from "./signIn.ts"
import { bareSlug } from "./threadKey.ts"

// A DISPATCH THAT OUTLIVES THE COMPOSER THAT STARTED IT.
//
// The phone's new-thread page (and the desktop's ⌘K modal) closes the instant the human presses Start, so
// they land straight back on the screen they pressed + from instead of waiting seconds behind a blank box
// for the server to boot the worker. Because the modal unmounts as its exit finishes (~300ms on a phone,
// immediately on a desktop), everything that watches the in-flight RPC — pending rail row, runtime download
// progress, draft restoration, server-side AUTH_REQUIRED recovery, and the completion toast or open — lives
// here at module scope rather than in the form's React state.

export interface StashedDispatchAuth {
  backend: AccountBackend
  project: string | undefined
  promptKey: string
  input: DispatchInput
  submittedDraft: string
  submittedAccount?: AccountPick
  openOnSuccess: boolean
}

/** A server-side AUTH_REQUIRED rejection whose originating form already unmounted (DispatchSignInHost). */
export const dispatchAuthStore = proxy({
  pending: null as StashedDispatchAuth | null,
})

type DownloadableBackend = "claude" | "codex" | "opencode" | "antigravity"
const RUNTIME_DOWNLOAD_POLL_MS = 1000

function downloadableBackend(backend: DispatchInput["backend"]): DownloadableBackend | undefined {
  const b = backend ?? "claude"
  return b === "claude" || b === "codex" || b === "opencode" || b === "antigravity" ? b : undefined
}

let toastTokenSeq = 0

function watchRuntimeDownload(
  backend: DownloadableBackend | undefined,
  isCurrent: () => boolean,
  fetchDownloads: () => ReturnType<ReturnType<typeof rpcFor>["runtimeDownloads"]>,
): () => void {
  if (!backend) return () => {}
  let stopped = false
  let lastNote: string | undefined
  const check = () => {
    void fetchDownloads().then((data) => {
      if (stopped || !isCurrent()) return
      const note = runtimeDownloadNote(backend, data?.[backend])
      if (note && note !== lastNote) {
        lastNote = note
        showToast(note, { spinner: true, sticky: true })
      }
    }).catch(() => {})
  }
  check()
  const timer = globalThis.setInterval(check, RUNTIME_DOWNLOAD_POLL_MS)
  return () => {
    stopped = true
    globalThis.clearInterval(timer)
  }
}

export interface RunThreadDispatchOptions {
  /** Target project slug on Console; undefined on a project's own page (lib/projectScope). */
  project: string | undefined
  promptKey: string
  input: DispatchInput
  submittedDraft: string
  /** The account picked for this thread, which goes back beside the words when the start fails. */
  submittedAccount?: AccountPick
  /** Open the started thread automatically once the board holds it (desktop: true; phone: false). */
  openOnSuccess: boolean
  /** Called once the RPC settles (success or error), for forms that stay mounted (Sidebar, FirstTaskView). */
  onSettled?: () => void
  /** Called on non-auth failure, for forms that stay mounted and show an inline error line. */
  onError?: (error: Error) => void
  /** Called on server-side AUTH_REQUIRED. Return true when the caller is still mounted and handled it. */
  onAuthRequired?: (backend: AccountBackend) => boolean
  /** Test seam for the RPC client. */
  rpcClient?: Pick<ReturnType<typeof rpcFor>, "dispatch" | "runtimeDownloads">
}

/**
 * Start a thread and own its full in-flight lifecycle outside any component tree.
 * The caller clears the draft before calling (or lets this clear it) and may unmount immediately after.
 */
export function runThreadDispatch(opts: RunThreadDispatchOptions): Promise<void> {
  const { project, promptKey, input, submittedDraft, submittedAccount, openOnSuccess, onSettled, onError, onAuthRequired } = opts
  const client = opts.rpcClient ?? rpcFor(project)
  const backend = input.backend ?? "claude"
  const fromProjects = isProjectsPage()
  const boardProject = project ?? store.board?.projectSlug
  const known = new Set((store.board?.threads ?? []).map((t) => t.id))
  const pendingKey = beginDispatch({ project, boardProject, backend, model: input.model ?? "" }, known)
  const screen = screenNow()
  const toastToken = ++toastTokenSeq
  const isCurrentToast = () => toastToken === toastTokenSeq

  showToast("Starting thread…", { spinner: true, sticky: true })
  const stopDownloads = watchRuntimeDownload(downloadableBackend(backend), isCurrentToast, () => client.runtimeDownloads())

  return client.dispatch(input).then(
    (res) => {
      stopDownloads()
      const slug = bareSlug(res.slug)
      const threadId = dispatchedThreadId(project, res.slug)
      dispatchAnswered(pendingKey, res.slug)
      // The thread opens with these words as its first message and the Working row under them, before
      // the session has written them (lib/dispatchedPrompt). Dated now rather than at the click: a first
      // thread can wait minutes on its runtime's download, and the session writes its own copy after this.
      // Record under both the Console key and the bare slug when they differ, so opening the thread from
      // either the Console or its own project board (e.g. via the toast from the Projects page) hits it.
      const startedAt = new Date().toISOString()
      rememberDispatchedPrompt(threadId, input.prompt, startedAt)
      if (slug !== threadId) rememberDispatchedPrompt(slug, input.prompt, startedAt)
      onSettled?.()
      const opened = openOnSuccess && (fromProjects && project ? openStartedThreadOnProject(project, slug) : openStartedThread(threadId, screen))
      if (opened) {
        // The thread opening is the confirmation, so our spinning toast simply goes.
        if (isCurrentToast() && store.toast?.sticky) store.toast = null
      } else {
        showToast("Thread started", {
          link: { label: "Open", slug: fromProjects ? slug : threadId, ...(boardProject ? { project: boardProject } : {}) },
        })
      }
    },
    (err) => {
      stopDownloads()
      dispatchFailed(pendingKey)
      // A submit clears before the RPC starts. Restore only into a still-empty field so retry is
      // effortless without overwriting text typed during the failed request.
      if (!draftStore.get(promptKey)) {
        draftStore.set(promptKey, submittedDraft || input.prompt)
        // And the account it was to start on: a retry that quietly went to the signed-in one is the mistake the
        // pick was made to prevent.
        if (submittedAccount) draftStore.set(draftKey.dispatchAccount(promptKey), encodeAccountPick(submittedAccount))
      }
      onSettled?.()
      const error = err instanceof Error ? err : new Error(String(err))
      // Server-side auth preflight rejection (the client gate can miss on a stale snapshot): open the
      // sign-in modal with the dispatch stashed, instead of a dead-end failure toast. The server created
      // no thread state, and the draft was restored above.
      const auth = /^AUTH_REQUIRED:(claude|codex)$/.exec(error.message)
      if (auth) {
        const authBackend = auth[1] as AccountBackend
        showToast(`Signed out of ${authBackend === "claude" ? "Claude" : "Codex"}`, { duration: 3000 })
        if (!onAuthRequired?.(authBackend)) {
          dispatchAuthStore.pending = {
            backend: authBackend,
            project,
            promptKey,
            input,
            submittedDraft,
            submittedAccount,
            openOnSuccess,
          }
        }
        return
      }
      onError?.(error)
      showToast(`Dispatch failed: ${error.message.slice(0, 80)}`)
    },
  )
}
