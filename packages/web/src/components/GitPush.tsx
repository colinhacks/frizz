import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUp, Check, ChevronLeft, Loader2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useLocation } from "react-router"
import type { DispatchInput, GitPushCommit, GitPushState, ProjectCard } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { relativeAge } from "../lib/activityTime.ts"
import { isConsolePath, projectSlug } from "../lib/base-path.ts"
import { useConsoleProjectList } from "../lib/consoleProjects.ts"
import { ProjectScope, scopedKey, useProjectScope, useRpc } from "../lib/projectScope.tsx"
import { useProjectCounts, useProjectsList } from "../lib/projectsQueries.ts"
import { showToast } from "../store.ts"
import { useDispatchProfile } from "../hooks/useDispatchProfile.ts"
import { openStartedThread, screenNow } from "../lib/openStartedThread.ts"
import { dispatchedThreadId } from "../lib/pendingDispatch.ts"
import { ProjectSquare } from "./ProjectRail.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "./ui/Popover.tsx"

// THE PUSH BUTTON (server git-push.ts, colinhacks/frizz#218, 2026-12-03). A project whose instructions say
// "commit locally" leaves its threads' work unpushed, and pushing it took a terminal or a model turn. Two
// doors, one panel:
//
//  - the STATUS ROW CHIP (`main ↑4`), for the project's own checkout: unpushed commits belong to the
//    checkout, not to any thread, and the status row is the project's. It shows only while there is
//    something to push, so the row looks as it always did otherwise. A phone has no status row, so the
//    chip rides its board header;
//  - a REGISTERED WORKTREE'S line at the head of its Changes group on the thread rail, for branch-per-thread
//    work. A branch with nowhere to push shows nothing: in a checkout whose worktrees are local branches by
//    design, a line saying so under every one of them was noise.
//
// All projects draws the chip twice over: on each project's header in By project, inside that project's
// scope, and once in the status row for every project at once, since By status has no project headers and
// By project shows one only for a project with rows.
//
// Frizz pushes only where a plain `git push` would, as a fast-forward, and never merges. A branch that is
// behind its destination gets no push button: the panel offers a thread to merge and push instead. A push
// refused because the remote moved fetches that branch (git-push.ts), so the panel turns into that offer. A read-and-answer remote session sees the panel without either button
// (remote-gate.ts `gitPush: "full"`).
//
// A PROJECT CAN SWITCH IT OFF ("Hide for this project"; the project menu's "Show push button" brings it
// back). One that lands on a local `main` and pushes only at release would otherwise wear `main ↑N` all day.
// The server then reads nothing for it (router `gitPushState`).

// HOW OFTEN IT LOOKS (2026-12-04, from the mobile data audit: every poll is a round trip through the relay on
// a phone, and git processes on the computer). Commits come from threads, so the state is read again when a
// thread's turn ends anywhere (`useTurnEndRefresh`, off the rail's counts, which are polled anyway), after a
// push, and when the window gets focus; the timer is only the backstop for a commit made outside Frizz. All
// projects reads every project in ONE request (router `gitPushStates`), and that answer also fills each By
// project header's chip, which then does not poll on its own.
const POLL_MS = 3 * 60_000
/** While a push runs on after its request answered (an SSH agent waiting on a fingerprint). */
const RUNNING_POLL_MS = 2_000

/**
 * Pushes whose request answered "still running", by checkout, so the read that sees one end can say so once,
 * whichever surface made it: the panel that started it closes with its chip when the push lands.
 */
const awaiting = new Map<string, { since: number; count: number; destination: string }>()

/**
 * The doors on screen for each checkout, told when a push there lands so they can show it landing (below).
 * Each answers whether it did: All projects showing another project leaves that project's panel alone. A
 * push that lands with no door showing its checkout still says so with a toast.
 */
const landers = new Map<string, Set<(root: string) => boolean>>()

function notePushOutcome(state: GitPushState): GitPushState {
  const pending = awaiting.get(state.root)
  if (pending && !state.pushingSince) {
    awaiting.delete(state.root)
    // Only on the server's word that THIS push landed: a failure whose HEAD has since moved shows no error,
    // and a server restarted meanwhile remembers no push at all, and neither is a success.
    if (state.lastPush?.since === pending.since && state.lastPush.ok) {
      let shown = false
      for (const land of landers.get(state.root) ?? []) shown = land(state.root) || shown
      if (!shown) showToast(`Pushed ${plural(pending.count, "commit")} to ${pending.destination}`)
    }
  }
  return state
}

const refetchInterval = (query: { state: { data?: GitPushState } }, every: number) =>
  query.state.data?.pushingSince ? RUNNING_POLL_MS : every

export function usePushState(root?: string): { data: GitPushState | undefined } {
  const project = useProjectScope()
  const api = useRpc()
  // On All projects a project's own checkout (a By project header) is read straight off All projects' one
  // read, which leaves out a project whose button is switched off. Its own copy of the answer, filled from
  // that read, kept the last count after a Hide, and the header went on offering the push.
  const fedByAll = isConsolePath() && root === undefined
  const { bySlug } = useConsoleProjectList(fedByAll)
  const id = project === undefined ? undefined : bySlug.get(project)?.id
  const own = useQuery({
    queryKey: scopedKey(["gitPushState", root ?? ""], project),
    queryFn: ({ signal }) => api.gitPushState(root ? { root } : {}).then((state) => outcomeOf(state, signal)),
    enabled: project !== undefined && !fedByAll || !isConsolePath(),
    staleTime: 10_000,
    refetchInterval: (query) => refetchInterval(query, POLL_MS),
    refetchOnWindowFocus: true,
  })
  // Only observes: All projects' status row chip runs the read (`useAllPushStates`).
  const batched = useQuery({ queryKey: ["gitPushStates"], queryFn: readAllPushStates, enabled: false, select: (all) => (id ? all[id] : undefined) })
  return { data: fedByAll ? batched.data : own.data }
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

// AFTER A PUSH (2026-12-04, reported as "the popover layout shifts when I press the button", with a wish for
// enter and exit transitions). The panel holds its "Pushed" button for a beat and then leaves on its own
// exit (styles.css .push-popover); the chip shows a check for a moment more and fades out. Until then every
// door draws the state it pushed, not the read that already says nothing is ahead, which would unmount the
// chip and its open panel in one frame. A push that answered "still running" lands the same way, when the
// read that sees it end tells the door (`landers`).
const PANEL_HOLD_MS = 900
const CHIP_HOLD_MS = 1300
const CHIP_FADE_MS = 220
const PANEL_CLASS = "push-popover w-[22rem] max-w-[calc(100vw-24px)]"

/**
 * One door's open state, and what it draws while a push lands: the value it had when the push went out,
 * until the chip has shown its check and left. A landed door does not reopen. `roots` are the checkouts the
 * door pushes, so a push that finishes after its request answered lands it too, if `shows` says the door is
 * showing that checkout: a door for several (All projects) lands only the one it has open.
 */
function useLanding<T>(live: T, roots: readonly string[], shows?: (root: string) => boolean) {
  const [open, setOpen] = useState(false)
  const [landed, setLanded] = useState<{ value: T; root: string } | null>(null)
  // The latest value, for a landing the query reports: it runs before the read that emptied the chip renders.
  const latest = useRef(live)
  latest.current = live
  const showsNow = useRef(shows)
  showsNow.current = shows
  useEffect(() => {
    if (!landed) return
    const close = setTimeout(() => setOpen(false), PANEL_HOLD_MS)
    const clear = setTimeout(() => setLanded(null), PANEL_HOLD_MS + CHIP_HOLD_MS)
    return () => {
      clearTimeout(close)
      clearTimeout(clear)
    }
  }, [landed])
  const key = roots.join("\n")
  useEffect(() => {
    if (!key) return
    const land = (root: string) => {
      if (showsNow.current && !showsNow.current(root)) return false
      setLanded((now) => now ?? { value: latest.current, root })
      return true
    }
    const keys = key.split("\n")
    for (const root of keys) landers.set(root, (landers.get(root) ?? new Set()).add(land))
    return () => {
      for (const root of keys) landers.get(root)?.delete(land)
    }
  }, [key])
  return {
    open,
    onOpenChange: (next: boolean) => {
      if (!(next && landed)) setOpen(next)
    },
    shown: landed ? landed.value : live,
    landed: landed !== null,
    landedRoot: landed?.root,
    // A push that landed within its request asks the same question: on All projects the panel may have moved
    // to another project while it ran, and landing there would close that project's panel.
    land: (root: string) => {
      if (showsNow.current && !showsNow.current(root)) return false
      setLanded({ value: live, root })
      return true
    },
  }
}

/** The chip's own exit, timed to start once the panel has gone. */
const leaving = (landed: boolean) => (landed ? { className: "push-chip-leaving", style: { "--push-chip-delay": `${PANEL_HOLD_MS + CHIP_HOLD_MS - CHIP_FADE_MS}ms` } as React.CSSProperties } : {})

type ChipSize = "row" | "phone" | "compact"

const CHIP_SIZE: Record<ChipSize, string> = {
  row: "h-6 px-2 text-[12px]",
  // `pt-px`: the 13.5px label rode 0.75px high in the 32px pill (ink-align, sans, 2026-12-03).
  phone: "mr-1 h-8 px-3 pt-px text-[13.5px]",
  // A By project header: its 19px line, so the chip adds no height to the header.
  compact: "h-[19px] px-1.5 text-[11.5px]",
}

const chipClass = (size: ChipSize) =>
  `inline-flex shrink-0 items-center gap-1 rounded-full border border-border-strong leading-none ${CHIP_SIZE[size]} text-fg/85 outline-none transition-colors hover:bg-hover focus-visible:ring-1 focus-visible:ring-border-strong data-[state=open]:bg-hover`

/**
 * The chip for the checkout this surface belongs to: a project's own on its board, or inside a
 * <ProjectScope>; on All projects with no scope, the chip for every project at once.
 */
export function GitPushChip({ size = "row" }: { size?: ChipSize } = {}) {
  const project = useProjectScope()
  if (project === undefined && isConsolePath()) return <AllProjectsPushChip size={size} />
  return <ProjectPushChip size={size} />
}

/** One project's chip: its branch and what it has not pushed. Nothing when nothing is. */
function ProjectPushChip({ size }: { size: ChipSize }) {
  const { data } = usePushState()
  // On All projects the status row's chip refreshes every project; a By project header need not too.
  useTurnEndRefresh(!isConsolePath())
  const { open, onOpenChange, shown: state, landed, land } = useLanding(data, data?.root ? [data.root] : [])
  if (!state?.destination || state.ahead === 0) return null
  const exit = leaving(landed)
  const label = landed ? `${state.branch}: pushed to ${state.destination}` : `${state.branch}: ${plural(state.ahead, "commit")} not pushed to ${state.destination}`
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-git-push-chip=""
          title={label}
          aria-label={label}
          className={`${chipClass(size)} ${exit.className ?? ""}`}
          style={exit.style}
        >
          <span className="max-w-[9rem] truncate">{state.branch}</span>
          {landed ? <PushedMark className={INK.chipCheck[size]} /> : <AheadBehind state={state} />}
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className={PANEL_CLASS}>
        <PushPanel state={state} landed={landed} onPushed={land} onDone={() => onOpenChange(false)} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * Every open project's push state, read through each one's own RPC under the same cache key its own chip
 * uses, so a header chip and this one share one read. Polled half as often as a single project's: All
 * projects reads every project on the machine. A project with the button switched off is not read at all.
 */
async function readAllPushStates({ signal }: { signal?: AbortSignal } = {}): Promise<Record<string, GitPushState>> {
  const states = await rpc.gitPushStates()
  for (const state of Object.values(states)) outcomeOf(state, signal)
  return states
}

/**
 * `notePushOutcome` for a read the cache will keep. A read cancelled by a push or a Hide (`refreshPushStates`)
 * can still answer, and its answer, from before the push, would spend the push's `awaiting` entry: the read
 * that then sees the push land would find nothing to announce (Pullfrog on colinhacks/frizz#218).
 */
const outcomeOf = (state: GitPushState, signal?: AbortSignal): GitPushState => (signal?.aborted ? state : notePushOutcome(state))

function useAllPushStates(): { project: ProjectCard; state: GitPushState }[] {
  const { projects: all } = useConsoleProjectList()
  const projects = all.filter((project) => !project.pushHidden)
  const { data } = useQuery({
    queryKey: ["gitPushStates"],
    queryFn: readAllPushStates,
    staleTime: 10_000,
    refetchInterval: (query) => (Object.values(query.state.data ?? {}).some((state) => state.pushingSince) ? RUNNING_POLL_MS : POLL_MS),
    refetchOnWindowFocus: true,
  })
  return projects.flatMap((project) => {
    const state = data?.[project.id]
    return state?.destination && state.ahead > 0 ? [{ project, state }] : []
  })
}

/**
 * Read the push state again when a thread's turn ends in any project: its worker may just have committed.
 * The rail's counts (polled every 5s for the rail anyway) say how many threads each project has spinning;
 * one fewer is a turn that ended.
 */
function useTurnEndRefresh(enabled = true) {
  const queryClient = useQueryClient()
  const { data } = useProjectCounts({ enabled })
  const last = useRef<Record<string, number> | null>(null)
  useEffect(() => {
    if (!data) return
    const before = last.current
    const now = Object.fromEntries(Object.entries(data).map(([id, counts]) => [id, counts.running]))
    last.current = now
    if (before && Object.entries(before).some(([id, running]) => (now[id] ?? 0) < running)) refreshPushStates(queryClient, { share: true })
  }, [data, queryClient])
}

/** Every push-state read: a project's own and a worktree's (`gitPushState`, scoped), and All projects' one. */
export const refreshPushStates = (queryClient: ReturnType<typeof useQueryClient>, { share = false } = {}) => {
  // `share`: several hooks see the same turn end, and a read already in flight answers them all rather than
  // each cancelling it and starting another. Never after a push, a Hide or a Show: a read that started before
  // it would answer with the state it replaced. Such a read is cancelled outright first, because a query with
  // no data yet hands its in-flight fetch to an invalidation even with `cancelRefetch` (TanStack's
  // `Query.fetch`): a Show during All projects' first read left the project off it (Pullfrog on
  // colinhacks/frizz#218).
  for (const queryKey of [["gitPushState"], ["gitPushStates"]]) {
    if (share) void queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false })
    else void queryClient.cancelQueries({ queryKey }).then(() => queryClient.invalidateQueries({ queryKey }))
  }
}

/** All projects' chip: the one project with something to push, or how many; its panel lists them. */
function AllProjectsPushChip({ size }: { size: ChipSize }) {
  const live = useAllPushStates()
  useTurnEndRefresh()
  // The checkout whose panel is open, read when a push lands: another project's landing must not mark this
  // one pushed or close it.
  const showing = useRef<string | undefined>(undefined)
  const door = useLanding(live, live.map((p) => p.state.root), (root) => showing.current === root)
  const [chosen, setChosen] = useState<string | null>(null)
  // The panel draws what it pushed until it has left. The chip does too when that was the only project, and
  // shows the check and leaves with it; with others still unpushed it goes on counting them, live, rather
  // than fading out and coming back.
  const pending = door.shown
  const alone = door.landed && pending.length === 1
  const chip = door.landed && !alone && live.length > 0 ? live : pending
  if (chip.length === 0) return null
  const exit = leaving(alone)
  const only = pending.length === 1 ? pending[0] : undefined
  const picked = only ?? pending.find((p) => p.project.slug === chosen)
  showing.current = door.open ? picked?.state.root : undefined
  const chipOnly = chip.length === 1 ? chip[0] : undefined
  const total = chip.reduce((sum, p) => sum + p.state.ahead, 0)
  // Landed alone, the chip shows a check, so it says pushed, like a single project's chip.
  const label = alone && chipOnly
    ? `${chipOnly.project.name}: pushed to ${chipOnly.state.destination}`
    : chipOnly ? `${chipOnly.project.name}: ${plural(chipOnly.state.ahead, "commit")} not pushed` : `${plural(chip.length, "project")} with unpushed commits`
  return (
    // The pick is cleared as the panel OPENS, not as it closes: cleared on close, the leaving panel would
    // swap back to the project list for its last 120ms.
    <Popover open={door.open} onOpenChange={(next) => { if (next) setChosen(null); door.onOpenChange(next) }}>
      <PopoverTrigger asChild>
        <button type="button" data-git-push-chip="all" title={label} aria-label={label} className={`${chipClass(size)} ${exit.className ?? ""}`} style={exit.style}>
          <span className="max-w-[9rem] truncate">{chipOnly ? chipOnly.project.name : plural(chip.length, "project")}</span>
          {alone ? <PushedMark className={INK.chipCheck[size]} /> : chipOnly ? <AheadBehind state={chipOnly.state} /> : <span className="font-semibold tabular-nums">↑{total}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className={PANEL_CLASS}>
        {picked ? (
          <ProjectScope project={picked.project.slug}>
            {!only && (
              <button
                type="button"
                onClick={() => setChosen(null)}
                className="flex w-full items-center gap-1 border-b border-border px-2.5 py-1.5 text-left text-[12px] text-muted outline-none hover:text-fg focus-visible:text-fg"
              >
                <ChevronLeft size={14} aria-hidden="true" className="shrink-0" />
                All projects
              </button>
            )}
            {/* Keyed on the project, so moving between the list and a project's panel fades instead of cutting. */}
            <div key={picked.project.slug} className="animate-[overlay-in_160ms_ease-out]">
              <PushPanel state={picked.state} project={picked.project} landed={door.landedRoot === picked.state.root} onPushed={door.land} onDone={() => door.onOpenChange(false)} />
            </div>
          </ProjectScope>
        ) : (
          <div data-git-push-projects="" className="flex animate-[overlay-in_160ms_ease-out] flex-col py-1 text-[13px]">
            <div className="px-3.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Unpushed</div>
            {pending.map(({ project, state }) => (
              <button
                key={project.slug}
                type="button"
                onClick={() => setChosen(project.slug)}
                className="flex min-w-0 items-center gap-2 px-3.5 py-1.5 text-left outline-none hover:bg-hover focus-visible:bg-hover"
              >
                <ProjectSquare project={project} size={16} />
                <span className="min-w-0 flex-1 truncate font-medium text-fg/90">{project.name}</span>
                <span className="shrink-0 text-[12px] text-muted">{state.branch}</span>
                <span className="shrink-0 text-[12px] text-fg/85"><AheadBehind state={state} /></span>
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

function AheadBehind({ state }: { state: GitPushState }) {
  return (
    <span className="inline-flex items-center gap-1 font-semibold tabular-nums">
      {state.ahead > 0 && <span>↑{state.ahead}</span>}
      {state.behind > 0 && <span className="text-attention">↓{state.behind}</span>}
    </span>
  )
}

/**
 * WHERE EACH MARK BESIDE TEXT SITS, measured against its label's cap band (ink-align, sans, 2026-12-04).
 * Icons are sized in `em`, so they scale with their text. Text snaps to whole pixels and an icon under a
 * transform does not, so each size gets its own nudge, read off that size. Box-centered they read: the
 * chip's check 0.56px high at 12px, 0.25px high at 13.5px and level at 11.5px; the rail line's, set in the text, 2.56px high;
 * the button's spinner and check level at 12.5px, and 0.81px and 0.56px high at a phone's 14px.
 * Re-measure, rather than re-guess, if a size or an icon changes.
 */
const INK = {
  chipCheck: { row: "translate-y-[0.56px]", phone: "translate-y-[0.25px]", compact: "" } satisfies Record<ChipSize, string>,
  railCheck: "translate-y-[2.56px]",
  buttonSpinner: "size-[1.04em] pointer-coarse:translate-y-[0.81px]",
  buttonCheck: "size-[1.12em] pointer-coarse:translate-y-[0.56px]",
}

/** The chip's reading once its push has landed, in place of `↑N`: 13px beside 12px text, scaling with it. */
function PushedMark({ className }: { className: string }) {
  return <Check strokeWidth={2.5} aria-hidden="true" className={`size-[1.08em] shrink-0 text-success ${className}`} />
}

/** A registered worktree's push line, at the head of its Changes group on the rail. Nothing when nothing to push. */
export function WorktreePushLine({ root, inset }: { root: string; inset: number }) {
  const { data } = usePushState(root)
  // A thread's full-screen page has no status row: the line refreshes its own checkout on a turn's end.
  useTurnEndRefresh()
  const { open, onOpenChange, shown: state, landed, land } = useLanding(data, [root])
  if (!state?.branch || !state.destination || state.ahead === 0) return null
  const exit = leaving(landed)
  return (
    <div data-git-push-line="" className={`flex min-w-0 items-center gap-2 py-0.5 pr-2 text-[12px] leading-5 ${exit.className ?? ""}`} style={{ paddingLeft: inset, ...exit.style }}>
      <span className="min-w-0 flex-1 truncate text-muted" title={landed ? `Pushed to ${state.destination}` : `${plural(state.ahead, "commit")} not on ${state.destination}`}>
        <span className="text-fg/85">{state.branch}</span> {landed ? <span className="inline-flex"><PushedMark className={INK.railCheck} /></span> : <AheadBehind state={state} />} → {state.destination}
      </span>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="shrink-0 rounded-md border border-border-strong px-2 leading-5 text-fg/90 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-border-strong data-[state=open]:bg-hover"
          >
            {state.publish ? "Publish…" : "Push…"}
          </button>
        </PopoverTrigger>
        <PopoverContent side="bottom" align="end" className={PANEL_CLASS}>
          <PushPanel state={state} landed={landed} onPushed={land} onDone={() => onOpenChange(false)} />
        </PopoverContent>
      </Popover>
    </div>
  )
}

/** The card of the project this panel's checkout belongs to: the scope's on All projects, else the page's. */
function usePanelProject(given: ProjectCard | undefined, root: string): ProjectCard | undefined {
  const scope = useProjectScope()
  const { pathname } = useLocation()
  const list = useProjectsList({ enabled: given === undefined })
  if (given) return given
  const slug = scope ?? projectSlug(pathname)
  return list.data?.find((p) => (slug ? p.slug === slug : p.path === root))
}

/** What a push would send, and the button that sends it. Shared by every door. */
export function PushPanel({ state, project: given, landed = false, onPushed, onDone }: {
  state: GitPushState
  project?: ProjectCard
  /** The push went out: the button reads "Pushed" while the door holds the state it pushed. */
  landed?: boolean
  /**
   * Called with the checkout when a push lands at once; the door then shows it landing and closes on its own.
   * False when the door no longer shows that checkout.
   */
  onPushed: (root: string) => boolean
  onDone: () => void
}) {
  const api = useRpc()
  const queryClient = useQueryClient()
  const readOnlyHost = useReadAndAnswerHost()
  const card = usePanelProject(given, state.root)
  const destination = state.destination ?? ""
  // Every push-state read, not this project's alone: a scoped key ends in its project, so a prefix that
  // carried it would match nothing, and All projects' chip reads this project too.
  const refresh = () => refreshPushStates(queryClient)
  // The failure of whichever action ran last, push, merge or hide: a refused push can turn the panel into a
  // merge offer, and a merge that then fails must not be hidden behind the push's older error. A retry keeps
  // the old error on screen, dimmed, until its own answer replaces it: cleared on press, the panel would
  // collapse under the pointer and grow back if the retry failed too.
  const [error, setError] = useState<string | null>(null)
  const failed = (e: unknown) => setError(e instanceof Error ? e.message : String(e))
  const push = useMutation({
    mutationFn: () => api.gitPush({ root: state.root, head: state.head ?? "", destination, remoteKey: state.remoteKey ?? "" }),
    onError: failed,
    // A push that landed leaves the last error in place, dimmed, until the panel's exit takes it along.
    onSuccess: (result) => {
      // Still going (an SSH agent waiting on a fingerprint): the panel stays, and the read that sees it end
      // lands the door (`landers`), or says how it went. That read owns the outcome now, so the old error goes:
      // kept, it would cover the failure the read reports.
      if (result.running) {
        setError(null)
        if (result.since !== undefined) awaiting.set(state.root, { since: result.since, count: state.ahead, destination })
        return
      }
      // No toast: the button says "Pushed" and the chip shows a check before both leave. Unless no panel shows
      // this checkout any more (All projects moved on to another project while it ran): then a toast says so.
      if (!onPushed(state.root)) showToast(`Pushed ${plural(result.pushed, "commit")} to ${result.destination}`)
    },
    onSettled: refresh,
  })
  const hide = useMutation({
    mutationFn: () => rpc.projectPushHide({ id: card?.id ?? "", hidden: true }),
    onMutate: () => setError(null),
    onError: failed,
    onSuccess: () => {
      onDone()
      void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
      refresh()
    },
  })
  const diverged = state.behind > 0
  // `awaiting` covers the moment between a request answering "still running" and the read that says so: the
  // button fell back to "Push N commits" for that one read.
  const pushing = !landed && (push.isPending || state.pushingSince !== undefined || awaiting.has(state.root))
  const phase: PushPhase = landed ? "done" : pushing ? "pending" : "idle"
  const verb = state.publish ? "Publish" : "Push"
  // Past a few seconds a push is usually waiting on a prompt where Frizz runs: a fingerprint, an approval.
  const waiting = push.data?.running === true || (state.pushingSince !== undefined && Date.now() - state.pushingSince > 5_000)
  const action = diverged ? `${state.branch} and ${destination} diverged` : `${state.publish ? "Publish" : "Push"} ${state.branch}`
  // On All projects the panel names whose branch it is: several projects push a `main`.
  const title = given ? `${given.name}: ${action}` : action
  // A push that ran on after its request answered reports its failure through the state read. While another
  // runs, the last failure stays, dimmed, rather than leaving the panel to grow back if this one fails too.
  // While a landed push holds the panel too: dropped then, the error shrank the panel under its "Pushed".
  const shown = error ?? state.pushError ?? null
  const [lead, ...detail] = (shown ?? "").split("\n\n")

  return (
    <div data-git-push-panel="" className="flex flex-col text-[13px]">
      <div className="border-b border-border px-3.5 pt-3 pb-2.5">
        <div className="flex items-center gap-1.5 font-semibold text-fg">
          {/* Lifted half a pixel: on `items-center` its ink sat 0.63px below the title's cap band (ink-align, sans). */}
          <ArrowUp size={14} aria-hidden="true" className="shrink-0 -translate-y-[0.5px]" />
          <span className="min-w-0 truncate">{title}</span>
        </div>
        <div className="mt-0.5 truncate text-[12px] text-muted">
          {diverged ? `${state.ahead} ahead · ${state.behind} behind ${destination}` : (
            <>
              to <span className="font-semibold text-fg/90">{destination}</span>
              {state.publish && " (new branch)"}
              {state.githubRepo && <> · <a href={`https://github.com/${state.githubRepo}`} target="_blank" rel="noopener noreferrer" className="hover:underline">{state.githubRepo}</a></>}
            </>
          )}
        </div>
      </div>

      {/* No reserved gutter (styles.css reserves 7px on every vertical scroller so a bar never reflows text):
          it cut the section hairlines 7px short of the panel's edge, and this list only reflows when a push
          error appears under it. Keyed on the checkout, so moving to another project's list on All projects
          opens it at its top. */}
      <div key={state.root} className="max-h-[min(24rem,55vh)] overflow-y-auto [scrollbar-gutter:auto]!">
        {diverged && state.incoming.length > 0 && (
          <Section label={`Only on ${destination}`}>
            <CommitList commits={state.incoming} total={state.behind} />
            {state.incomingUnchecked && <Callout tone="attention">Couldn't check which files these commits change.</Callout>}
          </Section>
        )}
        <Section label={diverged ? "Only here" : `${plural(state.ahead, "commit")} not on ${state.publish ? destination.split("/")[0] : destination}`}>
          <CommitList commits={state.outgoing} total={state.ahead} />
        </Section>
        {state.uncommitted > 0 && !diverged && (
          <Section>
            <Callout>{plural(state.uncommitted, "uncommitted file")} won't be pushed.</Callout>
          </Section>
        )}
        {/* Kept, dimmed, while a landed push holds the panel: dropped then, it shrank the panel a frame before
            the panel left. */}
        {waiting && (pushing || landed) && (
          <Reveal dim={landed}>
            <Callout tone="attention">Waiting on a prompt? Approve it on the computer running Frizz.</Callout>
          </Reveal>
        )}
        {shown && (
          <Reveal dim={pushing || landed}>
            <Callout tone="danger">
              {lead}
              {detail.length > 0 && (
                <details className="mt-1.5">
                  <summary className="cursor-pointer text-[12px] text-muted">Git output</summary>
                  <pre className="mt-1.5 max-h-40 overflow-auto rounded border border-border bg-bg p-2 font-mono text-[11.5px] leading-snug whitespace-pre-wrap">{detail.join("\n\n")}</pre>
                </details>
              )}
            </Callout>
          </Reveal>
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-border bg-panel-2 px-3.5 py-2.5">
        <span className="min-w-0 flex-1 text-[12px] text-muted">
          {readOnlyHost ? `Pushing can only be done on ${readOnlyHost}.` : card && (
            <button type="button" disabled={hide.isPending} onClick={() => hide.mutate()} className="outline-none hover:text-fg hover:underline focus-visible:text-fg focus-visible:underline">
              Hide for this project
            </button>
          )}
        </span>
        {!readOnlyHost && (diverged ? (
          <MergeButton state={state} onStarted={onDone} onError={setError} />
        ) : (
          <PanelButton
            phase={phase}
            onClick={() => push.mutate()}
            labels={{ idle: `${verb} ${plural(state.ahead, "commit")}`, pending: state.publish ? "Publishing…" : "Pushing…", done: state.publish ? "Published" : "Pushed" }}
          />
        ))}
      </div>
    </div>
  )
}

/**
 * Starts a thread to merge and push, with the new-thread profile the prompt box would use (backend, model
 * and effort, hooks/useDispatchProfile.ts), in the panel's own project, and opens it the way a dispatch
 * from the prompt box does: by the board's id for it, so All projects opens it in the right project.
 */
function MergeButton({ state, onStarted, onError }: { state: GitPushState; onStarted: () => void; onError: (message: string | null) => void }) {
  const api = useRpc()
  const project = useProjectScope()
  const { resolved } = useDispatchProfile()
  const merge = useMutation({
    mutationFn: (profile: NonNullable<typeof resolved>) => api.dispatch({
      title: `Merge ${state.destination} into ${state.branch} and push`,
      prompt: mergePrompt(state),
      model: profile.model,
      backend: profile.backend,
      effort: (profile.effort || undefined) as DispatchInput["effort"],
    }),
    onMutate: () => {
      onError(null)
      return { screen: screenNow() }
    },
    onSuccess: (result, _profile, context) => {
      onStarted()
      const id = dispatchedThreadId(project, result.slug)
      if (!context || !openStartedThread(id, context.screen)) showToast("Thread started", { link: { label: "Open thread", slug: id } })
    },
    onError: (e) => onError(e instanceof Error ? e.message : String(e)),
  })
  return (
    <PanelButton
      phase={merge.isPending ? "pending" : "idle"}
      disabled={!resolved}
      onClick={() => resolved && merge.mutate(resolved)}
      labels={{ idle: "Merge and push in a thread", pending: "Starting a thread…" }}
    />
  )
}

function mergePrompt(state: GitPushState): string {
  const sensitive = state.incomingSensitive ?? [...new Set(state.incoming.flatMap((c) => c.sensitive ?? []))]
  return [
    `In \`${state.root}\`, the branch \`${state.branch}\` and \`${state.destination}\` have both moved: ${plural(state.ahead, "commit")} here, ${plural(state.behind, "commit")} there.`,
    `Fetch, read what \`${state.destination}\` has that this branch doesn't, merge it into \`${state.branch}\` following this project's instructions, check the result builds, then push to \`${state.destination}\`. Never force-push.`,
    ...(sensitive.length ? [`The incoming commits change files that run as code once checked out: ${sensitive.map((p) => `\`${p}\``).join(", ")}. Read those changes and ask before merging if anything looks wrong.`] : []),
    ...(state.incomingUnchecked ? ["Frizz couldn't read which files the incoming commits change (a partial clone). Check whether they touch anything that runs as code, such as CI workflows, hooks or agent config, and ask before merging if so."] : []),
  ].join("\n\n")
}

function Section({ label, children }: { label?: string; children: React.ReactNode }) {
  return (
    <div className="border-b border-border px-3.5 py-2.5 last:border-b-0">
      {label && <div className="mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">{label}</div>}
      {children}
    </div>
  )
}

/** A section that arrives in the open panel: it opens its height (styles.css .push-reveal), never jumps. */
function Reveal({ dim = false, children }: { dim?: boolean; children: React.ReactNode }) {
  return (
    <div className={`push-reveal transition-opacity duration-150 ${dim ? "opacity-50" : ""}`}>
      <div className="min-h-0 overflow-hidden">
        <Section>{children}</Section>
      </div>
    </div>
  )
}

function Callout({ tone, children }: { tone?: "attention" | "danger"; children: React.ReactNode }) {
  const bg = tone === "attention" ? "bg-attention/12" : tone === "danger" ? "bg-callout-caution/12" : "bg-hover"
  return <div className={`rounded-md px-2.5 py-2 text-[12.5px] leading-snug text-fg/90 ${bg}`}>{children}</div>
}

function CommitList({ commits, total }: { commits: readonly GitPushCommit[]; total: number }) {
  const shown = commits.slice(0, 8)
  return (
    <ul className="flex flex-col">
      {shown.map((c) => (
        <li key={c.sha} className="grid grid-cols-[1fr_auto] items-baseline gap-x-2 border-t border-dashed border-border py-1.5 first:border-t-0">
          <span className="min-w-0 truncate text-fg/90" title={c.subject}>{c.subject}</span>
          <span className="font-mono text-[11.5px] text-muted">{c.sha.slice(0, 9)}</span>
          <span className="col-span-2 truncate text-[12px] text-muted">
            {c.author} · {relativeAge(new Date(c.at).toISOString()) ?? ""}
            {c.sensitive?.length ? <span className="text-attention"> · changes {c.sensitive.slice(0, 2).join(", ")}{c.sensitive.length > 2 ? `, +${c.sensitive.length - 2} more` : ""}</span> : null}
          </span>
        </li>
      ))}
      {total > shown.length && <li className="pt-1 text-[12px] text-muted">and {total - shown.length} more</li>}
    </ul>
  )
}

type PushPhase = "idle" | "pending" | "done"

/**
 * The panel's one action. Every label it can show sits in the same grid cell, the widest sizing it, so the
 * button keeps its width through "Pushing…" and "Pushed" and the footer never reflows under the pointer (it
 * shrank from 120px to 83px on press until 2026-12-04). A face the button has moved past leaves upward and
 * the next rises from below, so two labels never sit on top of each other mid-change.
 */
function PanelButton({ phase, disabled = false, onClick, labels }: {
  phase: PushPhase
  disabled?: boolean
  onClick: () => void
  labels: { idle: string; pending: string; done?: string }
}) {
  const busy = phase !== "idle"
  const faces: [PushPhase, React.ReactNode][] = [
    ["idle", labels.idle],
    ["pending", <><Loader2 aria-hidden="true" className={`shrink-0 animate-spin ${INK.buttonSpinner}`} />{labels.pending}</>],
    ...(labels.done ? [["done", <><Check strokeWidth={2.5} aria-hidden="true" className={`shrink-0 ${INK.buttonCheck}`} />{labels.done}</>] as [PushPhase, React.ReactNode]] : []),
  ]
  const at = faces.findIndex(([key]) => key === phase)
  return (
    <button
      type="button"
      disabled={disabled}
      aria-disabled={busy || undefined}
      aria-busy={phase === "pending" || undefined}
      data-phase={phase}
      onClick={() => { if (!busy) onClick() }}
      // Whole-pixel lines (`leading-4`, `leading-5`): the inherited 1.5 put the label on a half pixel, and
      // the text snapped by up to 0.9px depending on where the button sat. On them, centered, the label reads
      // 0.06px off at 12.5px, and 0.56px low at a phone's 14px, which `pb-0.5` lifts (ink-align, sans, 2026-12-04).
      className="button-outline grid h-7 shrink-0 items-center overflow-hidden rounded-md bg-fg px-3 text-[12.5px] leading-4 pointer-coarse:leading-5 font-medium text-bg outline-none transition-[opacity,transform] duration-150 [grid-template-areas:'face'] hover:opacity-90 active:scale-[0.97] disabled:opacity-45 aria-disabled:cursor-default aria-disabled:hover:opacity-100 aria-disabled:active:scale-100 pointer-coarse:h-10 pointer-coarse:px-4 pointer-coarse:pb-0.5 pointer-coarse:text-[14px]"
    >
      {faces.map(([key, face], i) => (
        <span
          key={key}
          aria-hidden={i !== at || undefined}
          className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] [grid-area:face] motion-reduce:translate-y-0 ${i === at ? "translate-y-0 opacity-100" : i < at ? "-translate-y-[110%] opacity-0" : "translate-y-[110%] opacity-0"}`}
        >
          {face}
        </span>
      ))}
    </button>
  )
}
