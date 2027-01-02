import { test } from "node:test"
import assert from "node:assert/strict"
import type { BoardSnapshot, SocketServerMsg, ThreadView } from "@frizz/shared"

// THE CONSOLE'S FEED ACROSS ITS OWN LIFETIME — leaving it, coming back, and the projects that answer
// late. consoleFeed.test.ts pins the merge; this pins when the merged board may be
// SHOWN, because every bug here was a board shown with a project missing from it and nothing saying so.

type Listener = (event: unknown) => void

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []

  readonly url: string
  readonly sent: unknown[] = []
  readyState = FakeWebSocket.CONNECTING
  onopen: Listener | null = null
  onmessage: Listener | null = null
  onerror: Listener | null = null
  onclose: Listener | null = null

  constructor(url: string | URL) {
    this.url = String(url)
    FakeWebSocket.instances.push(this)
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.({})
  }

  message(message: SocketServerMsg): void {
    this.onmessage?.({ data: JSON.stringify(message) })
  }

  serverClose(): void {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({})
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data))
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED
  }
}

class FakeEventSource {
  static instances: FakeEventSource[] = []
  readonly url: string
  closed = false
  onopen: Listener | null = null
  onmessage: Listener | null = null
  onerror: Listener | null = null

  constructor(url: string | URL) {
    this.url = String(url)
    FakeEventSource.instances.push(this)
  }

  addEventListener(): void {}
  close(): void {
    this.closed = true
  }
}

const thread = (id: string): ThreadView => ({ id, title: id, dependsOn: [], needsYou: true }) as unknown as ThreadView
const hello: SocketServerMsg = { t: "hello", bootId: "boot-test", seq: 1 }
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}
// A project ANSWERS when its board read lands (board-resume.ts): each feed reads its project's board
// over HTTP, and the read is held here until the test answers it.
const pendingReads: { project: string; resolve: (response: Response) => void }[] = []
const readBoard = (url: string): Promise<Response> =>
  new Promise((resolve) => pendingReads.push({ project: new URL(url, "http://127.0.0.1:54917").pathname.split("/")[2]!, resolve }))
const answer = async (projectSlug: string, ids: string[], githubRepo?: string) => {
  const at = pendingReads.findLastIndex((read) => read.project === projectSlug)
  assert.ok(at >= 0, `a board read for ${projectSlug} is in flight`)
  const [read] = pendingReads.splice(at, 1)
  const board = { projectDir: `/fixture/${projectSlug}`, projectName: projectSlug, projectLabel: projectSlug, projectSlug, githubRepo, threads: ids.map(thread), errors: [], warnings: [] } as BoardSnapshot
  read!.resolve(new Response(JSON.stringify({ result: { board, seq: 1, bootId: "boot-test" } }), { status: 200 }))
  await settle()
}
const socketFor = (path: string) => FakeWebSocket.instances.filter((s) => new URL(s.url).pathname === path).at(-1)

test("the Console's feed shows a board only once every project in it has answered, across leaving and coming back", async () => {
  const globals = new Map<PropertyKey, PropertyDescriptor | undefined>()
  const install = (key: PropertyKey, value: unknown) => {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const replaced: string[] = []
  const here = { origin: "http://127.0.0.1:54917", pathname: "/", reload: () => {}, replace: (url: string) => replaced.push(url), assign: () => {} }
  const listeners = new Map<string, Listener[]>()
  const on = (type: string, fn: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), fn])
  const fire = (type: string) => { for (const fn of listeners.get(type) ?? []) fn({}) }
  install("WebSocket", FakeWebSocket)
  install("EventSource", FakeEventSource)
  install("location", here)
  install("window", { addEventListener: on, removeEventListener: () => {}, focus: () => {} })
  install("document", { readyState: "complete", hidden: false, addEventListener: on, removeEventListener: () => {} })
  install("setTimeout", (() => 0) as unknown as typeof setTimeout)
  install("clearTimeout", (() => {}) as unknown as typeof clearTimeout)
  install("setInterval", (() => 0) as unknown as typeof setInterval)
  install("clearInterval", (() => {}) as unknown as typeof clearInterval)
  install("fetch", readBoard as unknown as typeof fetch)

  const queryClient = { getQueryData: () => undefined, setQueryData: () => {}, invalidateQueries: async () => {} }

  try {
    const { store, resolveRoutedThread } = await import("../store.ts")
    const socket = await import("./socket.ts")
    const feed = await import("./consoleFeed.ts")
    const { githubRepoFor } = await import("../lib/githubAutolink.ts")
    const { forgetBoardsInPage } = await import("../lib/savedBoards.ts")
    feed.initConsoleFeed(queryClient as never)
    const ids = () => store.board?.threads.map((t) => t.id).sort() ?? null

    // A cold load of the grid holds the launching project's connection.
    here.pathname = "/"
    socket.connectSync(queryClient as never)
    const launching = new URL(socketFor("/_frizz/ws")!.url)
    assert.equal(launching.origin + launching.pathname, "ws://127.0.0.1:54917/_frizz/ws")
    assert.equal(launching.searchParams.get("patch"), "1")
    assert.ok(launching.searchParams.get("drafts"), "the page's one connection carries the shared draft")

    // 1. INTO THE CONSOLE: nothing is shown until both projects have answered.
    here.pathname = "/console"
    store.board = null
    socket.bindConsole()
    feed.setConsoleProjects(["alpha", "beta"])
    assert.equal(feed.consoleFeedPending("beta"), true)
    socketFor("/_frizz/alpha/ws")!.open()
    socketFor("/_frizz/alpha/ws")!.message(hello)
    await answer("alpha", ["a"], "o/alpha")
    assert.equal(store.board, null, "beta has not answered, so the board waits")
    // Each project's references link to ITS repo, read off its own board; the merged board has none.
    assert.equal(githubRepoFor("alpha"), "o/alpha")
    assert.equal(githubRepoFor("beta"), null, "a project whose board names no github.com repo links nothing")
    // A cold link to one of beta's threads is not MISSING while beta is still on its way: it stays parked,
    // where before it was sent off the Console to a full page.
    store.board = { projectDir: "", projectName: "Console", threads: [], errors: [], warnings: [] } as unknown as BoardSnapshot
    store.routeThreadSlug = "beta~b"
    resolveRoutedThread()
    assert.equal(store.routeThreadSlug, "beta~b", "a key whose project is loading stays parked")
    assert.deepEqual(replaced, [], "…and the page is not sent away to look for it")
    store.routeThreadSlug = null
    store.board = null
    socketFor("/_frizz/beta/ws")!.open()
    socketFor("/_frizz/beta/ws")!.message(hello)
    await answer("beta", ["b"])
    assert.deepEqual(ids(), ["alpha~a", "beta~b"])
    assert.equal(feed.consoleFeedPending(), false)
    // Each socket, once its project's board landed, named the board's seq to resume from — and was sent
    // no board: the read over HTTP is the only one.
    assert.deepEqual(socketFor("/_frizz/beta/ws")!.sent, [{ t: "board", bootId: "boot-test", seq: 1 }])
    // The control: a key whose project is NOT on its way is missing, and goes to its full page as before.
    store.routeThreadSlug = "gamma~c"
    resolveRoutedThread()
    assert.equal(store.routeThreadSlug, null)
    assert.equal(replaced.length, 1, "a key no project is bringing is handed to the full page")
    replaced.length = 0

    // 2. A RESTART OF FEEDS THAT ALREADY ANSWERED waits for fresh reads. The route re-binds whenever
    //    the feed stops reporting itself as the Console's; the feeds it found had answered a board that
    //    the re-bind threw away, and publishing on their word showed an EMPTY Console that stayed empty
    //    for every project with nothing new to say.
    const alphaBefore = socketFor("/_frizz/alpha/ws")!
    socket.bindConsole()
    feed.setConsoleProjects(["alpha", "beta"])
    assert.equal(store.board, null, "no board until the restarted feeds answer again")
    assert.notEqual(socketFor("/_frizz/alpha/ws"), alphaBefore, "a fresh connection, and a fresh read")
    socketFor("/_frizz/alpha/ws")!.open()
    socketFor("/_frizz/alpha/ws")!.message(hello)
    await answer("alpha", ["a"])
    assert.equal(store.board, null, "the restart's reads are what count, and beta's has not landed")
    socketFor("/_frizz/beta/ws")!.open()
    socketFor("/_frizz/beta/ws")!.message(hello)
    await answer("beta", ["b"])
    assert.deepEqual(ids(), ["alpha~a", "beta~b"])

    // 3. THE GRID TAKES THE FEED BACK. The Console's connections serve nothing there; left open, each one
    //    dropped its frames and was reopened by the watchdog, forever.
    const consoleSockets = [socketFor("/_frizz/alpha/ws")!, socketFor("/_frizz/beta/ws")!]
    here.pathname = "/"
    socket.leaveConsole()
    assert.ok(consoleSockets.every((s) => s.readyState === FakeWebSocket.CLOSED), "the Console's connections close")
    assert.equal(githubRepoFor("alpha"), null, "…and take their projects' repos with them")
    assert.equal(socket.feedIsConsole(), false)
    const launcher = socketFor("/_frizz/ws")!
    assert.equal(launcher.readyState, FakeWebSocket.CONNECTING, "the grid holds what a cold load of it would")
    // …and a wake on the grid is the ordinary launching-project reconnect, nothing of the Console's.
    fire("focus")
    assert.equal(FakeWebSocket.instances.filter((s) => s.url.includes("/alpha/") && s.readyState !== FakeWebSocket.CLOSED).length, 0)

    // 4. BACK TO THE CONSOLE from the grid: fresh connections, and the boards it was left with at once
    //    (lib/savedBoards.ts).
    here.pathname = "/console"
    store.board = null
    socket.bindConsole()
    feed.setConsoleProjects(["alpha", "beta"])
    assert.deepEqual(ids(), ["alpha~a", "beta~b"])
    socketFor("/_frizz/alpha/ws")!.open()
    socketFor("/_frizz/alpha/ws")!.message(hello)
    socketFor("/_frizz/beta/ws")!.open()
    socketFor("/_frizz/beta/ws")!.message(hello)
    // A wake while the Console holds the feed never reopens the launching project's connection.
    const before = FakeWebSocket.instances.length
    fire("focus")
    assert.equal(FakeWebSocket.instances.slice(before).filter((s) => new URL(s.url).pathname === "/_frizz/ws").length, 0)

    // 4½. THE PHONE'S PROJECTS PAGE KEEPS THE FEED (2026-12-03). Opened from the Console's ‹, its checked
    //     row goes Back there, and a feed handed back on the way started over: no board, every project read
    //     again. A project's board came back as it was left, and so does the Console's now.
    const delta = (seq: number, id: string) => ({ t: "event", event: { type: "board-delta", seq, bootId: "boot-test", upserts: [thread(id)], removed: [] } }) as SocketServerMsg
    const kept = [socketFor("/_frizz/alpha/ws")!, socketFor("/_frizz/beta/ws")!]
    here.pathname = "/"
    const release = feed.keepConsoleFeedOn("/")
    kept[0]!.message(delta(2, "a2"))
    assert.deepEqual(ids(), ["alpha~a", "alpha~a2", "beta~b"], "what happens meanwhile still lands")
    here.pathname = "/console"
    release()
    assert.equal(socket.feedIsConsole(), true, "back on the Console, nothing to bind again")
    assert.ok(kept.every((s) => s.readyState === FakeWebSocket.OPEN), "on the same connections")
    // The control: a `/` that keeps nothing (a bare `/` forwarding) is not the Console's page, and drops it.
    here.pathname = "/"
    kept[1]!.message(delta(2, "b2"))
    assert.deepEqual(ids(), ["alpha~a", "alpha~a2", "beta~b"], "released, the page writes nothing to the board")
    here.pathname = "/console"

    // 5. A HELLO MAKES THE SOCKET READY FOR TRANSCRIPTS, whether or not the board's read has landed:
    //    a project whose board is slow to read still pushes its transcripts. (A board too big for its
    //    socket used to be the case that left one unready; no board rides the socket now.)
    const alpha = socketFor("/_frizz/alpha/ws")!
    socket.leaveConsole()
    forgetBoardsInPage()
    here.pathname = "/console"
    socket.bindConsole()
    feed.setConsoleProjects(["alpha"])
    const slow = socketFor("/_frizz/alpha/ws")!
    assert.notEqual(slow, alpha)
    slow.open()
    feed.consoleSubscribeTranscript("alpha~a")
    assert.deepEqual(slow.sent, [], "nothing is sent before the connection is ready")
    slow.message(hello)
    assert.deepEqual(slow.sent, [{ t: "sub", topic: "transcript", slug: "a" }], "the transcript subscription goes out under the real slug")
    await answer("alpha", ["a"])
    assert.deepEqual(slow.sent.at(-1), { t: "board", bootId: "boot-test", seq: 1 }, "and the board's seq once it lands")

    // 6. THE SHARED NEW-THREAD DRAFT RIDES ONE CONNECTION, and moves when its project leaves the Console.
    const asksForDrafts = (path: string) => new URL(socketFor(path)!.url).searchParams.has("drafts")
    feed.setConsoleProjects(["alpha", "beta"])
    socketFor("/_frizz/beta/ws")!.open()
    assert.equal(asksForDrafts("/_frizz/alpha/ws"), true, "the first project's connection carries the draft")
    assert.equal(asksForDrafts("/_frizz/beta/ws"), false, "…and no other, or each change arrives once per project")
    const betaBefore = socketFor("/_frizz/beta/ws")!
    feed.setConsoleProjects(["beta"])
    assert.notEqual(socketFor("/_frizz/beta/ws"), betaBefore, "the surviving project reopens its connection")
    assert.equal(asksForDrafts("/_frizz/beta/ws"), true, "…asking for the draft, so the Console keeps hearing it")
  } finally {
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test("a session on the SSE fallback hands its stream over to the Console, and gets it back for a project", async () => {
  const globals = new Map<PropertyKey, PropertyDescriptor | undefined>()
  const install = (key: PropertyKey, value: unknown) => {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const here = { origin: "http://127.0.0.1:54917", pathname: "/", reload: () => {}, replace: () => {}, assign: () => {} }
  const listeners = new Map<string, Listener[]>()
  const on = (type: string, fn: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), fn])
  install("WebSocket", FakeWebSocket)
  install("EventSource", FakeEventSource)
  install("location", here)
  install("window", { addEventListener: on, removeEventListener: () => {}, focus: () => {} })
  install("document", { readyState: "complete", hidden: false, addEventListener: on, removeEventListener: () => {} })
  install("setTimeout", (() => 0) as unknown as typeof setTimeout)
  install("clearTimeout", (() => {}) as unknown as typeof clearTimeout)
  install("setInterval", (() => 0) as unknown as typeof setInterval)
  install("clearInterval", (() => {}) as unknown as typeof clearInterval)
  install("fetch", (() => new Promise(() => {})) as unknown as typeof fetch)

  try {
    FakeWebSocket.instances = []
    FakeEventSource.instances = []
    const socket = await import(`./socket.ts?sse-${Date.now()}`)
    here.pathname = "/"
    socket.connectSync({ getQueryData: () => undefined, setQueryData: () => {}, invalidateQueries: async () => {} } as never)
    FakeWebSocket.instances[0]!.serverClose() // never opened → the server has no /ws → commit to SSE
    const unprefixed = FakeEventSource.instances[0]!
    assert.equal(unprefixed.url, "/_frizz/events")

    here.pathname = "/console"
    socket.bindConsole()
    assert.equal(unprefixed.closed, true, "the launching project's stream closes when the Console takes the feed")
    // Its error handler and the wake signals would reopen it unprefixed — the launching project, whose
    // notifications then doubled the Console's own. They must not.
    unprefixed.onerror?.({})
    for (const fn of listeners.get("focus") ?? []) fn({})
    assert.equal(FakeEventSource.instances.length, 1, "nothing reopens it while the Console holds the feed")

    here.pathname = "/project/alpha"
    socket.rebindProject()
    assert.equal(FakeEventSource.instances.at(-1)?.url, "/_frizz/alpha/events", "a project page gets its own stream back")
  } finally {
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
