import { useCallback, useEffect, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type Settings } from "@frizz/shared"
import { isRetryableRpcError, rpcFor } from "../api/rpc.ts"
import { scopedKey, useProjectScope } from "../lib/projectScope.tsx"

// Every settings control WRITES AS YOU TOUCH IT — there is no Save button and no Cancel. A picker or a
// toggle persists on the click; a textarea persists this long after the last keystroke, so a long
// prompt is one write instead of one per character.
const SAVE_DEBOUNCE_MS = 500
// How long "Saved" lingers before the status goes quiet again.
const SAVED_LINGER_MS = 1600
// A REPLAYABLE failure — a mutation refused because Frizz is mid-update — is worth waiting out rather
// than reporting. A promotion takes a few seconds; six tries covers it without becoming a poller.
const RETRY_DELAY_MS = 2000
const MAX_RETRIES = 6

export type SaveState = "idle" | "saving" | "saved" | "error"

// The mutation key every settings write carries. A surface that dispatches a worker off the settings
// (the new-thread composer, the GitHub picker) gates on `useIsMutating({ mutationKey: SETTINGS_WRITE_KEY })`
// so a save still in flight — a compaction window picked a moment ago, a prompt edit flushed by closing
// its popover — lands before the dispatch that would read it.
export const SETTINGS_WRITE_KEY = ["settingsSet"] as const

// WHOSE SETTINGS. The agent settings a surface edits — permissions, the prompt cache tier, the
// compaction windows — are stored PER PROJECT (server/settings.ts: only notifications, the file opener
// and the rail are machine-wide), and a dispatch runs under its own project's. So a surface inside a
// <ProjectScope> reads and writes THAT project's: on the Console that is the prompt box's chip, whose
// gear otherwise showed and rewrote the launching project's permission while the thread it was about to
// start ran under another. With no scope — a project's own page, the Settings drawer — it is the page's
// project, as it always was, under the same bare key.
export type SettingsWrite = { project: string | undefined; settings: Settings }

/**
 * Whether a failed save is sent again. Only a failure the RPC layer certifies as side-effect-free, a few
 * times, and never once a newer save was queued after it: every payload is a whole Settings object, so the
 * replay would land after the newer one and undo it. "Newer" counts a save already handed to the chain, not
 * only one still debouncing: toggling a switch on and off while Frizz was unreachable stored the first value
 * (Pullfrog on colinhacks/frizz#254).
 */
/** The key a project's saves are counted under: `undefined` is this page's own project. */
const projectKey = (project: string | undefined) => project ?? ""

/** Which save is each project's newest. A save to one project supersedes nothing of another's. */
export class SaveSequence {
  private readonly newest = new Map<string, number>()
  private sent = 0
  /** Number a save as its project's newest. */
  begin(project: string | undefined): number {
    const id = ++this.sent
    this.newest.set(projectKey(project), id)
    return id
  }
  isNewest(project: string | undefined, id: number): boolean {
    return this.newest.get(projectKey(project)) === id
  }
}

export function mayReplaySave(error: unknown, { superseded, retries }: { superseded: boolean; retries: number }): boolean {
  return !superseded && isRetryableRpcError(error) && retries < MAX_RETRIES
}

/** The settings read for `project` (undefined: this page's), and the cache entry it lives in. */
export function settingsQuery(project: string | undefined) {
  return { queryKey: scopedKey(["settingsGet"], project), queryFn: () => rpcFor(project).settingsGet() }
}

/** One settings write, to the project it was queued for. */
export function writeSettings({ project, settings }: SettingsWrite): Promise<Settings> {
  return rpcFor(project).settingsSet(settings)
}

// The write side of every settings surface — the drawer and the in-context popovers alike. Three
// invariants, all silent when broken:
//
//  - WRITES ARE SERIALIZED. Every payload is a WHOLE Settings object, so two overlapping requests that
//    land out of order leave the server holding the older snapshot. Chaining each write onto the
//    previous one's settled promise makes the last thing touched the last thing stored.
//  - A PENDING DEBOUNCE IS FLUSHED ON UNMOUNT. Otherwise the last half-second of typing dies with the
//    surface — precisely the keystrokes the Save button used to capture.
//  - A RETRYABLE FAILURE IS RETRIED. Removing the Save button also removed the operator's way to try
//    again, so the one failure the RPC layer certifies as side-effect-free — `isRetryableRpcError`,
//    which the composer already leans on during a control-plane restart — has to be replayed here.
//    Anything else is AMBIGUOUS (it may have landed) and must be reported, never re-sent.
//
// Each write carries the project it was QUEUED for, so a debounce still pending when the scope moves
// lands where it was typed (and is flushed first, rather than replaced by the next project's value).
export function useSettingsAutosave() {
  const project = useProjectScope()
  const [state, setState] = useState<SaveState>("idle")
  const pending = useRef<SettingsWrite | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const inflight = useRef(0)
  const linger = useRef<number | undefined>(undefined)
  // Per project, keyed by `projectKey`: how often its failed save was sent again, and which send is its newest,
  // so a failed save knows whether a newer one for the same project followed it (`mayReplaySave`). Per
  // project, because the Console keeps this hook while the prompt box's chip moves between projects, and
  // a save to one project supersedes nothing of another's (Pullfrog on colinhacks/frizz#254).
  const retries = useRef(new Map<string, number>())
  const sequence = useRef(new SaveSequence())
  // Each project's retry still waiting on its timer. Closing the surface sends it at once, as the debounce
  // is flushed: a timer left running fired after the reopened drawer saved a newer value, and the stale
  // payload wrote last (Pullfrog on colinhacks/frizz#254).
  const owed = useRef(new Map<string, { timer: number; next: SettingsWrite }>())
  // Closed: nothing retries after that, since only an open surface can tell its saves apart from the next
  // surface's. A reopened drawer reads what the server holds.
  const closed = useRef(false)
  // `send` schedules its own retry, so it needs a handle to itself that doesn't make the callback
  // depend on its own identity. Assigned immediately below.
  const sendRef = useRef<(next: SettingsWrite) => void>(() => {})
  // A react-query mutation rather than a bare RPC so the write is visible to `useIsMutating` — and it
  // stays in the mutation cache after this surface unmounts, so a flush-on-close is still counted.
  const write = useMutation({ mutationKey: [...SETTINGS_WRITE_KEY], mutationFn: writeSettings })
  const writeRef = useRef(write)
  writeRef.current = write
  const queryClient = useQueryClient()

  const send = useCallback((next: SettingsWrite) => {
    const key = projectKey(next.project)
    const mine = sequence.current.begin(next.project)
    const waiting = owed.current.get(key)
    if (waiting) {
      // This send is newer than the retry it would have been.
      window.clearTimeout(waiting.timer)
      owed.current.delete(key)
    }
    // A newer value for the same project, debouncing or already chained, supersedes this payload entirely,
    // so replaying the stale one would undo the newer edit.
    const superseded = () => !sequence.current.isNewest(next.project, mine) || (pending.current !== null && projectKey(pending.current.project) === key)
    inflight.current += 1
    setState("saving")
    chain.current = chain.current
      .then(() => writeRef.current.mutateAsync(next))
      .then((saved) => {
        // Publish the server's validated copy rather than racing queued writes with a refetch.
        queryClient.setQueryData(settingsQuery(next.project).queryKey, saved)
        inflight.current -= 1
        retries.current.delete(key)
        if (inflight.current > 0 || pending.current) return
        setState("saved")
        if (linger.current !== undefined) window.clearTimeout(linger.current)
        linger.current = window.setTimeout(() => setState("idle"), SAVED_LINGER_MS)
      })
      .catch((error: unknown) => {
        inflight.current -= 1
        setState("error")
        const tries = retries.current.get(key) ?? 0
        if (closed.current || !mayReplaySave(error, { superseded: superseded(), retries: tries })) return
        retries.current.set(key, tries + 1)
        // Its own timer, not the debounce's: a save for another project may be debouncing meanwhile, and
        // putting this one in `pending` would drop it.
        const timer = window.setTimeout(() => {
          owed.current.delete(key)
          if (!superseded()) sendRef.current(next)
        }, RETRY_DELAY_MS)
        owed.current.set(key, { timer, next })
      })
  }, [])
  sendRef.current = send

  const flush = useCallback(() => {
    if (timer.current !== undefined) window.clearTimeout(timer.current)
    timer.current = undefined
    const next = pending.current
    if (!next) return
    pending.current = null
    send(next)
  }, [send])

  const queue = useCallback(
    (settings: Settings, debounce = false) => {
      if (pending.current && pending.current.project !== project) flush()
      pending.current = { project, settings }
      retries.current.delete(projectKey(project))
      if (timer.current !== undefined) window.clearTimeout(timer.current)
      timer.current = undefined
      if (!debounce) return flush()
      timer.current = window.setTimeout(flush, SAVE_DEBOUNCE_MS)
    },
    [flush, project],
  )

  useEffect(() => {
    // Set on mount as well as cleared on close, so a remount (React's development double mount) reopens it.
    closed.current = false
    return () => {
      closed.current = true
      // Owed retries first, then the debounce: a project's pending edit is newer than its retry, so that
      // retry is dropped rather than sent after it.
      for (const [key, { timer, next }] of [...owed.current]) {
        window.clearTimeout(timer)
        owed.current.delete(key)
        if (pending.current === null || projectKey(pending.current.project) !== key) sendRef.current(next)
      }
      flush()
      if (linger.current !== undefined) window.clearTimeout(linger.current)
    }
  }, [flush])

  return { state, queue, flush }
}

// A settings surface's whole read/write loop: the server's copy seeds a local draft ONCE, and every
// change renders first and persists second through the autosave above. The draft is never re-seeded
// afterwards: every save publishes the stored value straight into the query cache, so a later fetch
// can only agree with what is here. `debounce` is for the free-text fields alone — a picker or a
// toggle is a single discrete intent and writes on the spot.
//
// The draft belongs to the project it was seeded from: when the scope moves (the Console's chip), the
// old project's draft is not shown for the new one, and the new project's copy seeds it afresh.
export function useSettingsDraft() {
  const project = useProjectScope()
  const settings = useQuery(settingsQuery(project))
  const [held, setHeld] = useState<{ project: string | undefined; settings: Settings } | null>(() =>
    settings.data ? { project, settings: settings.data } : null,
  )
  const draft = held && held.project === project ? held.settings : null
  const { state, queue, flush } = useSettingsAutosave()

  useEffect(() => {
    if (settings.data && !draft) setHeld({ project, settings: settings.data })
  }, [settings.data, draft, project])

  const update = useCallback(
    (next: Settings, opts?: { debounce?: boolean }) => {
      setHeld({ project, settings: next })
      queue(next, opts?.debounce)
    },
    [queue, project],
  )

  return { draft, update, saveState: state, flush }
}

// The whole account of persistence, now that no button carries it. Quiet by design: the form writes
// itself, so the only states worth a word are the write in flight, the moment it lands, and the one
// that matters — a write that did NOT land, in the accent that means "this wants you".
export function SaveStatus({ state }: { state: SaveState }) {
  if (state === "idle") return null
  if (state === "error") return <span className="text-[11px] font-normal text-accent">Couldn't save</span>
  return (
    <span className={`text-[11px] font-normal ${state === "saved" ? "text-muted-70" : "text-muted"}`}>
      {state === "saving" ? "Saving…" : "Saved"}
    </span>
  )
}
