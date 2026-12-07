import { useCallback, useEffect, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type Settings } from "@frizz/shared"
import { isRetryableRpcError, launchingRpc, rpcFor } from "../api/rpc.ts"
import { projectSlug } from "../lib/base-path.ts"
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
export type SettingsWrite = {
  project: string | undefined
  settings: Settings
  /**
   * The project the write is FOR, fixed when it was queued: the scope's, else the page's, else null for the
   * Console's own (the launching project). `project` undefined means "this page's", which a retry that fires
   * after the page moved to another project would read as that one, and post one project's whole settings to
   * another (Pullfrog on colinhacks/frizz#254). Absent: `project` as it stands.
   */
  where?: string | null
}

/** Where a write queued now for `project` goes (`SettingsWrite.where`). */
export const writeTarget = (project: string | undefined): string | null => project ?? projectSlug() ?? null

/**
 * Whether a failed save is sent again. Only a failure the RPC layer certifies as side-effect-free, a few
 * times, and never once a newer save was queued after it: every payload is a whole Settings object, so the
 * replay would land after the newer one and undo it. "Newer" counts a save already handed to the chain, not
 * only one still debouncing: toggling a switch on and off while Frizz was unreachable stored the first value
 * (Pullfrog on colinhacks/frizz#254).
 */
/** The key a project's saves are counted under: `undefined` is this page's own project. */
const projectKey = (project: string | undefined) => project ?? ""

/**
 * Which save is each project's newest. A save to one project supersedes nothing of another's. One for the
 * whole page, not per surface: a refused save keeps its retry after its drawer closes, and a reopened
 * drawer's newer save must still win over it (Pullfrog on colinhacks/frizz#254).
 */
export class SaveSequence {
  private readonly newest = new Map<string, number>()
  private sent = 0
  private launcher: string | undefined
  /**
   * The launching project's slug, once known. Its saves come two ways, the Console's bare routes (`undefined`)
   * and its own page's named ones, and they are one project: a Console retry overwrote a newer save made on
   * the launching project's page (Pullfrog on colinhacks/frizz#254). A bare save numbered before it was known
   * carries over, so ids stay comparable.
   */
  setLauncher(slug: string): void {
    if (this.launcher !== undefined) return
    this.launcher = slug
    const bare = this.newest.get("")
    if (bare !== undefined) this.newest.set(slug, Math.max(bare, this.newest.get(slug) ?? 0))
    this.newest.delete("")
  }
  private key(project: string | undefined): string {
    const key = projectKey(project)
    return key === "" && this.launcher !== undefined ? this.launcher : key
  }
  /** Number a save as its project's newest. */
  begin(project: string | undefined): number {
    const id = ++this.sent
    this.newest.set(this.key(project), id)
    return id
  }
  isNewest(project: string | undefined, id: number): boolean {
    return this.newest.get(this.key(project)) === id
  }
  same(a: string | undefined, b: string | undefined): boolean {
    return this.key(a) === this.key(b)
  }
}

const saveSequence = new SaveSequence()

/**
 * Learn the launching project's slug the first time a Console write needs it: its bare board names it
 * (BoardSnapshot.projectSlug), and nothing else on the Console does. Once per page once it names one. Resolves
 * whether a Console retry may go ahead: the slug is known, or the board names none, so no named page of the
 * launching project can have saved after it; a failed lookup, and one that named none, are asked again by
 * the next caller (Pullfrog on colinhacks/frizz#254: a cached slugless answer stopped every later retry).
 */
let launcherLookup: Promise<boolean> | null = null
function learnLauncher(): Promise<boolean> {
  launcherLookup ??= launchingRpc.board().then(
    (board) => {
      if (board.projectSlug) saveSequence.setLauncher(board.projectSlug)
      else launcherLookup = null
      return true
    },
    () => {
      launcherLookup = null
      return false
    },
  )
  return launcherLookup
}

export function mayReplaySave(error: unknown, { superseded, retries }: { superseded: boolean; retries: number }): boolean {
  return !superseded && isRetryableRpcError(error) && retries < MAX_RETRIES
}

/** The settings read for `project` (undefined: this page's), and the cache entry it lives in. */
export function settingsQuery(project: string | undefined) {
  return { queryKey: scopedKey(["settingsGet"], project), queryFn: () => rpcFor(project).settingsGet() }
}

/** One settings write, to the project it was queued for. */
export function writeSettings({ project, settings, where }: SettingsWrite): Promise<Settings> {
  if (where === undefined) return rpcFor(project).settingsSet(settings)
  // null: the Console's own, the launching project, held there however the page has moved since.
  return (where === null ? launchingRpc : rpcFor(where)).settingsSet(settings)
}

/**
 * Every settings write on the page, one after another, whichever surface made it. Each payload is a whole
 * Settings object, so two writes for a project that land out of order leave the older one stored; a chain per
 * surface let a closed drawer's retry, still in flight, land after the reopened drawer's newer save
 * (Pullfrog on colinhacks/frizz#254).
 */
let writes: Promise<unknown> = Promise.resolve()
/** What a write skipped at its turn resolves to: a newer one for its project was queued meanwhile. */
const SKIPPED = Symbol("skipped")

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
  const inflight = useRef(0)
  const linger = useRef<number | undefined>(undefined)
  // How often each project's failed save was sent again, keyed by `projectKey`. Per project, because the
  // Console keeps this hook while the prompt box's chip moves between projects; which save is newest is
  // the page-wide `saveSequence`.
  const retries = useRef(new Map<string, number>())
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
    // Counted under the project the write is for, so the page's own project and a scope naming it are one.
    const target = (write: SettingsWrite) => (write.where === undefined ? write.project : (write.where ?? undefined))
    const key = projectKey(target(next))
    const mine = saveSequence.begin(target(next))
    // A newer value for the same project, debouncing or already sent, supersedes this payload entirely, so
    // sending or replaying the stale one would undo the newer edit.
    const superseded = () => !saveSequence.isNewest(target(next), mine) || (pending.current !== null && saveSequence.same(target(pending.current), target(next)))
    inflight.current += 1
    setState("saving")
    const chained = writes.then<Settings | typeof SKIPPED>(() => (superseded() ? SKIPPED : writeRef.current.mutateAsync(next)))
    writes = chained.catch(() => {})
    void chained
      .then((saved) => {
        inflight.current -= 1
        if (saved === SKIPPED) return
        // Publish the server's validated copy rather than racing queued writes with a refetch. A write for
        // "this page's" project lands in the bare cache entry only while the page is still that project.
        if (next.project !== undefined || next.where === undefined || (projectSlug() ?? null) === next.where) {
          queryClient.setQueryData(settingsQuery(next.project).queryKey, saved)
        }
        retries.current.delete(key)
        if (inflight.current > 0 || pending.current) return
        setState("saved")
        if (linger.current !== undefined) window.clearTimeout(linger.current)
        linger.current = window.setTimeout(() => setState("idle"), SAVED_LINGER_MS)
      })
      .catch((error: unknown) => {
        inflight.current -= 1
        setState("error")
        // Its own timer, not the debounce's: a save for another project may be debouncing meanwhile, and
        // putting this one in `pending` would drop it. It outlives the surface (a drawer closed before the
        // refusal arrived still saves the edit), and checks again before it sends: a newer save from any
        // surface, a reopened drawer's included, wins.
        const replay = () => {
          const tries = retries.current.get(key) ?? 0
          if (!mayReplaySave(error, { superseded: superseded(), retries: tries })) return
          retries.current.set(key, tries + 1)
          window.setTimeout(async () => {
            // A Console write cannot tell whether the launching project's own page saved after it until it
            // knows which project that is, so it waits for that, and tries again later while the lookup
            // fails too: replayed blind, it overwrote the newer save (Pullfrog on colinhacks/frizz#254).
            if (next.where === null && !(await learnLauncher())) return replay()
            if (!superseded()) sendRef.current(next)
          }, RETRY_DELAY_MS)
        }
        replay()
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
      pending.current = { project, settings, where: writeTarget(project) }
      if (pending.current.where === null) void learnLauncher()
      retries.current.delete(projectKey(writeTarget(project) ?? undefined))
      if (timer.current !== undefined) window.clearTimeout(timer.current)
      timer.current = undefined
      if (!debounce) return flush()
      timer.current = window.setTimeout(flush, SAVE_DEBOUNCE_MS)
    },
    [flush, project],
  )

  useEffect(
    () => () => {
      flush()
      if (linger.current !== undefined) window.clearTimeout(linger.current)
    },
    [flush],
  )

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
