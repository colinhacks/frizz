import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import type { BoardDelta, BoardSnapshot, BoardState, ProjectCard, SocketServerMsg, ThreadView } from "@frizz/shared"

// A PAGE DRAWN FROM A BOARD IT KEPT (lib/savedBoards.ts), through the real feeds: what goes on the page before
// the server answers, what ends that, and what waits for it. First a phone opening on the copy it has on disk,
// then any page moving between projects.

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []
  readonly sent: unknown[] = []
  readyState = FakeWebSocket.CONNECTING
  onopen: ((e: unknown) => void) | null = null
  onmessage: ((e: unknown) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  onclose: ((e: unknown) => void) | null = null
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this)
  }
  say(message: SocketServerMsg): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.({})
    this.onmessage?.({ data: JSON.stringify(message) })
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data))
  }
  close(): void {
    this.readyState = FakeWebSocket.CLOSED
  }
}

const disk = new Map<string, Response>()
const cache = {
  match: async (key: string | Request) => disk.get(String(key))?.clone(),
  put: async (key: string, value: Response) => void disk.set(key, value),
  delete: async (key: string) => disk.delete(key),
  keys: async () => [...disk.keys()],
}
const entry = (project: string) => `https://saved.invalid/${project}`
const held = async (project: string) => (await disk.get(entry(project))?.clone().json()) as BoardState | undefined

const thread = (id: string): ThreadView => ({ id, title: id, dependsOn: [], needsYou: true }) as unknown as ThreadView
const boardOf = (project: string, ids: string[]) => ({ projectDir: `/fixture/${project}`, projectName: project, projectLabel: project, projectSlug: project, projectId: `id-${project}`, threads: ids.map(thread), errors: [], warnings: [] }) as BoardSnapshot
const keep = (project: string, ids: string[], { seq = 5, build = "/assets/one.js", age = 60_000 } = {}) =>
  disk.set(entry(project), new Response(JSON.stringify({ board: boardOf(project, ids), seq, bootId: "boot" }), { headers: { "x-frizz-build": build, "x-frizz-saved-at": String(Date.now() - age) } }))

interface Request { project: string; name: string; resolve: (response: Response) => void; reject: (error: unknown) => void }
const requests: Request[] = []
const inFlight = (name: string, project: string) => requests.filter((r) => r.name === name && r.project === project)
const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve))
}
/** Fails at once on work still pending, where awaiting it would hang the run. */
const now = async (work: Promise<unknown>) => {
  const pending = {}
  assert.notEqual(await Promise.race([work, settle().then(() => pending)]), pending, "still waiting")
}
const answerBoard = async (project: string, ids: string[], seq: number, threads = ids.map(thread), bootId = "boot") => {
  const at = requests.findLastIndex((r) => r.name === "boardState" && r.project === project)
  const [read] = requests.splice(at, 1)
  read!.resolve(new Response(JSON.stringify({ result: { board: { ...boardOf(project, []), threads }, seq, bootId } })))
  await settle()
}

/** The waits these tests step through by hand: the next task, the first save, a held write's limit. */
const STEPPED = new Set([0, 3_000, 20_000])
const timers = new Map<number, { fn: () => void; ms: number }>()
/** Run every timer of `ms`, and leave the rest waiting. */
const elapse = async (ms: number) => {
  for (const [id, timer] of [...timers]) if (timer.ms === ms && timers.delete(id)) timer.fn()
  await settle()
}

const here = { origin: "http://127.0.0.1:54917", href: "http://127.0.0.1:54917/", pathname: "/project/acme", search: "", reload: () => {}, replace: () => {}, assign: () => {} }
let phone = true
const globals = new Map<PropertyKey, PropertyDescriptor | undefined>()
const install = (key: PropertyKey, value: unknown) => {
  if (!globals.has(key)) globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
}

async function app() {
  const { store, resetProjectState, resolveRoutedThread } = await import("../store.ts")
  const socket = await import("./socket.ts")
  const consoleFeed = await import("./consoleFeed.ts")
  const saved = await import("../lib/savedBoards.ts")
  const { rpc, rpcFor } = await import("./rpc.ts")
  const { withDeliveryRetry } = await import("../lib/eagerComposerSubmission.ts")
  /** Move to another board, as a click on the rail does. */
  const go = async (path: string, opening = false) => {
    here.pathname = path
    resetProjectState()
    if (opening) saved.forgetBoardsInPage()
    requests.length = 0
    FakeWebSocket.instances.length = 0
    if (path === "/console") socket.bindConsole()
    else socket.rebindProject()
    await settle()
  }
  /** Land there on a page that has shown no board, as an app just opened has not. */
  const open = (path: string) => go(path, true)
  const ids = () => store.board?.threads.map((t) => t.id).sort() ?? null
  return { store, resolveRoutedThread, consoleFeed, saved, rpc, rpcFor, withDeliveryRetry, leaveConsole: socket.leaveConsole, go, open, ids }
}

before(async () => {
  const quiet = { addEventListener: () => {}, removeEventListener: () => {} }
  install("WebSocket", FakeWebSocket)
  install("location", here)
  install("window", { ...quiet, focus: () => {}, matchMedia: () => ({ ...quiet, get matches() { return phone } }) })
  install("document", { ...quiet, readyState: "complete", hidden: false, querySelector: () => ({ getAttribute: () => "/assets/one.js" }) })
  install("caches", { open: async () => cache, delete: async () => disk.clear() })
  let id = 0
  const real = { set: setTimeout, clear: clearTimeout }
  install("setTimeout", (fn: () => void, ms = 0) => (STEPPED.has(ms) ? (timers.set(++id, { fn, ms }), id) : real.set(fn, ms).unref()))
  install("clearTimeout", (timer: number) => void (timers.delete(timer) || real.clear(timer)))
  install("setInterval", () => 0)
  install("clearInterval", () => {})
  install("fetch", (url: string) => new Promise((resolve, reject) => {
    const [, , project, , name] = new URL(url, here.origin).pathname.split("/")
    requests.push({ project: project!, name: name!, resolve, reject })
  }))
  const socket = await import("./socket.ts")
  socket.connectSync({ getQueryData: () => undefined, setQueryData: () => {}, invalidateQueries: async () => {} } as never)
})

after(() => {
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else delete (globalThis as Record<PropertyKey, unknown>)[key]
  }
})

test("the kept board is drawn until the live one answers, and a live board is kept for next time", async () => {
  const { open, ids, saved } = await app()
  keep("acme", ["old"])
  await open("/project/acme")
  assert.deepEqual(ids(), ["old"])
  assert.equal(saved.boardIsSaved(""), true)
  await answerBoard("acme", ["new"], 9)
  assert.deepEqual(ids(), ["new"])
  assert.equal(saved.boardIsSaved(""), false)
  await elapse(3_000)
  const after = await held("acme")
  assert.deepEqual([after?.seq, after?.board.threads.map((t) => t.id)], [9, ["new"]])
})

test("a read that finds nothing changed still makes the kept board the live one", async () => {
  const { open, saved } = await app()
  keep("acme", ["same"], { seq: 9 })
  await open("/project/acme")
  await answerBoard("acme", ["same"], 9)
  assert.equal(saved.boardIsSaved(""), false)
})

test("a board from another build, an old one, and a computer's page are not drawn from", async () => {
  const { open, ids } = await app()
  keep("acme", ["old"], { build: "/assets/two.js" })
  await open("/project/acme")
  assert.equal(ids(), null)
  keep("acme", ["old"], { age: 15 * 24 * 60 * 60_000 })
  await open("/project/acme")
  assert.equal(ids(), null)
  keep("acme", ["old"])
  phone = false
  await open("/project/acme")
  phone = true
  assert.equal(ids(), null)
})

test("a kept board never lands on a page that moved to another project, or over a live one", async () => {
  const { open, ids } = await app()
  keep("acme", ["old"])
  const leaving = open("/project/acme")
  await open("/project/globex")
  await leaving
  assert.equal(ids(), null)
  await answerBoard("globex", ["live"], 2)
  assert.deepEqual(ids(), ["live"])
})

test("leaving a project keeps its board as it stood", async () => {
  const { open } = await app()
  disk.clear()
  await open("/project/acme")
  await answerBoard("acme", ["latest"], 12)
  await open("/project/globex")
  await elapse(0)
  assert.equal((await held("acme"))?.seq, 12)

  // The address moves to the Console before the page lets go of the project's board.
  disk.clear()
  await open("/project/acme")
  await answerBoard("acme", ["later"], 13)
  await open("/console")
  await elapse(0)
  assert.equal((await held("acme"))?.seq, 13)
})

// Pullfrog on #365: a child thread that stopped as the page was left was kept running, at a seq that said it was current.
test("a board whose resting children are still being read is not kept", async () => {
  const { go, open, consoleFeed } = await app()
  let seq = 100
  for (const path of ["/project/acme", "/console"]) {
    for (const landed of [false, true]) {
      disk.clear()
      await open(path)
      if (path === "/console") consoleFeed.setConsoleProjects(["acme"])
      await settle()
      const kid = { ...thread("kid"), parentSlug: "finished", runtime: "running" } as ThreadView
      await answerBoard("acme", [], ++seq, [thread("finished"), kid])
      const socket = FakeWebSocket.instances.findLast((each) => each.url.includes("/acme/ws"))!
      socket.say({ t: "event", event: { type: "board-delta", bootId: "boot", seq: ++seq, upserts: [], removed: [], resting: { finished: ["kid"] } } })
      await settle()
      const [read] = inFlight("boardChildren", "acme")
      assert.ok(read, `${path}: the child it names is read`)
      if (landed) read.resolve(new Response(JSON.stringify({ result: { threads: [{ ...kid, runtime: "turn-idle" }] } })))
      await settle()
      await go("/project/globex")
      await elapse(0)
      const kept = await held("acme")
      assert.deepEqual([kept?.seq, kept?.board.threads.find((t) => t.id === "kid")?.runtime], landed ? [seq, "turn-idle"] : [undefined, undefined], path)
    }
  }
})

test("a write waits for the live board, and one that waited too long is handed back for good", async () => {
  const { open, rpc, withDeliveryRetry } = await app()
  keep("acme", ["old"])
  await open("/project/acme")
  const sent = rpc.followUp({ slug: "old" } as never)
  await settle()
  assert.equal(inFlight("followUp", "acme").length, 0)
  await answerBoard("acme", ["old"], 9)
  const [write] = inFlight("followUp", "acme")
  assert.ok(write, "sent once the board answered")
  write.resolve(new Response(JSON.stringify({ result: { ok: true } })))
  await sent

  // As the composer sends it, which tries again after anything it may.
  const handedBack = () => withDeliveryRetry(() => rpc.followUp({ slug: "old" } as never) as never, () => {}, async () => {}).then(
    () => assert.fail("sent"),
    () => assert.equal(inFlight("followUp", "acme").length, 0),
  )
  await open("/project/acme")
  const late = handedBack()
  await settle()
  await elapse(20_000)
  await now(late)
  await answerBoard("acme", ["old"], 9)
  assert.equal(inFlight("followUp", "acme").length, 0, "nor once the board does answer")
})

test("a write still waiting when the page leaves its board is never sent", async () => {
  const { open, rpc, rpcFor, consoleFeed } = await app()
  keep("acme", ["old"])
  await open("/project/acme")
  const fromProject = assert.rejects(rpc.followUp({ slug: "old" } as never) as never)
  await settle()
  await open("/console")
  await now(fromProject)
  consoleFeed.setConsoleProjects(["acme"], false)
  await settle()
  const fromConsole = assert.rejects(rpcFor("acme").followUp({ slug: "old" } as never) as never)
  await settle()
  consoleFeed.setConsoleProjects([])
  await now(fromConsole)
  assert.equal(inFlight("followUp", "acme").length, 0)
})

test("a Done goes out only if its thread is still at the rest the kept row showed", async () => {
  const { open, rpc, rpcFor, consoleFeed } = await app()
  const at = (id: string, minute: string) => ({ ...thread(id), lastAssistantAt: `2026-01-01T00:${minute}:00Z` }) as ThreadView
  const handedBack: string[] = []
  const done = (api: typeof rpc, slug: string) => void api.completeThread({ slug, sessionId: "s", terminateLive: false }).catch(() => handedBack.push(slug))
  for (const path of ["/console", "/project/acme"]) {
    const board = { ...boardOf("acme", []), threads: [at("same", "01"), at("moved", "01")] }
    disk.set(entry("acme"), new Response(JSON.stringify({ board, seq: 5, bootId: "boot" }), { headers: { "x-frizz-build": "/assets/one.js", "x-frizz-saved-at": String(Date.now()) } }))
    await open(path)
    if (path === "/console") consoleFeed.setConsoleProjects(["acme"])
    await settle()
    const api = path === "/console" ? rpcFor("acme") : rpc
    done(api, "same")
    done(api, "moved")
    void api.followUp({ slug: "moved" } as never)
    await settle()
    await answerBoard("acme", [], 9, [at("same", "01"), at("moved", "02")])
    assert.deepEqual(handedBack.splice(0), ["moved"], path)
    assert.deepEqual([inFlight("completeThread", "acme").length, inFlight("followUp", "acme").length], [1, 1], path)
  }
})

test("a Wake now goes out whatever the thread has said since, unless it was snoozed afresh", async () => {
  const { open, rpc } = await app()
  const at = (id: string, minute: string, hour: string) => ({ ...thread(id), lastAssistantAt: `2026-01-01T00:${minute}:00Z`, snooze: { kind: "until", until: `2099-01-01T${hour}:00:00Z` } }) as ThreadView
  const handedBack: string[] = []
  const board = { ...boardOf("acme", []), threads: [at("spoke", "01", "09"), at("resnoozed", "01", "09"), at("woken", "01", "09")] }
  disk.set(entry("acme"), new Response(JSON.stringify({ board, seq: 5, bootId: "boot" }), { headers: { "x-frizz-build": "/assets/one.js", "x-frizz-saved-at": String(Date.now()) } }))
  await open("/project/acme")
  for (const slug of ["spoke", "resnoozed", "woken"]) void rpc.setThreadSnooze({ slug, sessionId: "s", until: null, prompt: null }).catch(() => handedBack.push(slug))
  await settle()
  assert.equal(inFlight("setThreadSnooze", "acme").length, 0)
  await answerBoard("acme", [], 9, [at("spoke", "02", "09"), at("resnoozed", "01", "18"), thread("woken")])
  assert.deepEqual(handedBack, ["resnoozed"])
  assert.equal(inFlight("setThreadSnooze", "acme").length, 2)
})

test("the Console is disconnected, not connecting, once the server's list of projects can't be read", async () => {
  const { open, consoleFeed, store } = await app()
  keep("acme", ["a"])
  await open("/console")
  consoleFeed.setConsoleProjects(["acme"], false)
  assert.equal(store.connection, "connecting")
  consoleFeed.noteProjectsUnread()
  assert.equal(store.connection, "closed")
  consoleFeed.setConsoleProjects(["acme"])
  assert.equal(store.connection, "connecting", "its project is being connected to")
})

test("a thread the kept board lacks is asked for, not called missing", async () => {
  const { open, store, resolveRoutedThread } = await app()
  keep("acme", ["old"])
  await open("/project/acme")
  store.routeThreadSlug = "started-since"
  resolveRoutedThread()
  await settle()
  assert.equal(store.routeThreadSlug, "started-since")
  assert.equal(inFlight("boardThreads", "acme").length, 1)
  store.routeThreadSlug = null

  // Nor does it say how many resting children the server leaves out by now, so the palette asks for those too.
  const { searchDone } = await import("../lib/doneHistory.ts")
  const search = searchDone("old")
  assert.equal(inFlight("boardChildren", "acme").length, 1)
  search.cancel()
})

test("the Console draws each project's kept board, connects to the ones the server names, and marks each until it answers", async () => {
  const { open, ids, saved, consoleFeed, rpcFor, store, resolveRoutedThread } = await app()
  keep("acme", ["a"])
  keep("globex", ["g"])
  keep("gone", ["x"])
  await open("/console")
  FakeWebSocket.instances.length = 0
  consoleFeed.setConsoleProjects(["acme", "globex", "gone"], false)
  await settle()
  assert.deepEqual(ids(), ["acme~a", "globex~g", "gone~x"])
  assert.equal(FakeWebSocket.instances.length + requests.length, 0, "nothing is asked of a project the server has not named")

  store.routeThreadSlug = "acme~a"
  resolveRoutedThread()
  assert.equal(store.routeThreadSlug, null, "a thread the kept board holds opens")
  store.drawers = []
  store.routeThreadSlug = "acme~started-since"
  resolveRoutedThread()
  assert.equal(store.routeThreadSlug, "acme~started-since", "one it lacks waits for the live board")
  store.routeThreadSlug = null

  consoleFeed.setConsoleProjects(["acme", "globex"])
  await settle()
  assert.deepEqual(ids(), ["acme~a", "globex~g"])
  assert.equal(FakeWebSocket.instances.length, 2)
  await answerBoard("acme", ["a", "b"], 9)
  assert.deepEqual([saved.boardIsSaved("acme"), saved.boardIsSaved("globex")], [false, true])

  void rpcFor("acme").followUp({ slug: "a" } as never)
  void (rpcFor("globex").followUp({ slug: "g" } as never) as Promise<unknown>).catch(() => {})
  await settle()
  assert.deepEqual([inFlight("followUp", "acme").length, inFlight("followUp", "globex").length], [1, 0], "only the project still on its kept board waits")

  await elapse(3_000)
  const after = await held("acme")
  assert.deepEqual([after?.seq, after?.board.projectSlug, after?.board.threads.map((t) => t.id)], [9, "acme", ["a", "b"]], "kept as the project's own page would keep it")
  assert.equal((await held("globex"))?.seq, 5, "a board nobody vouched for is not written back")
})

/** What the server says `project`'s kept board has missed. */
const answerMissed = async (project: string, out: Partial<BoardDelta> | "expired" | "boot" | null) => {
  const [ask] = inFlight("boardDeltas", project)
  assert.ok(ask, `${project} was asked about`)
  requests.splice(requests.indexOf(ask), 1)
  const deltas = typeof out === "object" && out ? [{ type: "board-delta", bootId: "boot", upserts: [], removed: [], ...out }] : []
  ask.resolve(new Response(JSON.stringify({ result: typeof out === "string" ? { bootId: "boot", resync: out } : { bootId: "boot", deltas } })))
  await settle()
}
/** The server's side of the socket the page just opened to `project`. */
const serverOf = (project: string) => {
  const socket = FakeWebSocket.instances.findLast((each) => each.url.includes(`/${project}/ws`))
  assert.ok(socket, `a socket to ${project}`)
  return socket
}
const hello = (bootId = "boot", seq = 0): SocketServerMsg => ({ t: "hello", bootId, seq, ping: true })

test("a computer's page moving back to a project draws it at once, and asks only for what changed", async () => {
  const { go, open, ids, saved, rpc } = await app()
  phone = false
  disk.clear()
  await open("/project/acme")
  await answerBoard("acme", ["a"], 9)
  await go("/project/globex")
  await answerBoard("globex", ["g"], 3)

  const moving = go("/project/acme")
  assert.deepEqual(ids(), ["a"], "before anything is awaited")
  await moving
  assert.equal(inFlight("boardState", "acme").length, 0)

  const held = rpc.followUp({ slug: "a" } as never)
  await settle()
  assert.equal(inFlight("followUp", "acme").length, 0, "the server may yet say something changed")
  await answerMissed("acme", null)
  assert.equal(saved.boardIsSaved(""), false)
  const [write] = inFlight("followUp", "acme")
  assert.ok(write, "nothing had")
  write.resolve(new Response(JSON.stringify({ result: { ok: true } })))
  await held

  await go("/project/globex")
  await answerMissed("globex", { seq: 5, from: 3, upserts: [thread("h")], removed: ["g"] })
  assert.deepEqual([ids(), saved.boardIsSaved("")], [["h"], false])
  serverOf("globex").say(hello())
  assert.deepEqual(serverOf("globex").sent, [{ t: "board", bootId: "boot", seq: 5 }], "the socket carries on from there")
  assert.equal(disk.size, 0, "a computer writes none to disk")
  phone = true
})

test("a Done clicked as a computer's page moves back is held back when its thread moved on meanwhile", async () => {
  const { go, open, rpc } = await app()
  phone = false
  await open("/project/acme")
  await answerBoard("acme", ["same", "moved"], 9)
  await go("/project/globex")
  await go("/project/acme")
  const handedBack: string[] = []
  for (const slug of ["same", "moved"]) void rpc.completeThread({ slug, sessionId: "s", terminateLive: false }).catch(() => handedBack.push(slug))
  const moved = { ...thread("moved"), lastAssistantAt: "2026-01-01T00:02:00Z" } as ThreadView
  await settle()
  await answerMissed("acme", { seq: 10, from: 9, upserts: [moved] })
  assert.deepEqual([handedBack, inFlight("completeThread", "acme").length], [["moved"], 1])
  phone = true
})

test("an answer older than the board the socket announced lets no write go", async () => {
  const { go, open, rpc, rpcFor, consoleFeed } = await app()
  phone = false
  for (const path of ["/console", "/project/acme"]) {
    for (const overtaken of ["what changed", "the whole board"]) {
      await open("/project/acme")
      await answerBoard("acme", ["a"], 9)
      await go("/project/globex")
      await go(path)
      if (path === "/console") consoleFeed.setConsoleProjects(["acme"])
      await settle()
      const api = path === "/console" ? rpcFor("acme") : rpc
      void (api.followUp({ slug: "a" } as never) as Promise<unknown>).catch(() => {})
      await settle()
      if (overtaken === "the whole board") await answerMissed("acme", "expired")
      serverOf("acme").say(hello("boot", 10))
      await settle()
      if (overtaken === "the whole board") await answerBoard("acme", ["a"], 9)
      else await answerMissed("acme", null)
      assert.equal(inFlight("followUp", "acme").length, 0, `${path}, ${overtaken}`)
      serverOf("acme").say({ t: "event", event: { type: "board-delta", bootId: "boot", seq: 10, from: 9, upserts: [thread("b")], removed: [] } })
      await settle()
      assert.equal(inFlight("followUp", "acme").length, 1, `${path}, ${overtaken}`)
    }
  }
  phone = true
})

test("a board the server can't carry on, or from before it restarted, is read again", async () => {
  const { go, open, saved } = await app()
  phone = false
  for (const answer of ["expired", "boot", "hello"] as const) {
    await open("/project/acme")
    await answerBoard("acme", ["a"], 9)
    await go("/project/globex")
    await go("/project/acme")
    // The restart is heard of from whichever answers first.
    if (answer === "hello") {
      serverOf("acme").say(hello("boot-2"))
      await settle()
      await answerMissed("acme", null)
      assert.equal(saved.boardIsSaved(""), true, "what the old server said of its board is no answer")
      await answerBoard("acme", ["a"], 9)
      assert.equal(saved.boardIsSaved(""), true, "nor is a board it read")
    }
    else await answerMissed("acme", answer)
    await settle()
    assert.equal(saved.boardIsSaved(""), true, answer)
    await answerBoard("acme", ["b"], 2, undefined, answer === "expired" ? "boot" : "boot-2")
    assert.equal(saved.boardIsSaved(""), false, answer)
  }
  phone = true
})

test("All projects and a project hand each other their boards", async () => {
  const { go, open, ids, consoleFeed, saved, leaveConsole } = await app()
  phone = false
  await open("/console")
  consoleFeed.setConsoleProjects(["acme", "globex"])
  await answerBoard("acme", ["a"], 9)
  assert.equal(ids(), null, "waits for every project")
  await answerBoard("globex", ["g"], 3)

  await go("/project/acme")
  assert.deepEqual([ids(), inFlight("boardState", "acme").length], [["a"], 0])
  serverOf("acme").say(hello())
  serverOf("acme").say({ t: "event", event: { type: "board-delta", bootId: "boot", seq: 10, upserts: [thread("b")], removed: [] } })

  await go("/console")
  consoleFeed.setConsoleProjects(["acme", "globex"])
  assert.deepEqual(ids(), ["acme~a", "acme~b", "globex~g"], "as each was last shown")
  await settle()
  assert.equal(requests.filter((r) => r.name === "boardState").length, 0)
  await answerMissed("acme", null)
  assert.deepEqual([saved.boardIsSaved("acme"), saved.boardIsSaved("globex")], [false, true])

  // By way of the Projects page, which takes the feed from All projects and has no board of its own.
  await answerMissed("globex", { seq: 4, from: 3, upserts: [thread("h")] })
  here.pathname = "/"
  leaveConsole()
  await settle()
  await go("/project/globex")
  assert.deepEqual([ids(), inFlight("boardState", "globex").length], [["g", "h"], 0])
  await go("/console")
  consoleFeed.setConsoleProjects(["acme", "globex", "initech"])
  assert.equal(ids(), null, "a project this page has not shown is waited for, as before")
  await settle()
  await answerBoard("initech", ["i"], 1)
  assert.deepEqual(ids(), ["acme~a", "acme~b", "globex~g", "globex~h", "initech~i"])
  phone = true
})

test("a kept board whose address now names another project is not drawn", async () => {
  const { go, open, ids } = await app()
  const { keepProjectCards, resetProjectCardsKeptForTests } = await import("../lib/projectCardKept.ts")
  for (const computer of [true, false]) {
    phone = !computer
    disk.clear()
    await open("/project/acme")
    await answerBoard("acme", ["a"], 9)
    await go("/project/globex")
    if (!computer) keep("acme", ["a"])
    keepProjectCards([{ id: "another", slug: "acme", name: "acme" } as ProjectCard])
    if (computer) await go("/project/acme")
    else await open("/project/acme")
    assert.equal(ids(), null, computer ? "in the page" : "on disk")
    resetProjectCardsKeptForTests()
  }
  phone = true
})

test("a write made on a kept board is handed back when its address is another project's by now", async () => {
  const { open, ids, consoleFeed, rpc, rpcFor } = await app()
  for (const path of ["/project/acme", "/console"]) {
    keep("acme", ["a"], { seq: 20 })
    await open(path)
    if (path === "/console") consoleFeed.setConsoleProjects(["acme"])
    await settle()
    let handedBack = false
    const api = path === "/console" ? rpcFor("acme") : rpc
    void (api.followUp({ slug: "a" } as never) as Promise<unknown>).catch(() => (handedBack = true))
    await settle()
    const [read] = inFlight("boardState", "acme")
    read!.resolve(new Response(JSON.stringify({ result: { board: { ...boardOf("acme", ["a", "b"]), projectId: "another" }, seq: 5, bootId: "another-boot" } })))
    await settle()
    assert.deepEqual([ids()?.length, handedBack, inFlight("followUp", "acme").length], [2, true, 0], path)
  }
})

test("a project named for something every object has is live once its board answers", async () => {
  const { open, consoleFeed, rpcFor } = await app()
  await open("/console")
  consoleFeed.setConsoleProjects(["constructor"])
  await settle()
  await answerBoard("constructor", ["a"], 5)
  void (rpcFor("constructor").followUp({ slug: "a" } as never) as Promise<unknown>).catch(() => {})
  await settle()
  assert.equal(inFlight("followUp", "constructor").length, 1)
})

test("a palette search asks a kept board's server for resting children only while it may lack some", async () => {
  const { go, open, consoleFeed } = await app()
  const { searchDone } = await import("../lib/doneHistory.ts")
  phone = false
  for (const path of ["/project/acme", "/console"]) {
    const show = async (move: typeof go) => {
      await move(path)
      if (path === "/console") consoleFeed.setConsoleProjects(["acme"])
      await settle()
    }
    const asks = () => {
      const before = inFlight("boardChildren", "acme").length
      searchDone("a").cancel()
      return inFlight("boardChildren", "acme").length - before
    }
    await show(open)
    await answerBoard("acme", ["a"], 9)
    assert.equal(asks(), 0, path)
    await go("/project/globex")
    await show(go)
    assert.equal(asks(), 1, `${path}: the server has not answered for it`)
    await answerMissed("acme", null)
    assert.equal(asks(), 0, path)
    serverOf("acme").say(hello("boot", 9))
    serverOf("acme").say({ t: "event", event: { type: "board-delta", bootId: "boot", seq: 10, upserts: [], removed: [], resting: { finished: ["kid"] } } })
    await go("/project/globex")
    await show(go)
    await answerMissed("acme", null)
    assert.equal(asks(), 1, `${path}: a child a delta named, which the board never had`)
  }
  phone = true
})

test("signing out forgets every board, and the page keeps no more", async () => {
  const { go, open, saved } = await app()
  await open("/project/acme")
  await answerBoard("acme", ["live"], 20)
  await elapse(3_000)
  await go("/project/globex")
  await answerBoard("globex", ["live"], 20)
  assert.ok(saved.boardInPage("acme"))
  assert.ok(await held("acme"))
  saved.forgetSavedBoards()
  await elapse(3_000)
  assert.equal(saved.boardInPage("acme"), null)
  await go("/project/acme")
  assert.equal(saved.boardInPage("globex"), null)
  await answerBoard("acme", ["live"], 21)
  await go("/project/globex")
  await elapse(0)
  assert.equal(saved.boardInPage("acme"), null)
  assert.equal(disk.size, 0)
})
