import type { QueryClient } from "@tanstack/react-query"
import { sharedDraftSync } from "./sharedDraftSync.ts"
import type { BoardSnapshot, BoardState, ServerEvent, SocketClientMsg, SocketServerMsg, ThreadView } from "@frizz/shared"
import { applyBoardDelta, deltaAction } from "@frizz/shared"
import { store, plainArray, plainThreads, setBoardPendingCheck, threadBySlug, threadsWithDelta } from "../store.ts"
import { CONSOLE_LABEL, isConsolePath, projectApiBase } from "../lib/base-path.ts"
import { setProjectGithubRepo } from "../lib/githubAutolink.ts"
import { localFileQueryKey } from "../lib/localFileQuery.ts"
import { splitThreadKey, threadKey } from "../lib/threadKey.ts"
import { noteServerBootId } from "./boot.ts"
import { notifyFor, refreshProjectList } from "./board-stream.ts"
import { BoardResume } from "./board-resume.ts"
import { invalidateInteractionQueries } from "./interaction-cache.ts"
import { rpcFor } from "./rpc.ts"
import { writeTranscriptPush } from "./transcript-push.ts"
import { cachedMessages, expandBoardDelta, serverTakes, TranscriptTails, WS_PATCH_QUERY, type ServerTakes } from "./wirePatch.ts"
import { childrenLeftOut, forgetDoneHistory, noteBoardDelta, noteBoardKeyframe, readFamiliesOf, readingChildren, readResting, setDoneSource } from "../lib/doneHistory.ts"
import { boardInPage, boardIsSaved, clearBoardSaved, keepBoard, letGoOfBoards, markBoardSaved, readSavedBoard, stopKeepingBoard } from "../lib/savedBoards.ts"
import { setSessionSource } from "../lib/sessionHistory.ts"
import { setMessageSource } from "../lib/messageSearch.ts"

// THE CONSOLE'S LIVE FEED — every open project's board, as one.
//
// A project's page has ONE live connection (api/socket.ts), bound to the project in its URL. The Console
// names no project and shows them all, so it opens each project's OWN connection — the same
// `/_frizz/<slug>/ws` that project's page would open, so the server is unchanged — and merges what they
// deliver into one board in the store. Every thread on that board is named by its KEY (lib/threadKey.ts):
// a slug is unique only within its project, and the merged board is the one place two projects' threads
// sit side by side.
//
// Each project keeps its OWN sequence. Its board is read over HTTP and its socket resumes from that
// board's seq, exactly as a project page's does (board-resume.ts); a delta is checked against the board
// of the project it came from, a gap re-reads that project's board alone, and a read replaces that
// project's threads and no one else's. A board is admitted only for the project it was read for (the
// board says which it is, `projectSlug`), which is the door api/socket.ts keeps for a page, kept per
// project.
//
// Transcripts ride the same connections: a subscription goes to the socket of the thread's project with
// the real slug, and a push is written to the cache under the key (transcript-push.ts) — the entry the
// Console's cards are reading. api/transcript-live.ts decides WHICH threads are live, as it does on a
// project page; it calls api/socket.ts, which hands a Console page's calls to here.
//
// ITS FALLBACK IS A POLL, NOT AN EVENTSOURCE. A project page whose /ws never opens (a proxy that does not
// pass WebSocket upgrades) falls back to SSE (api/socket.ts). The Console cannot: browsers allow about six
// connections per host over HTTP/1.1, and an EventSource per project would hold one each, starving every
// other request once five projects were open. So a feed whose socket never opened asks its project for
// what changed after the board it holds (`boardDeltas`, the same catch-up a socket's resume sends) every
// POLL_MS, and applies them through the very path a socket's deltas take; a `resync` answer reads the
// board again. One short request per project per poll, none held open.
//
// What the poll does not carry is everything else a socket does: transcripts (useTranscript polls them
// itself while no feed is live, `store.socketTranscripts`), desktop notifications, interaction
// invalidations and the project list's change notice. That is the degraded mode — the board stays live.
// Measured through a proxy that refuses upgrades, a rename on either project showed within one poll.
// (Until 2026-10-15 the Console had no fallback at all: its boards loaded over HTTP and then never moved.)
//
// A FEED THAT FELL BACK KEEPS TRYING /ws, on a backoff, and stops polling the moment a try opens. A socket
// that closes before it opens is also what a server still starting up looks like, and the page is never
// reloaded across a restart (api/boot.ts), so a Console loaded mid-restart fell back for good: every
// project polled every POLL_MS for as long as the tab lived, about 14 requests a second across 21
// projects, ~5% of a core in the browser and the same requests' cost on the server (2026-11-09).

const HEARTBEAT_TIMEOUT = 35_000
// How long a quiet socket has to answer a ping before it is replaced (api/socket.ts PING_WAIT_MS).
const PING_WAIT_MS = 2_500
// The same drip api/socket.ts replays with: the server budgets transcript reads per origin per project.
const REPLAY_BATCH = 6
const REPLAY_MS = 700
const MAX_BUDGET_RETRIES = 5
// How often a feed whose /ws never opened asks for its project's deltas (see the header).
const POLL_MS = 1_500
// How long such a feed waits before it tries /ws again, doubling on each refusal up to the cap. A path
// that really refuses upgrades costs one failed upgrade a minute; the poll it replaces asks 40 times.
const PROBE_FIRST_MS = 5_000
const PROBE_MAX_MS = 60_000

let qc: QueryClient | null = null
const feeds = new Map<string, ProjectFeed>()
// The ONE feed whose connection carries the shared drafts (lib/sharedDrafts.ts): the Console opens a
// connection per project, and each would otherwise carry every draft change once more. Handed to a surviving
// feed when its project leaves the Console (setConsoleProjects).
let draftCarrier: ProjectFeed | null = null
let health: ReturnType<typeof setInterval> | null = null
/** Is the Console holding the feed? Set by startConsoleFeed, cleared by stopConsoleFeed. */
let active = false
// The merged board BEFORE it is shown. The Console's first paint waits for every project's first board
// (or PUBLISH_DEADLINE_MS, whichever is sooner): a board painted from the first project to answer would
// reorder its queue under the operator as each other project's threads arrived, and the card at the top —
// the one they were about to read — would be replaced by an older one a beat later.
let staged: BoardSnapshot | null = null
let publishDeadline: ReturnType<typeof setTimeout> | null = null
const PUBLISH_DEADLINE_MS = 2_500
// Has the route said which projects this start covers? Until it has, every project is still to come.
let projectsKnown = false
let projectsUnread = false
// A page other than the Console's that keeps its feed live while it is shown (keepConsoleFeedOn), by path.
let keptOn: string | null = null

/**
 * KEEP THE FEED LIVE ON A PAGE THE CONSOLE COMES BACK TO: the phone's Projects page, opened from the
 * Console's ‹ (routes.tsx GridRoute). Its All projects row goes Back to the Console as it was left, the way
 * the row of a project it was opened from goes back to a board whose feed the page never touched. The page handed the feed back
 * until 2026-12-03, so Back started it over: no board, every project read again, the rows' badges gone
 * and their arrival replayed (a report: "It seems to reload the page"). Kept, its messages keep landing here
 * too, heartbeats included, so the watchdog has nothing to reopen and the board is current on the way
 * back. Returns the release, for the page's unmount.
 */
export function keepConsoleFeedOn(path: string): () => void {
  keptOn = path
  return () => {
    if (keptOn === path) keptOn = null
  }
}

/** Is the Console's board what this page shows, or holds for its return? Every write to it asks. */
function consoleShown(): boolean {
  return isConsolePath() || (active && keptOn !== null && location.pathname === keptOn)
}

/**
 * The merged board's own fields. It belongs to no project, so it carries no project's identity. Its name is
 * the route's (lib/base-path.ts CONSOLE_LABEL), which the header and the tab title read before this board
 * is published.
 */
function emptyUnion(): BoardSnapshot {
  return { projectDir: "", projectName: CONSOLE_LABEL, projectLabel: CONSOLE_LABEL, threads: plainArray([]), errors: [], warnings: [] }
}

/** A project's thread under its key. `dependsOn` names threads of the same project, so it is keyed too. */
// A plain value on the merged board, like every thread on a project's (store.ts plainThreads).
// A child thread's `parentSlug` names a thread of the same project too, and is keyed so the Console finds
// the parent it is drawn under (lib/childThreads) by plain string identity, as everything else does.
export function keyThread(project: string, t: ThreadView): ThreadView {
  return plainThreads([{
    ...t,
    id: threadKey(project, t.id),
    dependsOn: t.dependsOn.map((slug) => threadKey(project, slug)),
    ...(t.parentSlug ? { parentSlug: threadKey(project, t.parentSlug) } : {}),
    ...(t.forkedFrom?.slug ? { forkedFrom: { ...t.forkedFrom, slug: threadKey(project, t.forkedFrom.slug) } } : {}),
  }])[0]
}

// THE MERGED THREADS ARRAY IS A PLAIN VALUE, like a project page's (store.ts plainArray): every change
// below builds a new array and assigns it, and never writes into the one already there, so a snapshot
// that holds it keeps the board it saw. As a valtio proxy it was the one part of the Console that grew
// with every project's history — each delta made the next snapshot copy every thread slot of every
// project, and proxy-compare copy that again for each tracking view — and the merged board is the
// biggest board there is. A delta now costs one `slice` of it, and its upserts keep the slot table
// (threadsWithDelta), so a delta also finds its threads without a walk.

/** The inverse of keyThread: a thread on the merged board as its own project's board holds it. */
export function unkeyThread(t: ThreadView): ThreadView {
  const slugOf = (key: string) => splitThreadKey(key)?.slug ?? key
  return {
    ...t,
    id: slugOf(t.id),
    dependsOn: t.dependsOn.map(slugOf),
    ...(t.parentSlug ? { parentSlug: slugOf(t.parentSlug) } : {}),
    ...(t.forkedFrom?.slug ? { forkedFrom: { ...t.forkedFrom, slug: slugOf(t.forkedFrom.slug) } } : {}),
  }
}

/** Replace ONE project's threads on the merged board with this board's. */
export function mergeKeyframe(union: BoardSnapshot, project: string, board: BoardSnapshot): void {
  const prefix = threadKey(project, "")
  const kept = union.threads.filter((t) => !t.id.startsWith(prefix))
  union.threads = plainArray([...kept, ...board.threads.map((t) => keyThread(project, t))])
  // The machine's home directory is the same whichever project says it; the Console's paths use it.
  if (board.homeDir && !union.homeDir) union.homeDir = board.homeDir
}

/** Apply one project's delta to the merged board. Board-level meta is that project's, so it is not applied. */
export function mergeDelta(union: BoardSnapshot, project: string, delta: Extract<ServerEvent, { type: "board-delta" }>): void {
  if (delta.upserts.length === 0 && delta.removed.length === 0) return
  union.threads = threadsWithDelta(
    union.threads,
    delta.upserts.map((t) => keptKeyedFields(threadBySlug(union, threadKey(project, t.id)), keyThread(project, t))),
    delta.removed.map((slug) => threadKey(project, slug)),
  )
}

// KEYING BUILDS A THREAD'S REFERENCES AFRESH (`dependsOn`, `forkedFrom`), so every delta to a thread changed
// them though they said the same thing, and a sidebar row that compares its thread field by field (Sidebar.tsx
// sameThreadRowProps) re-rendered on All projects for each record a running worker wrote, where on a project's
// board it did not (2026-12-18). The merged board's own objects are kept while their slugs are unchanged.
function keptKeyedFields(held: ThreadView | undefined, next: ThreadView): ThreadView {
  if (!held) return next
  const dependsOn = held.dependsOn.length === next.dependsOn.length && held.dependsOn.every((slug, i) => slug === next.dependsOn[i]) ? held.dependsOn : next.dependsOn
  const forkedFrom = held.forkedFrom && next.forkedFrom && JSON.stringify(held.forkedFrom) === JSON.stringify(next.forkedFrom) ? held.forkedFrom : next.forkedFrom
  if (dependsOn === next.dependsOn && forkedFrom === next.forkedFrom) return next
  return plainThreads([{ ...next, dependsOn, ...(forkedFrom ? { forkedFrom } : {}) }])[0]!
}

/** Put threads read apart from a project's board (an older page of Done, a thread by slug: lib/doneHistory)
 *  on the merged board under their keys, skipping any it holds already — its own stream is newer. */
export function holdProjectThreads(union: BoardSnapshot, project: string, threads: ThreadView[]): void {
  const held = new Set(union.threads.map((t) => t.id))
  const fresh = threads.filter((t) => !held.has(threadKey(project, t.id))).map((t) => keyThread(project, t))
  if (fresh.length) union.threads = threadsWithDelta(union.threads, fresh, [])
}

/** Drop a project's threads from the merged board — it closed, was removed, or left the Console's set. */
export function dropProject(union: BoardSnapshot, project: string): void {
  const prefix = threadKey(project, "")
  if (union.threads.some((t) => t.id.startsWith(prefix))) union.threads = plainArray(union.threads.filter((t) => !t.id.startsWith(prefix)))
}

class ProjectFeed {
  private ws: WebSocket | null = null
  // The seq of the board this project's threads on the merged board reflect, and the boot it counts in.
  // Kept across a dropped socket: the next hello resumes from them.
  private seq = -1
  private boot: string | null = null
  /** Has this project's first board landed? The Console's first paint waits for every project's. */
  keyframed = false
  /** Has the server said this project is open? Until then the feed only draws the board this phone kept. */
  started = false
  // Its threads were drawn from the copy the page had, so only what changed since is asked for.
  private fromPage = false
  // This project's board without its threads, which live on the merged one: what is kept with them.
  private head: BoardSnapshot | null = null
  private confirmed = false
  // This project's /ws never opened, so its deltas are polled for (the header). Kept across a restart:
  // it describes the path to this server, not one start of the feed — as api/socket.ts's `fellBack`.
  // Left only when a later try at /ws opens (`probe`).
  private fellBack = false
  private pollTimer: ReturnType<typeof setTimeout> | null = null
  private probeTimer: ReturnType<typeof setTimeout> | null = null
  private probeDelay = PROBE_FIRST_MS
  private polling = false
  private protocolReady = false
  private failures = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private replayTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false
  lastMsg = 0
  /** Real slug → number of interested surfaces. Ref-counted exactly as api/socket.ts's `subs`. */
  private readonly subs = new Map<string, number>()
  private readonly fileSubs = new Map<string, number>()
  // The last whole window of each subscribed transcript on THIS socket, which its tails splice onto.
  private readonly tails = new TranscriptTails()
  // What the server's hello said it takes: the fields of a transcript `sub` (wirePatch.ts), and a
  // `ping` (`checkHealth`).
  private subTakes: ServerTakes = { held: false, recent: false }
  private takesPing = false
  private pingTimer: ReturnType<typeof setTimeout> | null = null
  private readonly budgetRetries = new Map<string, number>()
  private readonly budgetTimers = new Map<string, ReturnType<typeof setTimeout>>()
  state: "connecting" | "open" | "closed" = "connecting"

  private readonly resume: BoardResume

  constructor(readonly project: string) {
    this.resume = new BoardResume({
      read: () => rpcFor(this.project).boardState(),
      adopt: (state) => this.adopt(state),
      held: () => (this.boot !== null && this.seq >= 0 ? { bootId: this.boot, seq: this.seq } : null),
      send: (bootId, seq) => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "board", bootId, seq } satisfies SocketClientMsg))
      },
      missed: (bootId, seq) => rpcFor(project).boardDeltas({ bootId, seq }),
      apply: (event) => this.handleEvent(event),
      current: () => this.live(),
    })
    // The Done threads this project's board left out are read from it, and land on the merged board keyed.
    setDoneSource(project, {
      boardDone: (input) => rpcFor(project).boardDone(input),
      boardThreads: (input) => rpcFor(project).boardThreads(input),
      boardChildren: (input) => rpcFor(project).boardChildren(input),
      hold: (threads) => {
        const board = store.board ?? staged
        if (board) holdProjectThreads(board, project, threads)
      },
      put: (threads) => {
        const board = store.board ?? staged
        if (board) board.threads = threadsWithDelta(board.threads, threads.map((t) => keyThread(project, t)), [])
      },
      threads: () => (store.board ?? staged)?.threads ?? [],
      key: (slug) => threadKey(project, slug),
    })
    // Its older outside sessions, for the palette's search (lib/sessionHistory.ts). `openSession` answers
    // with the slug keyed, as every Console call through `rpcFor` does (api/rpc.ts rekeyOutput).
    setSessionSource(project, {
      searchSessions: (input) => rpcFor(project).searchSessions(input),
      openSession: (input) => rpcFor(project).openSession(input),
      key: ({ id }) => threadKey(project, id),
    })
    // Its threads' messages, when transcript search is on (lib/messageSearch.ts).
    setMessageSource(project, {
      searchMessages: (input) => rpcFor(project).searchMessages(input),
      key: ({ slug }) => threadKey(project, slug),
    })
  }

  /**
   * Read the board and open the socket together: the read is the long pole, so it does not wait for hello. A
   * board the page already had is not read again, only what changed since.
   */
  start(): void {
    this.started = true
    if (this.fromPage) this.resume.catchUp()
    else this.resume.prefetch()
    this.connect()
  }

  /**
   * Draw this project's threads as this page last showed them or, on a phone that has just opened, as it kept
   * them on disk (lib/savedBoards.ts), until its board answers.
   */
  restoreSaved(): void {
    const held = boardInPage(this.project)
    this.fromPage = held !== null && this.drawSaved(held)
    if (!held) void readSavedBoard(this.project).then((saved) => void (saved && this.drawSaved(saved)))
  }

  private drawSaved({ state: { board, bootId, seq }, savedAt }: { state: BoardState; savedAt: number }): boolean {
    if (this.closed || this.keyframed) return false
    if (board.projectSlug && board.projectSlug !== this.project) return false
    if (!this.adoptKeyframe(board, savedAt)) return false
    this.boot = bootId
    this.seq = seq
    return true
  }

  /** The server vouched for this project's threads on the merged board (api/board-stream.ts `live`). */
  private live(): void {
    if (this.resume.behind()) return
    clearBoardSaved(this.project, this.head?.projectId)
    keepBoard(this.project, () => {
      const union = store.board ?? staged
      if (!union || !this.head || this.boot === null || this.seq < 0 || !active || readingChildren(this.project)) return null
      const head = { ...this.head, ...childrenLeftOut(this.project) }
      const threads = union.threads
      const prefix = threadKey(this.project, "")
      return { bootId: this.boot, seq: this.seq, board: () => ({ ...head, threads: threads.filter((t) => t.id.startsWith(prefix)).map(unkeyThread) }) }
    })
  }

  /** Open this project's /ws — or, for a feed that fell back, poll, unless this is its next try (`probe`). */
  connect(probe = false): void {
    if (this.closed || this.ws) return
    if (this.fellBack && !probe) {
      this.scheduleProbe()
      return this.schedulePoll(0)
    }
    // Nothing held for the last socket applies to this one: each subscription starts from the window it
    // names as held (`transcriptSub`), or from a whole one.
    this.tails.clear()
    // The shared drafts (lib/sharedDrafts.ts) come down ONE of the Console's connections, the first
    // project's, rather than once per project.
    draftCarrier ??= this
    const drafts = draftCarrier === this ? sharedDraftSync.socketQuery : ""
    const sock = new WebSocket(`${location.origin.replace(/^http/, "ws")}${projectApiBase(this.project)}/ws${WS_PATCH_QUERY}${drafts}`)
    this.ws = sock
    this.protocolReady = false
    this.lastMsg = Date.now()
    sock.onopen = () => {
      this.confirmed = true
      this.lastMsg = Date.now()
      if (this.fellBack) this.leaveFallback()
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer)
        this.reconnectTimer = null
      }
    }
    sock.onmessage = (e) => {
      if (this.ws !== sock || this.closed || !consoleShown()) return
      this.lastMsg = Date.now()
      try {
        if (this.handle(JSON.parse(e.data) as SocketServerMsg)) this.failures = 0
      } catch (err) {
        console.error(`bad /ws message from ${this.project}`, err)
      }
    }
    sock.onerror = () => {}
    sock.onclose = () => {
      if (this.ws !== sock) return
      this.ws = null
      this.protocolReady = false
      if (this.pingTimer) clearTimeout(this.pingTimer)
      this.pingTimer = null
      this.resume.dropped()
      if (this.closed) return
      // Closed before it ever opened: nothing on the way to this server passes a WebSocket.
      if (!this.confirmed) return this.fallBack()
      this.failures++
      this.setState(this.failures > 3 ? "closed" : "connecting")
      this.scheduleReconnect()
    }
  }

  private setState(state: ProjectFeed["state"]): void {
    this.state = state
    reportConnection()
    maybePublish()
  }

  private scheduleReconnect(immediate = false): void {
    if (this.closed) return
    if (this.reconnectTimer) {
      if (!immediate) return
      clearTimeout(this.reconnectTimer)
    }
    const delay = immediate ? 0 : Math.min(1000 * 2 ** Math.min(Math.max(this.failures - 1, 0), 4), 15_000)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  /**
   * Start over for a new start of the feed: a fresh connection, a fresh read of the board, and this
   * project counted as not yet answered. A feed that outlived its start would otherwise report the
   * board it delivered to a merged board that has since been thrown away — and the new start would
   * publish without it.
   */
  restart(): void {
    this.keyframed = false
    this.failures = 0
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.state = "connecting"
    this.dropSocket()
    this.seq = -1
    this.boot = null
    this.resume.reset()
    this.restoreSaved()
    if (this.started) this.start()
  }

  /** The watchdog's and the wake signals' reconnect: a socket gone quiet past the heartbeat is dead. */
  checkHealth(now: number, force = false): void {
    if (this.closed || !this.started) return
    if (this.fellBack) {
      // A try at /ws that neither opened nor closed is given up on, as a socket gone quiet is.
      if (this.ws && now - this.lastMsg > HEARTBEAT_TIMEOUT) {
        this.dropSocket()
        this.fallBack()
      }
      if (force) this.schedulePoll(0)
      return
    }
    if (!this.ws) {
      if (force) this.scheduleReconnect(true)
      return
    }
    if (now - this.lastMsg <= HEARTBEAT_TIMEOUT) return
    // Quiet is not dead: a page back from sleep has heard nothing either way. Ask, and replace the socket
    // only if nothing comes back (api/socket.ts `checkQuietSocket` has the why).
    const sock = this.ws
    if (this.takesPing && this.protocolReady && sock.readyState === WebSocket.OPEN) {
      if (this.pingTimer) return
      const askedAt = Date.now()
      this.send({ t: "ping" })
      this.pingTimer = setTimeout(() => {
        this.pingTimer = null
        if (this.ws === sock && this.lastMsg < askedAt) this.replaceSocket(force)
      }, PING_WAIT_MS)
      return
    }
    this.replaceSocket(force)
  }

  private replaceSocket(immediate: boolean): void {
    this.dropSocket()
    this.failures++
    this.setState(this.failures > 3 ? "closed" : "connecting")
    this.scheduleReconnect(immediate)
  }

  private dropSocket(): void {
    const sock = this.ws
    this.ws = null
    this.protocolReady = false
    if (this.pingTimer) clearTimeout(this.pingTimer)
    this.pingTimer = null
    this.resume.dropped()
    if (!sock) return
    sock.onopen = null
    sock.onmessage = null
    sock.onerror = null
    sock.onclose = null
    try {
      sock.close()
    } catch {
      // already closing
    }
  }

  /** Become the feed that carries the shared draft: reopen the connection asking for it. Its hello reconciles. */
  carryDrafts(): void {
    draftCarrier = this
    if (this.closed || !this.ws) return // a feed with no socket asks when it next opens one
    this.dropSocket()
    this.connect()
  }

  close(): void {
    this.closed = true
    this.dropSocket()
    this.resume.reset()
    for (const timer of [this.reconnectTimer, this.replayTimer, this.pollTimer, this.probeTimer]) if (timer) clearTimeout(timer)
    for (const timer of this.budgetTimers.values()) clearTimeout(timer)
    this.reconnectTimer = this.replayTimer = this.pollTimer = this.probeTimer = null
    this.budgetTimers.clear()
    const board = store.board ?? staged
    if (board) dropProject(board, this.project)
    stopKeepingBoard(this.project)
    forgetDoneHistory(this.project)
    setProjectGithubRepo(this.project, null)
    for (const slug of this.subs.keys()) delete store.socketTranscriptFallbacks[threadKey(this.project, slug)]
  }

  /** Poll for this project's deltas instead (the header), and try /ws again later. A second call is a refused try. */
  private fallBack(): void {
    if (this.fellBack) this.probeDelay = Math.min(this.probeDelay * 2, PROBE_MAX_MS)
    else {
      this.fellBack = true
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
      this.schedulePoll(0)
    }
    this.scheduleProbe()
  }

  private scheduleProbe(): void {
    if (this.closed || this.probeTimer) return
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null
      if (this.fellBack) this.connect(true)
    }, this.probeDelay)
  }

  /** A try at /ws opened: the socket carries this project from here, resuming from the board the poll kept. */
  private leaveFallback(): void {
    this.fellBack = false
    this.probeDelay = PROBE_FIRST_MS
    for (const timer of [this.pollTimer, this.probeTimer]) if (timer) clearTimeout(timer)
    this.pollTimer = this.probeTimer = null
  }

  private schedulePoll(delay = POLL_MS): void {
    if (this.closed) return
    if (this.pollTimer) {
      if (delay > 0) return
      clearTimeout(this.pollTimer)
    }
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null
      void this.poll()
    }, delay)
  }

  private async poll(): Promise<void> {
    if (this.closed || this.polling || !this.fellBack) return
    // Nothing to carry forward until the board is read (BoardResume reads it, and retries a failure).
    const held = this.boot !== null && this.seq >= 0 ? { bootId: this.boot, seq: this.seq } : null
    if (!held) return this.schedulePoll()
    this.polling = true
    try {
      const out = await rpcFor(this.project).boardDeltas(held)
      // A socket that opened meanwhile resumes from the board held when it said hello; this answer is its.
      if (this.closed || !consoleShown() || !this.fellBack) return
      noteServerBootId(out.bootId)
      this.failures = 0
      if (this.state !== "open") this.setState("open")
      // A board read since (a restart, a resync) is not the one asked about; its own next poll carries it forward.
      this.resume.caughtUp(held.bootId, out)
    } catch {
      if (this.fellBack) {
        this.failures++
        this.setState(this.failures > 3 ? "closed" : "connecting")
      }
    } finally {
      this.polling = false
      if (this.fellBack) this.schedulePoll()
    }
  }

  private handle(msg: SocketServerMsg): boolean {
    switch (msg.t) {
      case "hello":
        noteServerBootId(msg.bootId)
        this.subTakes = serverTakes(msg)
        this.takesPing = msg.ping === true
        this.becomeReady()
        this.resume.hello(msg.bootId, msg.seq)
        // A (re)connect may have missed draft pushes: settle the shared drafts (lib/sharedDrafts.ts).
        if (draftCarrier === this) void sharedDraftSync.reconcile()
        return true
      case "board-resync":
        this.resume.resync()
        return true
      case "event":
        return this.handleEvent(msg.event)
      case "transcript": {
        const key = threadKey(this.project, msg.slug)
        this.tails.whole(msg.slug, msg.messages)
        writeTranscriptPush(qc, key, msg)
        this.tails.adopt(msg.slug, cachedMessages(qc, key))
        delete store.socketTranscriptFallbacks[key]
        return true
      }
      case "transcript-tail": {
        const messages = this.tails.tail(msg)
        if (!messages) {
          // Not made against the window held (never expected): ask for the window whole again.
          if (this.subs.has(msg.slug)) {
            this.send({ t: "unsub", topic: "transcript", slug: msg.slug })
            this.send(this.transcriptSub(msg.slug, { ...this.subTakes, held: false }))
          }
          return true
        }
        const key = threadKey(this.project, msg.slug)
        writeTranscriptPush(qc, key, { t: "transcript", slug: msg.slug, messages, ...(msg.page ? { page: msg.page } : {}) })
        this.tails.adopt(msg.slug, cachedMessages(qc, key))
        delete store.socketTranscriptFallbacks[key]
        return true
      }
      case "file-changed":
        void qc?.invalidateQueries({ queryKey: localFileQueryKey(msg.path) })
        return true
      case "payload-too-large":
        // The board channel never sends one now (the board is read over HTTP); a transcript's still can.
        if (msg.channel === "transcript") {
          store.socketTranscriptFallbacks[threadKey(this.project, msg.slug)] = { kind: "payload-too-large", actualBytes: msg.actualBytes, maxBytes: msg.maxBytes }
        }
        return false
      case "resource-limited":
        store.socketTranscriptFallbacks[threadKey(this.project, msg.slug)] = { kind: "read-budget", scope: msg.scope, retryAfterMs: msg.retryAfterMs }
        this.scheduleBudgetRetry(msg.slug, msg.retryAfterMs)
        return false
      case "hb":
        return true
    }
  }

  private handleEvent(event: ServerEvent): boolean {
    switch (event.type) {
      case "board":
        noteServerBootId(event.bootId)
        // THE DOOR, per project: a board that names another project did not come from the connection
        // this feed opened for `project`, and nothing it says belongs under this project's keys.
        if (event.board.projectSlug && event.board.projectSlug !== this.project) return false
        if (this.adoptKeyframe(event.board)) {
          this.seq = typeof event.seq === "number" ? event.seq : -1
          this.boot = event.bootId ?? null
          this.live()
        }
        return true
      case "board-delta":
        noteServerBootId(event.bootId)
        if (this.boot !== null && event.bootId !== this.boot) {
          this.resume.resync()
          return true
        }
        switch (deltaAction(this.seq, event.seq, event.from)) {
          case "apply": {
            const board = store.board ?? staged
            if (!board) {
              this.resume.resync()
              return true
            }
            // Patched threads are made whole against this project's views on the merged board, unkeyed
            // first, since a patch is the server's and names nothing by key (wirePatch.ts).
            const whole = expandBoardDelta(event, (slug) => {
              const key = threadKey(this.project, slug)
              const held = board.threads.find((t) => t.id === key)
              return held ? unkeyThread(held) : undefined
            })
            if (!whole) {
              this.resume.resync()
              return true
            }
            noteBoardDelta(this.project, whole)
            mergeDelta(board, this.project, whole)
            if (this.head) applyBoardDelta(this.head, { upserts: [], removed: [], meta: whole.meta })
            readFamiliesOf(this.project, whole.upserts, (key) => board.threads.some((t) => t.id === key))
            readResting(this.project, whole.resting)
            this.seq = event.seq
            this.live()
            this.resume.progressed()
            return true
          }
          case "ignore":
            return true
          case "resync":
            this.resume.resync()
            return true
        }
        return true
      case "notify":
        notifyFor(this.project, event)
        return true
      case "interactions-invalidated":
        if (qc) void invalidateInteractionQueries(qc, { ...event, slug: threadKey(this.project, event.slug) })
        return true
      case "projects-changed":
        refreshProjectList(qc)
        return true
      case "shared-draft":
        // A prompt box's draft typed on another device (lib/sharedDrafts.ts), on the one feed that asked for it.
        sharedDraftSync.receive(event.draft)
        return true
    }
  }

  private becomeReady(): void {
    if (this.protocolReady) return
    this.protocolReady = true
    this.setState("open")
    store.socketTranscripts = true
    this.resubscribe()
  }

  /** This project's board read over HTTP. Never steps the merged board back past a delta already applied. */
  private adopt(state: BoardState): boolean {
    noteServerBootId(state.bootId)
    if (this.closed) return false
    if (state.board.projectSlug && state.board.projectSlug !== this.project) return false
    if (this.boot !== state.bootId || this.seq < state.seq) {
      if (!this.adoptKeyframe(state.board)) return false
      this.seq = state.seq
      this.boot = state.bootId
    }
    this.live()
    return true
  }

  /** `savedAt`: the board is the one this phone kept, when it kept it. */
  private adoptKeyframe(board: BoardSnapshot, savedAt?: number): boolean {
    if (!consoleShown() || !active) return false
    mergeKeyframe(store.board ?? (staged ??= emptyUnion()), this.project, board)
    this.head = { ...board, threads: [] }
    if (savedAt !== undefined) markBoardSaved(this.project, savedAt, board.projectId)
    noteBoardKeyframe(this.project, board, savedAt !== undefined)
    // The repo this project's `#123` and commit hashes link to. The merged board carries no project's
    // repo, so this board — the project's own — is the one place that knows it (lib/githubAutolink.ts).
    setProjectGithubRepo(this.project, board.githubRepo)
    this.keyframed = true
    maybePublish()
    return true
  }

  private send(msg: SocketClientMsg): void {
    if (this.protocolReady && this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg))
  }

  // The cache is keyed by the thread's key; the socket names the real slug.
  private transcriptSub(slug: string, takes = this.subTakes): SocketClientMsg {
    return this.tails.sub(slug, qc, threadKey(this.project, slug), takes)
  }

  private resubscribe(): void {
    for (const slug of this.subs.keys()) delete store.socketTranscriptFallbacks[threadKey(this.project, slug)]
    this.budgetRetries.clear()
    if (this.replayTimer) clearTimeout(this.replayTimer)
    const pending = [...this.subs.keys()]
    const batch = (): void => {
      this.replayTimer = null
      for (const slug of pending.splice(0, REPLAY_BATCH)) if (this.subs.has(slug)) this.send(this.transcriptSub(slug))
      if (pending.length) this.replayTimer = setTimeout(batch, REPLAY_MS)
    }
    batch()
    for (const path of this.fileSubs.keys()) this.send({ t: "sub", topic: "file", path })
  }

  subscribe(slug: string): void {
    const n = (this.subs.get(slug) ?? 0) + 1
    this.subs.set(slug, n)
    if (n === 1 && !store.socketTranscriptFallbacks[threadKey(this.project, slug)]) this.send(this.transcriptSub(slug))
  }

  unsubscribe(slug: string): void {
    const n = (this.subs.get(slug) ?? 0) - 1
    if (n <= 0) {
      this.subs.delete(slug)
      this.tails.forget(slug)
      this.send({ t: "unsub", topic: "transcript", slug })
    } else {
      this.subs.set(slug, n)
    }
  }

  /**
   * Does THIS project's socket push `slug`'s transcript? Its own feed's state, never the Console-wide
   * `store.socketTranscripts`, which any one project's socket sets: a sibling on a live socket says
   * nothing about a project that fell back to polling `boardDeltas`, which carries no transcript.
   */
  pushesTranscript(slug: string): boolean {
    return this.confirmed && !this.fellBack && !this.closed && this.subs.has(slug) && !store.socketTranscriptFallbacks[threadKey(this.project, slug)]
  }

  retry(slug: string): void {
    const key = threadKey(this.project, slug)
    if (!store.socketTranscriptFallbacks[key]) return
    delete store.socketTranscriptFallbacks[key]
    if (this.subs.has(slug)) this.send(this.transcriptSub(slug))
  }

  subscribeFile(path: string): void {
    const n = (this.fileSubs.get(path) ?? 0) + 1
    this.fileSubs.set(path, n)
    if (n === 1) this.send({ t: "sub", topic: "file", path })
  }

  unsubscribeFile(path: string): void {
    const n = (this.fileSubs.get(path) ?? 0) - 1
    if (n <= 0) {
      this.fileSubs.delete(path)
      this.send({ t: "unsub", topic: "file", path })
    } else {
      this.fileSubs.set(path, n)
    }
  }

  private scheduleBudgetRetry(slug: string, retryAfterMs: number): void {
    const attempts = this.budgetRetries.get(slug) ?? 0
    if (attempts >= MAX_BUDGET_RETRIES) return
    const pending = this.budgetTimers.get(slug)
    if (pending) clearTimeout(pending)
    this.budgetTimers.set(slug, setTimeout(() => {
      this.budgetTimers.delete(slug)
      this.budgetRetries.set(slug, attempts + 1)
      const key = threadKey(this.project, slug)
      if (store.socketTranscriptFallbacks[key]?.kind !== "read-budget") return
      delete store.socketTranscriptFallbacks[key]
      if (this.subs.has(slug)) this.send(this.transcriptSub(slug))
    }, Math.max(1, retryAfterMs) + Math.random() * 400))
  }
}

/**
 * Show the merged board once every project has answered — its first board, or a connection given up
 * on — or once the deadline says to stop waiting for the stragglers (`force`).
 */
function maybePublish(force = false): void {
  if (!active || store.board || !consoleShown()) return
  if (!force && [...feeds.values()].some((feed) => !feed.keyframed && feed.state !== "closed")) return
  store.board = staged ?? emptyUnion()
  staged = null
  if (publishDeadline) clearTimeout(publishDeadline)
  publishDeadline = null
}

/** The status bar's one reading of N connections: live once every project's is, closed if any is. */
function reportConnection(): void {
  if (!consoleShown()) return
  // No feed connects before the server names its project, so a list that can't be read is the connection lost.
  if (!projectsKnown && projectsUnread) {
    store.connection = "closed"
    return
  }
  const states = [...feeds.values()].map((feed) => feed.state)
  store.connection = states.length === 0 || states.every((state) => state === "open") ? "open" : states.includes("closed") ? "closed" : "connecting"
}

function installHealth(): void {
  if (health) return
  health = setInterval(() => {
    const now = Date.now()
    for (const feed of feeds.values()) feed.checkHealth(now)
  }, 10_000)
  // Timers throttle in hidden tabs and stall across sleep, so a dead socket can sit unnoticed; these
  // wake signals check every connection the moment the operator is back, as api/socket.ts does.
  const wake = () => {
    const now = Date.now()
    for (const feed of feeds.values()) feed.checkHealth(now, true)
  }
  window.addEventListener("focus", wake)
  window.addEventListener("online", wake)
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) wake()
  })
}

/** Give the feed the app's query cache — the transcripts and file notices it writes land there. */
export function initConsoleFeed(queryClient: QueryClient): void {
  qc = queryClient
}

/**
 * Point the Console at exactly these projects: open a connection for each new one, close the ones that
 * left. Called with the projects the server has OPEN (the rail's counts say which), so the Console never
 * activates a project out of the server's paced start-up order.
 *
 * `confirmed` false is the list a phone kept from last time (lib/consoleProjects.ts), before the server has
 * said which are open: those draw the boards kept with it, and connect once the server's own list names them.
 */
export function setConsoleProjects(projects: readonly string[], confirmed = true): void {
  if (!confirmed && projectsKnown) return
  projectsKnown = confirmed
  if (confirmed) projectsUnread = false
  const wanted = new Set(projects)
  for (const [project, feed] of feeds) {
    if (wanted.has(project)) continue
    feed.close()
    feeds.delete(project)
  }
  if (draftCarrier && !feeds.has(draftCarrier.project)) {
    draftCarrier = null
    feeds.values().next().value?.carryDrafts()
  }
  // Every new feed stands before any draws its board: the merged board is shown once none is waited for.
  const fresh = [...wanted].filter((project) => !feeds.has(project))
  for (const project of fresh) feeds.set(project, new ProjectFeed(project))
  for (const project of fresh) feeds.get(project)!.restoreSaved()
  if (confirmed) for (const feed of feeds.values()) if (!feed.started) feed.start()
  installHealth()
  reportConnection()
  // No project to wait for (none is open) publishes the empty board now; otherwise each board read asks.
  if (confirmed) maybePublish()
}

/** The server could not be asked which projects are open. Stands until it answers, through the tries in between. */
export function noteProjectsUnread(): void {
  if (!active || projectsKnown) return
  projectsUnread = true
  reportConnection()
}

/** Is the Console's feed running? The route's binding asks, as a project route asks api/socket.ts. */
export function consoleFeedActive(): boolean {
  return active
}

/**
 * Is a project the Console is still waiting to hear from — or, with no project named, any of them? A
 * thread URL that names a project still loading is not MISSING yet, and must not be sent away to look
 * for it (store.ts resolveRoutedThread).
 */
export function consoleFeedPending(project?: string): boolean {
  if (!active) return false
  if (!projectsKnown) return true
  const waiting = (feed: ProjectFeed) => (!feed.keyframed && feed.state !== "closed") || boardIsSaved(feed.project)
  if (project === undefined) return [...feeds.values()].some(waiting)
  const feed = feeds.get(project)
  return feed !== undefined && waiting(feed)
}

setBoardPendingCheck(consoleFeedPending)

/**
 * Start the Console's feed. The merged board is shown once its projects have answered (maybePublish).
 * Connections left from an earlier start are started over, not trusted: they answered a board this one
 * has just thrown away.
 */
export function startConsoleFeed(): void {
  active = true
  store.board = null
  staged = null
  forgetDoneHistory()
  // A restart keeps the projects it already has, so the set is known; a first start learns it from the
  // route (setConsoleProjects).
  projectsKnown = [...feeds.values()].some((feed) => feed.started)
  // None of them has answered this start, which the first to draw its board would otherwise show as the whole.
  for (const feed of feeds.values()) feed.keyframed = false
  for (const feed of feeds.values()) feed.restart()
  store.connection = "connecting"
  if (publishDeadline) clearTimeout(publishDeadline)
  publishDeadline = setTimeout(() => {
    publishDeadline = null
    maybePublish(true)
  }, PUBLISH_DEADLINE_MS)
}

/** Close every connection and forget the merged board. Leaving the Console for a project calls this. */
export function stopConsoleFeed(): void {
  if (!active && feeds.size === 0) return
  // Before anything here is dropped, for the Projects page, which takes the feed with no board to switch to. A
  // move to a project has let go of them already (store.ts resetProjectState).
  letGoOfBoards()
  active = false
  projectsKnown = false
  projectsUnread = false
  for (const feed of feeds.values()) feed.close()
  feeds.clear()
  draftCarrier = null
  staged = null
  if (publishDeadline) clearTimeout(publishDeadline)
  publishDeadline = null
}

function feedFor(key: string): { feed: ProjectFeed; slug: string } | null {
  const parts = splitThreadKey(key)
  const feed = parts && feeds.get(parts.project)
  return parts && feed ? { feed, slug: parts.slug } : null
}

export function consoleSubscribeTranscript(key: string): void {
  const hit = feedFor(key)
  hit?.feed.subscribe(hit.slug)
}

export function consoleUnsubscribeTranscript(key: string): void {
  const hit = feedFor(key)
  hit?.feed.unsubscribe(hit.slug)
}

/** Is the transcript under `key` pushed by its own project's socket (ProjectFeed.pushesTranscript)? */
export function consoleTranscriptPushed(key: string): boolean {
  const hit = feedFor(key)
  return hit ? hit.feed.pushesTranscript(hit.slug) : false
}

export function consoleRetryTranscript(key: string): void {
  const hit = feedFor(key)
  hit?.feed.retry(hit.slug)
}

// A file has no project in its name, but the server's file watch is gated by the OWNING project's roots,
// and every other project's gate refuses it silently (app-socket.ts subscribeFile). So the watch is
// asked of every connection, and the one project that owns the file is the one that arms it.
export function consoleSubscribeFile(path: string): void {
  for (const feed of feeds.values()) feed.subscribeFile(path)
}

export function consoleUnsubscribeFile(path: string): void {
  for (const feed of feeds.values()) feed.unsubscribeFile(path)
}

/** The projects the Console is connected to, whose notifications it raises (lib/parking.ts). */
export function consoleFeedProjects(): string[] {
  return [...feeds.keys()]
}
