import type { QueryClient } from "@tanstack/react-query"
import { sharedDraftSync } from "./sharedDraftSync.ts"
import type { ProjectCard, SocketClientMsg, SocketServerMsg } from "@frizz/shared"
import { holdThreads, putThreads, store } from "../store.ts"
import { setDoneSource } from "../lib/doneHistory.ts"
import { setSessionSource } from "../lib/sessionHistory.ts"
import { setMessageSource } from "../lib/messageSearch.ts"
import { ELSEWHERE } from "../lib/searchScopes.ts"
import { BoardStream, refreshProjectList } from "./board-stream.ts"
import { BoardResume } from "./board-resume.ts"
import { boardInPage, readSavedBoard } from "../lib/savedBoards.ts"
import { noteServerBootId } from "./boot.ts"
import { rpc, rpcFor } from "./rpc.ts"
import { connectSSE, rebindSSEProject, suspendSSE } from "./sse.ts"
import { writeTranscriptPush } from "./transcript-push.ts"
import { cachedMessages, serverTakes, TranscriptTails, WS_PATCH_QUERY, type ServerTakes } from "./wirePatch.ts"
import { invalidateInteractionQueries } from "./interaction-cache.ts"
import { FRIZZ_ROUTE_PREFIX } from "@frizz/shared"
import { apiBase, isConsolePath, projectSlug } from "../lib/base-path.ts"
import { splitThreadKey, threadKey } from "../lib/threadKey.ts"
import {
  consoleFeedActive,
  consoleFeedProjects,
  consoleRetryTranscript,
  consoleSubscribeFile,
  consoleTranscriptPushed,
  consoleSubscribeTranscript,
  consoleUnsubscribeFile,
  consoleUnsubscribeTranscript,
  startConsoleFeed,
  stopConsoleFeed,
} from "./consoleFeed.ts"
import { localFileQueryKey } from "../lib/localFileQuery.ts"
import { followProjectAddress } from "./project-address.ts"

// The stage-2 multiplexed client: ONE WebSocket("/ws") carrying the board channel (deltas + notify,
// driven through the shared BoardStream) AND per-thread transcript push (replacing the 1.5s
// threadTranscript poll). The board itself never comes down the socket: it is read over HTTP and the
// socket resumes from its seq (board-resume.ts has the why and the protocol).
//
// GRACEFUL FALLBACK: a pre-restart server has no /ws route — its upgrade handler destroys the socket, so
// we never see `onopen`. On a close/error BEFORE the socket ever confirms, we hand the board channel back
// to the proven SSE path (connectSSE) and useTranscript keeps polling — i.e. EXACTLY today's behavior —
// and try /ws again now and then (`probeWs`), leaving the fallback the first time one opens. Once
// confirmed, transient drops reconnect on /ws (never fall back); the boot-id reload closes the
// bundle-mismatch window across a server bounce.
//
// The fallback is NOT for good (2026-11-16): through the relay a refused upgrade is usually a board whose
// socket was away for a moment, and one at page load kept the page on SSE for the rest of its life, with
// no transcript push and a 1.5s transcript poll through the relay.

let ws: WebSocket | null = null
let qc: QueryClient | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let health: ReturnType<typeof setInterval> | null = null
let failures = 0
let lastMsg = 0
let protocolReady = false
// /ws proved live at least once this session (onopen fired). A PERMANENT latch by design: after the first
// confirm, later drops reconnect on /ws with backoff and never fall back. Bounces are forward-only (/ws is
// only ever ADDED), so a hypothetical restart to a /ws-less build would retry (backoff-capped, not a storm)
// rather than degrade — an accepted tradeoff for not re-probing SSE on every transient blip.
let confirmed = false
let fellBack = false // on the SSE fallback, until a probe finds /ws open (`probeWs`)
let probeTimer: ReturnType<typeof setTimeout> | null = null
const PROBE_FIRST_MS = 15_000
const PROBE_MAX_MS = 120_000
let probeDelay = PROBE_FIRST_MS
let lastProbe = 0

// slug → count of interested surfaces (main ChatView + any drawer ChatViews on the same running thread).
// Ref-counted so a drawer close doesn't unsubscribe a slug the main view still shows; the server holds one
// subscription per connection per slug, so we send `sub` on 0→1 and `unsub` on 1→0.
const subs = new Map<string, number>()

// path → count of READERS showing that local file (the /full split viewer, and every Markdown drawer
// stacked over it). Same ref-count discipline as `subs`: `sub` on 0→1, `unsub` on 1→0, replayed on
// every (re)connect. The server answers a change with `file-changed`, and the handler below
// invalidates the reader's query so it re-reads through its own gated RPC.
const fileSubs = new Map<string, number>()
// How many times this session has reached a live protocol (a hello on /ws). The first is the
// initial connect; every later one is a reconnect, across which a change to an open file may have
// gone unheard — so those re-read every open file once, and the first does not (the reader's own
// mount read is at most seconds old).
let liveGenerations = 0

// A seq gap reads the board over HTTP again and resumes the SAME socket from the new seq — the socket is
// healthy, only the board's continuity is in doubt.
const stream = new BoardStream(
  () => resume.resync(),
  (event) => {
    if (qc) void invalidateInteractionQueries(qc, event)
  },
  () => refreshProjectList(qc),
  () => resume.progressed(),
  () => resume.behind(),
)

// The list the address check read is the registry as it stands: the rail draws from it at once, rather
// than from a cache that may still hold the project this page just lost.
function followAddress(): void {
  void followProjectAddress((projects) => qc?.setQueryData<ProjectCard[]>(["projectsList"], projects))
}

// The page's board: read over HTTP (from the page's own project — `rpc` resolves it per call), resumed
// on the live socket. `send` runs only between a hello and a drop, on the socket that said hello.
const resume = new BoardResume({
  // A refused read is how a page on a dead address hears of it when no socket says so (project-address.ts).
  read: () => rpc.boardState().catch((error: unknown) => {
    followAddress()
    throw error
  }),
  adopt: (state) => stream.adopt(state),
  held: () => stream.held(),
  send: (bootId, seq) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "board", bootId, seq } satisfies SocketClientMsg))
  },
  missed: (bootId, seq) => rpc.boardDeltas({ bootId, seq }),
  apply: (event) => stream.handle(event),
  current: () => stream.live(),
})

/**
 * Draw the board this page last showed of its project, and say whether it had one: it needs only what changed
 * since. A phone that has just opened has none, and draws the one it kept on disk, if it is still on that
 * project with no board by then.
 */
function restoreSavedBoard(): boolean {
  const project = projectSlug()
  if (!project) return false
  const held = boardInPage(project)
  if (held) {
    stream.restore(held.state, held.savedAt)
    return stream.held() !== null
  }
  void readSavedBoard(project).then((saved) => {
    if (saved && feedIsBoundTo(project) && projectSlug() === project) stream.restore(saved.state, saved.savedAt)
  })
  return false
}

// The Done threads the page's board read left out are read from the page's own project, and land on its
// board (lib/doneHistory.ts).
setDoneSource("", {
  boardDone: (input) => rpc.boardDone(input),
  boardThreads: (input) => rpc.boardThreads(input),
  boardChildren: (input) => rpc.boardChildren(input),
  hold: (threads) => void holdThreads(threads),
  put: putThreads,
  threads: () => store.board?.threads ?? [],
  key: (slug) => slug,
})

// …and so are its older outside sessions, which the palette searches (lib/sessionHistory.ts).
setSessionSource("", {
  searchSessions: (input) => rpc.searchSessions(input),
  openSession: (input) => rpc.openSession(input),
  key: ({ id }) => id,
})

// …and its threads' messages, when transcript search is on (lib/messageSearch.ts).
setMessageSource("", {
  searchMessages: (input) => rpc.searchMessages(input),
  key: ({ slug }) => slug,
})

// The same two reads of every other open project, for the palette on a project's page (lib/searchScopes.ts).
setSessionSource(ELSEWHERE, {
  searchSessions: (input) => rpc.searchSessions({ ...input, elsewhere: true }),
  openSession: (input, project) => rpcFor(project).openSession(input),
  key: ({ id, project }) => threadKey(project!, id),
})
setMessageSource(ELSEWHERE, {
  searchMessages: (input) => rpc.searchMessages({ ...input, elsewhere: true }),
  key: ({ slug, project }) => threadKey(project!, slug),
})

// Server pushes a 10s heartbeat; if we go quiet past this we assume the socket is dead and reconnect.
const HEARTBEAT_TIMEOUT = 35_000

function wsUrl(): string {
  // This page's one connection, so it is the one that carries the shared drafts (lib/sharedDrafts.ts).
  return `${location.origin.replace(/^http/, "ws")}${apiBase()}/ws${WS_PATCH_QUERY}${sharedDraftSync.socketQuery}`
}

// The last whole window of each subscribed transcript on the CURRENT socket, which its tails splice
// onto (wirePatch.ts). Emptied whenever a socket is opened: each subscription on a new socket starts from
// the window it names as held (`transcriptSub`), or from a whole window.
const tails = new TranscriptTails()

// What the server said it takes in its hello: the fields of a transcript `sub`, and a `ping`. A server from
// before any of them would close the socket on the field or the message, so none is sent to one.
let subTakes: ServerTakes = { held: false, recent: false }
let serverTakesPing = false

function transcriptSub(slug: string, takes = subTakes): SocketClientMsg {
  return tails.sub(slug, qc, slug, takes)
}

// WHICH PROJECT THE LIVE FEED IS ON — one copy of that fact, kept by the module that actually holds the
// connection, and readable by anyone who needs to ask (`feedIsBoundTo`). It covers BOTH transports,
// because the SSE fallback is only ever reached through here.
//
// The point is that there is no SECOND copy. routes.tsx used to keep its own note of the project it had
// bound, in a ref, and a remount reset that note to whatever the new route said — so the app believed it
// was bound to a project it had never connected to, and every board showed the previous one until a
// document load (`0fb8574`). A bystander cannot get this wrong if it has nothing to remember: the thing
// that holds the socket is the only thing that says what the socket is for.
let feedProject: string | undefined
let feedBound = false
// What `feedProject` says while the Console holds the feed. Not a slug: project slugs are slugify output
// and never contain `@`, so no project can be mistaken for it.
const CONSOLE_FEED = "@console"

function noteFeedProject(): void {
  feedProject = projectSlug()
  feedBound = true
}

/** Is the live feed already pointed at `slug`? A caller with nothing of its own to remember. */
export function feedIsBoundTo(slug: string | undefined): boolean {
  return feedBound && feedProject === slug
}

function connect(): void {
  // The Console has no project of its own to connect to — its feed is one connection per project
  // (consoleFeed.ts). A timer or a wake armed before the switch must not open the launching project's,
  // and neither may one that fires while the Console still holds the feed off its own page.
  if (ws || fellBack || isConsolePath() || feedProject === CONSOLE_FEED) return
  if (store.connection !== "open") store.connection = "connecting"
  noteFeedProject()
  tails.clear()
  const sock = new WebSocket(wsUrl())
  // The project THIS socket was opened for, frozen at construction. Every frame it later delivers is
  // checked against it: a socket outlives the navigation that supersedes it by however long the close
  // takes, and a board or a transcript arriving down that pipe belongs to a project nobody is looking
  // at any more. Frozen rather than re-derived, because re-deriving is how a stale frame passes.
  const socketProject = projectSlug()
  ws = sock
  protocolReady = false
  lastMsg = Date.now()
  let opened = false

  sock.onopen = () => {
    opened = true
    // The server spoke WebSocket on /ws → the route exists → commit to socket mode.
    confirmed = true
    lastMsg = Date.now()
    store.connection = "open"
    store.socketTranscripts = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  sock.onmessage = (e) => {
    // A frame for the project we have left goes nowhere. `ws !== sock` catches a socket already
    // superseded here; the project check catches the window before that, where this IS the current
    // socket and the address bar has already moved on.
    if (ws !== sock || socketProject !== projectSlug() || isConsolePath()) return
    lastMsg = Date.now()
    try {
      const msg = JSON.parse(e.data) as SocketServerMsg
      const healthy = handle(msg)
      // A TCP upgrade alone is not proof of a healthy protocol session: a server that accepts and then
      // immediately rejects would otherwise reset this counter forever. Reset only after useful protocol
      // traffic. Typed payload downgrades deliberately return false and choose their stable fallback path.
      if (healthy) failures = 0
      if (healthy && msg.t === "hello") {
        protocolReady = true
        liveGenerations++
        resubscribe() // replay subscriptions only once this generation has said hello
        // The resume restores the BOARD across a gap; the project list has none, so a
        // `projects-changed` published while this tab had no socket is caught up here instead. Not on
        // the first generation: the rail's own mount read is at most seconds old.
        if (liveGenerations > 1) refreshProjectList(qc)
        resume.hello(msg.bootId, msg.seq)
      }
    } catch (err) {
      console.error("bad /ws message", err)
    }
  }

  // Let onclose drive recovery (onerror always precedes a close for a failed/closed socket).
  sock.onerror = () => {}
  sock.onclose = () => {
    if (ws !== sock) return // superseded by a newer socket (resync/forceReconnect already handled it)
    ws = null
    // Refused before it opened: the server restarting, or this page's project no longer at this address
    // (renamed with its folder, renamed while this page had no socket, deleted). The registry says which.
    if (!opened) followAddress()
    onDrop()
  }

  installHealth()
}

// Detach handlers + close WITHOUT triggering the onclose recovery path — for INTENTIONAL drops
// (resync / watchdog) that immediately reconnect themselves.
function dropWs(): void {
  const sock = ws
  ws = null
  protocolReady = false
  if (pingTimer) {
    clearTimeout(pingTimer)
    pingTimer = null
  }
  resume.dropped()
  if (!sock) return
  sock.onopen = null
  sock.onmessage = null
  sock.onerror = null
  sock.onclose = null
  try {
    sock.close()
  } catch {
    // already closing/closed
  }
}

// An UNEXPECTED close. If /ws never confirmed, the server has no /ws route (pre-restart), or a relayed
// board's socket was away → fall back to SSE until a probe finds /ws answering. Otherwise it's a transient drop → reconnect on /ws with backoff (same robustness as SSE).
function onDrop(): void {
  // The board and its seq are KEPT: the next socket's hello resumes from them, and the server replays
  // whatever was published in between.
  protocolReady = false
  resume.dropped()
  if (!confirmed) {
    fallBackToSSE()
    return
  }
  failures++
  store.connection = failures > 3 ? "closed" : "connecting"
  scheduleReconnect()
}

function scheduleReconnect(immediate = false): void {
  if (reconnectTimer) {
    if (!immediate) return
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  const delay = immediate ? 0 : Math.min(1000 * 2 ** Math.min(failures - 1, 4), 15_000)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connect()
  }, delay)
}

// IS A QUIET SOCKET DEAD, OR WAS THE PAGE ASLEEP? A phone suspends a backgrounded page, so a page coming
// back has heard nothing for however long it was away whether or not its socket survived, and until
// 2026-12-04 any return after 35s threw the socket away and opened a new one. A socket that survived
// delivers what queued up on it the moment the page runs again, and one that is merely quiet answers a
// `ping` within a round trip; only one that does neither is replaced. The wait is generous for a phone
// radio waking from idle (it can take a second or two before the first byte moves), and a socket that
// died outright is not waited on: it reads as closing or closed, and `wake` reconnects it at once.
const PING_WAIT_MS = 2_500
let pingTimer: ReturnType<typeof setTimeout> | null = null
let pingFor: WebSocket | null = null // the socket the pending ping was sent on

/** The socket has heard nothing past the heartbeat: ask it, and replace it only if it does not answer. */
function checkQuietSocket(immediate: boolean): void {
  const sock = ws
  if (!sock) return
  if (!serverTakesPing || !protocolReady || sock.readyState !== WebSocket.OPEN) return forceReconnect(immediate)
  if (pingTimer && pingFor === sock) return // already asked; the answer or the timeout decides
  if (pingTimer) clearTimeout(pingTimer)
  pingFor = sock
  const askedAt = Date.now()
  send({ t: "ping" })
  pingTimer = setTimeout(() => {
    pingTimer = null
    // Anything at all since the ask is an answer: the heartbeat, or a frame queued ahead of it.
    if (ws === sock && lastMsg < askedAt) forceReconnect(immediate)
  }, PING_WAIT_MS)
}

function installHealth(): void {
  if (health) return
  health = setInterval(() => {
    // The interval can be the first thing to run when a suspended page wakes, so it asks rather than
    // assumes, exactly as the wake signals below do.
    if (ws && Date.now() - lastMsg > HEARTBEAT_TIMEOUT) checkQuietSocket(false)
  }, 10_000)

  // Timers throttle in hidden tabs and stall across machine sleep, so a dead socket can sit unnoticed.
  // These wake signals force an immediate staleness check the moment the user is back.
  const wake = () => {
    if (fellBack) {
      // Back on the page: try /ws now rather than at the probe's next turn, a few seconds apart at most.
      if (Date.now() - lastProbe > 5_000) probeWs()
      return
    }
    // A socket that died without a close event (an iOS resume, a page restored from the back-forward
    // cache) reads as closing or closed: reconnect at once rather than waiting out the heartbeat.
    const dead = ws !== null && (ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED)
    if (!ws || dead) forceReconnect(true)
    else if (Date.now() - lastMsg > HEARTBEAT_TIMEOUT) checkQuietSocket(true)
  }
  window.addEventListener("focus", wake)
  window.addEventListener("online", wake)
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) wake()
  })
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) wake()
  })
}

// Watchdog/wake-triggered reconnect. A socket that never confirmed and has now gone stale is treated like
// an unconfirmed drop (fall back to SSE); a confirmed one reconnects with backoff.
function forceReconnect(immediate = false): void {
  if (fellBack || isConsolePath() || feedProject === CONSOLE_FEED) return
  dropWs()
  if (!confirmed) {
    fallBackToSSE()
    return
  }
  failures++
  store.connection = failures > 3 ? "closed" : "connecting"
  scheduleReconnect(immediate)
}

// A server with no /ws route (one from before the multiplex): hand the board to SSE until /ws answers.
let sseStarted = false
function fallBackToSSE(): void {
  if (fellBack) return
  fellBack = true
  // Detach the socket's handlers before closing so this handoff cannot enter the reconnect path; the SSE
  // keyframe becomes the sole board source.
  dropWs()
  resume.reset()
  stream.reset()
  store.socketTranscripts = false // useTranscript resumes its 1.5s poll (today's behavior)
  // Hand the board channel + notifications to the proven SSE path. A page that left the fallback once
  // suspended the stream, and `connectSSE` alone would not open a suspended one.
  if (sseStarted) rebindSSEProject()
  else connectSSE(qc ?? undefined)
  sseStarted = true
  scheduleProbe()
}

/** The next try at /ws from the fallback, on a backoff. */
function scheduleProbe(): void {
  if (probeTimer || !fellBack) return
  probeTimer = setTimeout(() => {
    probeTimer = null
    probeWs()
  }, probeDelay)
  probeDelay = Math.min(probeDelay * 2, PROBE_MAX_MS)
}

/** Open /ws once to see whether it answers now, and leave the fallback if it does. */
function probeWs(): void {
  if (probeTimer) {
    clearTimeout(probeTimer)
    probeTimer = null
  }
  if (!fellBack) return
  lastProbe = Date.now()
  // The Console holds its own feeds, so there is nothing of this page's to move; try again later.
  if (isConsolePath() || feedProject === CONSOLE_FEED) return scheduleProbe()
  const probe = new WebSocket(wsUrl())
  probe.onerror = () => {}
  probe.onclose = () => scheduleProbe()
  probe.onopen = () => {
    probe.onclose = null
    try {
      probe.close()
    } catch {
      // already closing
    }
    leaveFallback()
  }
}

/** /ws answers again: hand the board back to it, as a project switch does (`rebindProject`). */
function leaveFallback(): void {
  if (!fellBack) return
  suspendSSE()
  fellBack = false
  failures = 0
  probeDelay = PROBE_FIRST_MS
  stream.reset()
  resume.reset()
  resume.prefetch()
  connect()
}

function handle(msg: SocketServerMsg): boolean {
  switch (msg.t) {
    case "hello":
      noteServerBootId(msg.bootId)
      // A (re)connect may have missed draft pushes: settle the shared drafts (lib/sharedDrafts.ts).
      void sharedDraftSync.reconcile()
      subTakes = serverTakes(msg)
      serverTakesPing = msg.ping === true
      return true
    case "board-resync":
      // The server could not resume from the seq named (`reason` says why); the board is read again.
      resume.resync()
      return true
    case "event":
      stream.handle(msg.event)
      return true
    case "transcript":
      // Server truth into the SAME cache useTranscript reads — components are unchanged (transcript-push.ts).
      tails.whole(msg.slug, msg.messages)
      writeTranscriptPush(qc, msg.slug, msg)
      tails.adopt(msg.slug, cachedMessages(qc, msg.slug))
      delete store.socketTranscriptFallbacks[msg.slug]
      return true
    case "transcript-tail": {
      // The same window as a splice of the last one this socket received: rebuilt whole, then handled
      // exactly like a `transcript` frame.
      const messages = tails.tail(msg)
      if (!messages) {
        // Not made against the window held (never expected): ask for the window whole again.
        if (subs.has(msg.slug)) {
          send({ t: "unsub", topic: "transcript", slug: msg.slug })
          send(transcriptSub(msg.slug, { ...subTakes, held: false }))
        }
        return true
      }
      writeTranscriptPush(qc, msg.slug, { t: "transcript", slug: msg.slug, messages, ...(msg.page ? { page: msg.page } : {}) })
      tails.adopt(msg.slug, cachedMessages(qc, msg.slug))
      delete store.socketTranscriptFallbacks[msg.slug]
      return true
    }
    case "file-changed":
      // A notice, not the bytes: the reader's query goes stale and refetches through the same gated
      // read it mounted with, so nothing reaches the page that the read gate would not have admitted.
      void qc?.invalidateQueries({ queryKey: localFileQueryKey(msg.path) })
      return true
    case "payload-too-large":
      if (msg.channel === "board") {
        // Not sent by a server that resumes the board (it answers a delta too big for a frame with
        // `board-resync`); were it ever, the answer is the same one — read the board over HTTP.
        resume.resync()
      } else {
        if (!store.socketTranscriptFallbacks[msg.slug]) {
          console.warn("[frizz] live transcript payload exceeded the socket limit; updates paused", {
            slug: msg.slug,
            actualBytes: msg.actualBytes,
            maxBytes: msg.maxBytes,
          })
        }
        store.socketTranscriptFallbacks[msg.slug] = {
          kind: "payload-too-large",
          actualBytes: msg.actualBytes,
          maxBytes: msg.maxBytes,
        }
      }
      return false
    case "resource-limited":
      if (!store.socketTranscriptFallbacks[msg.slug]) {
        console.warn("[frizz] live transcript read budget reached; updates paused", {
          slug: msg.slug,
          scope: msg.scope,
          retryAfterMs: msg.retryAfterMs,
        })
      }
      store.socketTranscriptFallbacks[msg.slug] = {
        kind: "read-budget",
        scope: msg.scope,
        retryAfterMs: msg.retryAfterMs,
      }
      scheduleBudgetRetry(msg.slug, msg.retryAfterMs)
      return false
    case "hb":
      return true // lastMsg already bumped
  }
}

function send(msg: SocketClientMsg): void {
  if (protocolReady && ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
}

// A reconnect replays every held subscription in batches of REPLAY_BATCH per REPLAY_MS — the same drip
// api/transcript-live.ts uses for first subscriptions, for the same reason: the server budgets on-demand
// transcript reads per origin (16 per second, app-socket.ts), every tab on this origin shares that
// budget, and a board holding two dozen queue cards replayed in one burst asks for two dozen reads in one
// check-phase batch. The overflow came back as resource-limited, which the client then treated as a
// permanent pause. Dripping keeps the replay under the budget; the latch reset below handles the rest.
const REPLAY_BATCH = 6
const REPLAY_MS = 700
let replayTimer: ReturnType<typeof setTimeout> | null = null

function resubscribe(): void {
  // A fresh live generation is fresh server state: whatever refused a subscription before this keyframe
  // (a frame over the cap, a read budget spent) is not known to hold now, and the server-side subscription
  // that was dropped with the refusal has to be re-asked for anyway. Clear every latch and let the replay
  // retry; a refusal that still stands simply re-latches, with its banner. Without this a tab that hit one
  // refusal in its lifetime stayed paused across every reconnect — including a server upgrade that had
  // fixed the very overflow it was paused on (maintainer 2026-09-18; it did not, in a fresh tab).
  for (const slug of Object.keys(store.socketTranscriptFallbacks)) delete store.socketTranscriptFallbacks[slug]
  for (const slug of budgetRetryTimers.keys()) cancelBudgetRetry(slug)
  budgetRetries.clear()
  if (replayTimer) {
    clearTimeout(replayTimer)
    replayTimer = null
  }
  const pending = [...subs.keys()]
  const replayBatch = (): void => {
    replayTimer = null
    for (const slug of pending.splice(0, REPLAY_BATCH)) {
      if (subs.has(slug) && !store.socketTranscriptFallbacks[slug]) send(transcriptSub(slug))
    }
    if (pending.length) replayTimer = setTimeout(replayBatch, REPLAY_MS)
  }
  replayBatch()
  for (const path of fileSubs.keys()) {
    send({ t: "sub", topic: "file", path })
    // A reconnect may have slept through a change; one re-read per open file closes that gap. Not on
    // the first connect, where the reader's own mount read just happened.
    if (liveGenerations > 1) void qc?.invalidateQueries({ queryKey: localFileQueryKey(path) })
  }
}

// ── Public API (used by useTranscript) ───────────────────────────────────────────────────────────────

// Register interest in a thread's transcript. Ref-counted: the first interested surface sends `sub`;
// later ones just bump the count. A no-op before the socket opens — resubscribe() replays on open.
export function subscribeTranscript(slug: string): void {
  // A KEY names its project, so it belongs to the Console's connection for that project whatever page
  // is asking — and must never reach this one, whose server would refuse `~` and close the socket. A
  // bare slug on the Console names no project at all.
  if (splitThreadKey(slug)) return consoleSubscribeTranscript(slug)
  if (isConsolePath()) return
  const n = (subs.get(slug) ?? 0) + 1
  subs.set(slug, n)
  if (n === 1 && !store.socketTranscriptFallbacks[slug]) send(transcriptSub(slug))
}

/**
 * Does the socket push this transcript? A subscription this page holds on a socket that has proved itself
 * and is not on the SSE fallback (a drop between reconnects still counts: the next hello resubscribes,
 * naming the window held). A key belongs to its own project's Console feed, which answers for itself.
 */
export function transcriptPushed(slug: string): boolean {
  if (splitThreadKey(slug)) return consoleTranscriptPushed(slug)
  if (isConsolePath()) return false
  return confirmed && !fellBack && subs.has(slug) && !store.socketTranscriptFallbacks[slug]
}

// Drop one surface's interest. The LAST one sends `unsub` and forgets the slug (no leak); others decrement.
export function unsubscribeTranscript(slug: string): void {
  if (splitThreadKey(slug)) return consoleUnsubscribeTranscript(slug)
  if (isConsolePath()) return
  const n = (subs.get(slug) ?? 0) - 1
  if (n <= 0) {
    subs.delete(slug)
    tails.forget(slug)
    send({ t: "unsub", topic: "transcript", slug })
  } else {
    subs.set(slug, n)
  }
}

// A reader opened a local file: the first reader on a path sends `sub`; later ones bump the count.
// Before the socket opens it is a no-op that resubscribe() replays, exactly as a transcript is.
export function subscribeFile(path: string): void {
  if (isConsolePath()) return consoleSubscribeFile(path)
  const n = (fileSubs.get(path) ?? 0) + 1
  fileSubs.set(path, n)
  if (n === 1) send({ t: "sub", topic: "file", path })
}

// The last reader on a path sends `unsub` and forgets it; the others decrement.
export function unsubscribeFile(path: string): void {
  if (isConsolePath()) return consoleUnsubscribeFile(path)
  const n = (fileSubs.get(path) ?? 0) - 1
  if (n <= 0) {
    fileSubs.delete(path)
    send({ t: "unsub", topic: "file", path })
  } else {
    fileSubs.set(path, n)
  }
}

// Human-triggered recovery for a per-thread logical overflow or read-budget rejection. The server removed
// the failed subscription, so one explicit retry is at most one budgeted read + serialization. Success
// resumes push; another typed rejection restores the stable warning without reconnecting the board socket.
export function retryTranscriptSocket(slug: string): void {
  if (splitThreadKey(slug)) return consoleRetryTranscript(slug)
  if (!store.socketTranscriptFallbacks[slug]) return
  cancelBudgetRetry(slug)
  delete store.socketTranscriptFallbacks[slug]
  if (subs.has(slug)) send(transcriptSub(slug))
}

// A read-budget refusal is TRANSIENT by its own definition — the server names the retry-after — so the
// client retries on its own after that much (plus a little spread, so the tabs that were refused together
// do not all ask again in the same millisecond), up to MAX_BUDGET_RETRIES times per slug per live
// generation. Past that it is the banner's manual "Retry live", as it always was. An overflow is not
// retried here: its refusal is a property of the thread, and re-asking every edge would only re-trip it.
const MAX_BUDGET_RETRIES = 5
const BUDGET_RETRY_SPREAD_MS = 400
const budgetRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const budgetRetries = new Map<string, number>()

function scheduleBudgetRetry(slug: string, retryAfterMs: number): void {
  const attempts = budgetRetries.get(slug) ?? 0
  if (attempts >= MAX_BUDGET_RETRIES) return
  cancelBudgetRetry(slug)
  const delay = Math.max(1, retryAfterMs) + Math.random() * BUDGET_RETRY_SPREAD_MS
  budgetRetryTimers.set(slug, setTimeout(() => {
    budgetRetryTimers.delete(slug)
    budgetRetries.set(slug, attempts + 1)
    const fallback = store.socketTranscriptFallbacks[slug]
    if (!fallback || fallback.kind !== "read-budget") return
    delete store.socketTranscriptFallbacks[slug]
    if (subs.has(slug)) send(transcriptSub(slug))
  }, delay))
}

function cancelBudgetRetry(slug: string): void {
  const timer = budgetRetryTimers.get(slug)
  if (!timer) return
  clearTimeout(timer)
  budgetRetryTimers.delete(slug)
}

/**
 * Point the live feed at a DIFFERENT project, in place.
 *
 * The rail switches projects without a document load, and every stream in this module is bound to one
 * project: `wsUrl()` derives from `apiBase()`, which derives from the page's own path. So a switch is
 * a resync against a URL that has already changed — the same drop-and-reopen the seq-gap path uses,
 * plus the two pieces of per-project bookkeeping a seq gap must NOT clear:
 *
 *   · `subs` is keyed by THREAD SLUG, which is only unique within a project. Carrying it across would
 *     re-subscribe the new project's socket to the old project's threads, and slugs collide.
 *   · `connection` goes back to connecting, so the status bar stops claiming a live feed it no longer
 *     has while the new socket opens.
 *
 * `confirmed`/`fellBack` are deliberately KEPT: they describe whether this SERVER speaks /ws at all,
 * which is a property of the process, not of the project it happens to be serving.
 */
export function rebindProject(): void {
  stopConsoleFeed()
  subs.clear()
  // Absolute paths do not collide across projects the way slugs do, but the file gate is the NEW
  // project's, and the readers holding these are unmounting with the page they were on.
  fileSubs.clear()
  stream.reset()
  dropWs()
  resume.reset()
  store.connection = "connecting"
  noteFeedProject()
  // A session that fell back has no socket to re-open — its board comes down the EventSource, which is
  // bound to one project in exactly the same way and needs the same instruction. `rebindSSEProject` was
  // written for this and never wired up: it sat exported with no caller in the repo, so on any server
  // without `/ws` a project switch left the board fed by the project you just left. Same bug as
  // `0fb8574`, second instance, found while auditing the first.
  const restored = restoreSavedBoard()
  // The stream opens with the whole board, which answers for a restored one.
  if (fellBack) rebindSSEProject()
  else {
    // Asked for now rather than when the new project's socket says hello: the board is the long pole. One the
    // page already has needs only what changed since.
    if (restored) resume.catchUp()
    else resume.prefetch()
    connect()
  }
}

/**
 * Hand the live feed to the CONSOLE: drop this page's connection and start the Console's, which opens
 * one connection per project (consoleFeed.ts). The mirror of `rebindProject`, which takes it back.
 */
export function bindConsole(): void {
  subs.clear()
  fileSubs.clear()
  stream.reset()
  dropWs()
  resume.reset()
  // A session that fell back to SSE has its board coming down an EventSource bound to one project. The
  // Console has no use for it, and left open its notifications would double the Console's own.
  if (fellBack) suspendSSE()
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  feedProject = CONSOLE_FEED
  feedBound = true
  startConsoleFeed()
}

/**
 * Take the feed back from the Console for a page that shows no project's board — the grid. It is what a
 * cold load of that page would hold: the launching project's connection. Left with the Console instead,
 * N connections sit on a page that reads none of them, each dropping its frames and being reopened by
 * the watchdog for it, and the next visit to the Console started from feeds that had already answered a
 * board it had thrown away.
 */
export function leaveConsole(): void {
  if (feedProject !== CONSOLE_FEED && !consoleFeedActive()) return
  rebindProject()
}

/** Whose events this page hears: every project the Console is connected to, or the one the feed is on. */
export function listeningTo(): { console: boolean; projects: string[] } {
  if (feedIsConsole()) return { console: true, projects: consoleFeedProjects() }
  const project = feedProject ?? store.board?.projectSlug
  return { console: false, projects: project ? [project] : [] }
}

/** Is the live feed the Console's? What `feedIsBoundTo` is for a project page. */
export function feedIsConsole(): boolean {
  return feedBound && feedProject === CONSOLE_FEED && consoleFeedActive()
}

// Entry point (replaces connectSSE in main.tsx). Deferred to `load` so the socket doesn't consume one of
// Chrome's 6 per-host connection slots while Vite is still streaming modules in dev.
export function connectSync(queryClient: QueryClient): void {
  qc = queryClient
  // Commit to this page's project NOW, not when the socket actually opens. The open is deferred to
  // `load`, and in between the router renders and asks whether the feed is bound: answering "nothing is
  // bound yet" would make a cold load tear down and re-establish the connection main.tsx had already
  // arranged. The module is committed from here, so that is what it reports.
  noteFeedProject()
  // The board is read NOW, while the page is still loading: it is the page's one big payload, and the
  // socket only resumes from it. This read is also the page's first paint of the board — there is no
  // separate startup seed any more (App.tsx and StandaloneThreadPage each fetched one until 2026-10-14,
  // which with the socket's keyframe meant every load read the board twice).
  if (!isConsolePath()) {
    resume.prefetch()
    restoreSavedBoard()
  }
  const go = () => connect()
  if (document.readyState === "complete") go()
  else window.addEventListener("load", go, { once: true })
}

/**
 * `connectSync` for a page that loads on a bare `/`, which usually forwards to a board (routes.tsx). It names no
 * project, so a feed started there is the launching project's: a board read and a socket for a page about to be left,
 * and the board it forwards to read again at its own address. The board it lands on binds the feed, or `stayHome` does.
 */
export function connectSyncOnceSettled(queryClient: QueryClient): void {
  qc = queryClient
}

/** The page at `/` is staying, so it takes the launching project's feed, unless a board has bound one already. */
export function stayHome(): void {
  if (qc && !feedBound) connectSync(qc)
}
