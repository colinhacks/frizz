import assert from "node:assert/strict"
import { test } from "node:test"
import type { BoardDelta, BoardDonePage, BoardSnapshot, BoardState, ThreadView } from "@frizz/shared"
import { BoardDiffer, catchUpDeltas, compareDone, doneBandThread, doneCursorOf, isChildThread, listedChildThread, windowableDone } from "@frizz/shared"
import { countOpenChildren, doneAfter, doneMatching, leftOutChild, pageDelta, patchedBoardDelta, restingChildrenNamed, restingChildrenOf, threadsBySlug, windowBoard } from "../../../server/src/board-window.ts"
import { BoardStream } from "../api/board-stream.ts"
import { orderDone } from "../groups.ts"
import { holdThreads, putThreads, resetProjectState, store } from "../store.ts"
import { childThreadsOf, missingChildThreads } from "./childThreads.ts"
import { doneHistory, doneRowsShown, loadMoreDone, requestRestingChildren, requestThread, searchDone, setDoneSource, type DoneSearch } from "./doneHistory.ts"

// WHAT THE PAGE HOLDS AGAINST WHAT THE SERVER HAS, over every path the board reaches a page by.
//
// A page's board is assembled from five sources that were each written to be right on its own: the board
// read (`boardState`, which holds only the newest Done threads: server board-window.ts), the live deltas
// (patched against the view the socket last sent: `patchedBoardDelta`), a resume's one squashed catch-up
// (shared delta.ts `catchUpDeltas`, the same one the Console's `boardDeltas` poll answers with), a resync
// that reads the board again, and the Done pages, lookups by slug and searches lib/doneHistory.ts reads
// as they are needed, whose answers can land after deltas the server published since. Each was tested
// alone; the bugs live where they meet (a catch-up naming a Done thread the window left out, a thread
// reopened while the page was away, a page read that lands after the thread it carries was deleted).
//
// So this drives the REAL halves of each (the server's differ, window and patch rule; the page's
// BoardStream, store and doneHistory) through seeded random runs of archive, reopen, edit, delete, pin,
// dispatch, disconnect, resume, server restart, paging, lookup and search, with RPC answers that land
// late and out of order, and after every settle compares the page with a fresh read field for field.

const WINDOW = 6 // the server's DONE_WINDOW, small so every path pages
const PAGE = 4 // a boardDone page, small for the same reason

function thread(id: string, over: Partial<ThreadView> = {}): ThreadView {
  return {
    id, title: id, status: "active", mechanism: null, humanBlocked: false, ready: false, dependsOn: [], externalDeps: [],
    agents: [], errors: [], warnings: [], runtime: "exited", unread: false, archived: false, hasPlan: false,
    subAgents: [], bgShells: [], watches: [], questions: [], pendingQuestion: false, kind: "session", state: "open", ...over,
  } as ThreadView
}

function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve))
}

/** The server's side: its whole board, the differ, and the view each thread's newest delta carried. */
class Server {
  threads = new Map<string, ThreadView>()
  clock = Date.UTC(2026, 11, 1)
  boot = 0
  bootId = "boot-0"
  differ = new BoardDiffer(() => this.clock, 24 * 60 * 60_000, 8)
  views = new Map<string, ThreadView>()

  snapshot(): BoardSnapshot {
    // A child names its parent only while that thread exists (ThreadView.parentSlug).
    const threads = [...this.threads.values()].map(({ parentSlug, ...t }): ThreadView => (parentSlug && this.threads.has(parentSlug) ? { ...t, parentSlug } : t))
    countOpenChildren(threads, (t) => t)
    return { projectDir: "/p", projectName: "p", projectLabel: "p", threads, errors: [], warnings: [], errorItems: [], doneCount: threads.filter(doneBandThread).length }
  }
  /** Commit the board, as board.ts publishes: the delta, as a patching socket would send it. */
  commit(): BoardDelta | null {
    const d = this.differ.diff(this.snapshot())
    if (!d) return null
    const event = pageDelta({ type: "board-delta", seq: d.seq, bootId: this.bootId, upserts: d.upserts, removed: d.removed, ...(d.meta ? { meta: d.meta } : {}) }, this.snapshot().threads)
    const sent = patchedBoardDelta(event, (id) => this.views.get(id)) ?? event
    for (const t of event.upserts) this.views.set(t.id, t)
    for (const id of event.removed) this.views.delete(id)
    for (const ids of Object.values(event.resting ?? {})) for (const id of ids) this.views.delete(id)
    return sent
  }
  catchUp(from: number): BoardDelta[] | null {
    return catchUpDeltas(this.differ, from, this.bootId)?.map((event) => pageDelta(event, this.snapshot().threads)) ?? null
  }
  state(): BoardState {
    return { board: windowBoard(this.snapshot(), WINDOW), seq: this.differ.currentSeq(), bootId: this.bootId }
  }
  restart(): void {
    this.boot++
    this.bootId = `boot-${this.boot}`
    this.differ = new BoardDiffer(() => this.clock, 24 * 60 * 60_000, 8)
    this.views = new Map()
    this.commit()
  }
}

async function run(seed: number, steps: number): Promise<void> {
  const random = rng(seed)
  const pick = <T>(items: readonly T[]): T | undefined => (items.length ? items[Math.floor(random() * items.length)] : undefined)
  const server = new Server()
  let n = 0
  const minute = () => (server.clock += 60_000)
  const iso = () => new Date(minute()).toISOString()
  for (let i = 0; i < 8; i++) server.threads.set(`open-${n}`, thread(`open-${n++}`, { lastAssistantAt: iso() }))
  for (let i = 0; i < 30; i++) server.threads.set(`done-${n}`, thread(`done-${n++}`, { state: "archived", archived: true, archivedAt: iso(), title: i % 3 ? "Fix the cache" : "Deploy" }))
  // A finished child under an old Done parent: both left out by the window, and the child may be reopened.
  server.threads.set("old-parent", thread("old-parent", { state: "archived", archived: true, archivedAt: new Date(server.clock - 86_400_000).toISOString() }))
  server.threads.set("old-child", thread("old-child", { parentSlug: "old-parent", state: "archived", archived: true, archivedAt: new Date(server.clock - 86_000_000).toISOString() }))
  // Helpers at rest under finished threads, which a board leaves out until the parent is shown, and one of theirs.
  server.threads.set("constructor", thread("constructor", { state: "archived", archived: true, archivedAt: iso() }))
  for (const parent of ["done-8", "done-9", "done-37", "constructor"]) for (let i = 0; i < 3; i++) server.threads.set(`helper-${n}`, thread(`helper-${n++}`, { parentSlug: parent, lastAssistantAt: iso() }))
  server.threads.set("nested", thread("nested", { parentSlug: `helper-${n - 1}`, lastAssistantAt: iso() }))
  server.commit()
  /** The threads a surface has shown since the page's last board read: each asks for its children. */
  let surfaces = new Set<string>()

  // Answers the page asked for and has not been given yet, each computed when it was asked (a read
  // reflects the server at the moment it ran), handed back when the run says.
  const pending: (() => void)[] = []
  const deferred = <T>(answer: T): Promise<T> => new Promise((resolve) => pending.push(() => resolve(answer)))
  setDoneSource("", {
    boardDone: ({ before, query }) => {
      const board = server.snapshot()
      const answer: BoardDonePage = query !== undefined ? doneMatching(board, query, PAGE, before) : doneAfter(board, before, PAGE)
      return deferred(plain(answer))
    },
    boardThreads: ({ slugs }) => deferred(plain({ threads: threadsBySlug(server.snapshot(), slugs) })),
    boardChildren: (input) => {
      const board = server.snapshot()
      return deferred(plain("query" in input ? restingChildrenNamed(board, input.query, 2, input.before) : { threads: restingChildrenOf(board, input.parents) }))
    },
    hold: (threads) => void holdThreads(threads),
    put: putThreads,
    threads: () => store.board?.threads ?? [],
    key: (slug) => slug,
  })

  resetProjectState()
  let resyncAsked = false
  const stream = new BoardStream(() => (resyncAsked = true))
  const read = () => {
    resyncAsked = false
    surfaces = new Set()
    assert.ok(stream.adopt(plain(server.state())))
  }
  read()
  let connected = true
  let search: DoneSearch | null = null
  let unexpectedResyncs = 0

  const deliver = (event: BoardDelta | null) => {
    if (!event || !connected) return
    const before = new Set((store.board?.threads ?? []).map((t) => t.id))
    stream.handle(plain(event))
    // A live delta in order always applies: a resync here is a patch the page could not expand.
    if (resyncAsked) {
      if (process.env.WIRE_DEBUG) console.log("UNEXPANDABLE", JSON.stringify({ patches: event.patches?.map((p) => ({ id: p.id, held: before.has(p.id), view: server.views.get(p.id) ? { state: server.views.get(p.id)!.state, pinned: server.views.get(p.id)!.pinnedAt, parent: server.views.get(p.id)!.parentSlug } : null })), seq: event.seq, held: stream.held() }))
      unexpectedResyncs++
      read()
    }
  }
  const resume = () => {
    connected = true
    const held = stream.held()
    const catchUp = held && held.bootId === server.bootId ? server.catchUp(held.seq) : null
    if (!catchUp) return read()
    for (const event of catchUp) stream.handle(plain(event))
    if (resyncAsked) read()
  }

  const mutate = (): void => {
    const ids = [...server.threads.keys()]
    const open = ids.filter((id) => server.threads.get(id)!.state !== "archived")
    const done = ids.filter((id) => server.threads.get(id)!.state === "archived")
    const change = (id: string | undefined, over: Partial<ThreadView>) => id && server.threads.has(id) && server.threads.set(id, { ...server.threads.get(id)!, ...over })
    const r = random()
    if (r < 0.18) change(pick(open), { state: "archived", archived: true, archivedAt: iso() })
    else if (r < 0.34) change(pick(done), { state: "open", archived: false, archivedAt: undefined, lastAssistantAt: iso() })
    else if (r < 0.5) change(pick(ids), { title: `${server.threads.get(pick(ids)!)?.title ?? "t"}'` })
    else if (r < 0.58) change(pick(ids), { pinnedAt: random() < 0.5 ? iso() : undefined })
    else if (r < 0.64) change(pick(open), { runtime: random() < 0.5 ? "running" : "exited", lastAssistantAt: iso() })
    else if (r < 0.74) {
      const id = pick(ids)
      if (id) server.threads.delete(id)
    } else if (r < 0.86) server.threads.set(`open-${n}`, thread(`open-${n++}`, { lastAssistantAt: iso() }))
    else if (r < 0.93) {
      // A helper's own changes: new words at rest, a turn, a crash, the human needed.
      const helper = pick(ids.filter((id) => id.startsWith("helper-") || id === "nested"))
      const over = pick<Partial<ThreadView>>([{ lastAssistant: `said ${n++}` }, { runtime: "running" }, { runtime: "exited", crashed: undefined, needsYou: undefined }, { crashed: true, runtime: "exited" }, { needsYou: true, runtime: "exited" }])!
      change(helper, { ...over, lastAssistantAt: iso() })
      // Given to another parent, or to none.
      if (helper && random() < 0.2) change(helper, { parentSlug: pick([undefined, "constructor", "open-0", ...done].filter((id) => !id || server.threads.has(id))) })
    } else change("old-child", { state: "open", archived: false, archivedAt: undefined, lastAssistantAt: iso() })
    deliver(server.commit())
  }

  const check = (when: string) => {
    const now = new Map(server.snapshot().threads.map((t) => [t.id, t]))
    const held = new Map((store.board?.threads ?? []).map((t) => [t.id, plain(t)]))
    for (const [id, t] of held) {
      assert.ok(now.has(id), `${when}: the page holds ${id}, which the server no longer has`)
      assert.deepEqual(t, plain(now.get(id)), `${when}: the page's ${id} differs from the server's`)
    }
    // Every thread that can move is held, and every Done one down to the page's edge. (A fresh read's window
    // can reach past that edge, once threads above it were reopened or deleted: those rows wait for the pages.)
    const scopeNow = doneHistory.scopes[""]!
    for (const t of now.values()) {
      // A child resting under a finished thread is on no list, so the page may lack it until that thread is shown
      // (below), or reopened. Any other child it holds.
      if (!held.has(t.id) && leftOutChild(t, [...now.values()])) continue
      const above = !windowableDone(t) || !scopeNow.before || compareDone(doneCursorOf(t), scopeNow.before) <= 0
      if (above) assert.ok(held.has(t.id), `${when}: the server has ${t.id} above the page's edge, which the page lacks`)
    }
    for (const t of held.values()) {
      // An open child is drawn under its parent (a finished one is drawn nowhere), so that parent is held.
      if (isChildThread(t) && listedChildThread(t) && t.parentSlug && now.has(t.parentSlug)) assert.ok(held.has(t.parentSlug), `${when}: ${t.id} is drawn under ${t.parentSlug}, which the page lacks`)
    }
    for (const parent of surfaces) {
      const ids = (threads: readonly ThreadView[]) => childThreadsOf(threads, parent).map((t) => t.id)
      assert.deepEqual(ids([...held.values()]), ids([...now.values()]), `${when}: the children of ${parent}, which a surface shows`)
    }
    const scope = doneHistory.scopes[""]!
    assert.equal(scope.doneCount, [...now.values()].filter(doneBandThread).length, `${when}: the Done count`)
    const truth = orderDone([...now.values()].filter(doneBandThread)).map((t) => t.id)
    const shown = doneRowsShown(orderDone([...held.values()].filter(doneBandThread)), scope.boundary).map((t) => t.id)
    const upTo = scope.boundary ? orderDone([...now.values()].filter(doneBandThread)).filter((t) => compareDone(doneCursorOf(t), scope.boundary!) <= 0).map((t) => t.id) : truth
    assert.deepEqual(shown, upTo, `${when}: the Done list as drawn is the server's Done band down to the page's edge`)
  }

  // A settled page: the socket back, and every answer it asked for in, including the ones a catch-up asks.
  const quiesce = async () => {
    if (!connected) resume()
    for (let guard = 0; guard < 20; guard++) {
      await settle()
      // What a surface asks for each time it draws: its thread, then the children its board lacks.
      for (const id of surfaces) {
        const threads = store.board?.threads ?? []
        const shown = threads.find((t) => t.id === id)
        if (!shown) void requestThread(id)
        else if (missingChildThreads(threads, shown)) requestRestingChildren(id)
      }
      await settle()
      if (!pending.length) return
      while (pending.length) pending.shift()!()
    }
  }

  for (let step = 0; step < steps; step++) {
    const r = random()
    if (r < 0.45) mutate()
    else if (r < 0.52) connected = false
    else if (r < 0.6) resume()
    else if (r < 0.68) loadMoreDone()
    else if (r < 0.73) {
      const id = pick([...server.threads.keys()].filter((id) => !store.board?.threads.some((t) => t.id === id)))
      if (id) requestThread(id)
    } else if (r < 0.75) {
      // A surface shows a thread, and asks for the children the board may lack, as useRestingChildren does.
      const id = pick([...server.threads.values()].flatMap((t) => (t.parentSlug ? [t.parentSlug] : [])))
      if (id) surfaces.add(id)
    } else if (r < 0.79) {
      // The palette holds one search at a time: a new query stops the last, and its list nearing the end
      // reads the next page of matches.
      if (search && random() < 0.5) search.more()
      else {
        search?.cancel()
        search = searchDone(pick(["cache", "deploy", "done-1"])!)
      }
    }
    else if (r < 0.9 && pending.length) {
      pending.splice(Math.floor(random() * pending.length), 1)[0]!()
      await settle()
    } else if (r < 0.93) {
      // A restart drops every socket; the page's resume then names a boot the server never had.
      server.restart()
      connected = false
    } else if (r < 0.96) read()
    // A settled page: every answer in, the socket back.
    if (step % 10 === 9) {
      await quiesce()
      check(`seed ${seed}, step ${step}`)
    }
  }
  await quiesce()
  // Scrolled to the end, the Done list is the server's whole Done band, in order, each once.
  for (let guard = 0; doneHistory.scopes[""]!.before && guard < 100; guard++) {
    loadMoreDone()
    await quiesce()
  }
  check(`seed ${seed}, the end`)
  assert.equal(doneHistory.scopes[""]!.before, null, `seed ${seed}: paging reached the end`)
  assert.equal(unexpectedResyncs, 0, `seed ${seed}: a live delta in order always applied (no patch the page could not expand)`)
  search?.cancel()
}

test("the page's board, rebuilt from every path, is always what a fresh read says", async () => {
  for (let seed = 1; seed <= 60; seed++) await run(seed, 200)
})
