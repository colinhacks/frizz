import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { recordInboxMessage } from "./thread-inbox.ts"
import { RpcRefusal } from "@frizz/rpc/server"
import { isHumanTypedMessage, isThreadAskReminder, isWorkerOnlyWake, parseThreadMessage, threadAskReminderIds, threadAskReminderMessage, type AwaitingHint, type BoardSnapshot } from "@frizz/shared"
import type { BoardManager } from "./board.ts"
import { Bus, Emitter } from "./bus.ts"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { createRouter } from "./router.ts"
import { createScheduler } from "./scheduler.ts"
import Database from "./sqlite.ts"
import { createStorage, type SessionRow, type Storage } from "./storage.ts"
import type { SessionTelemetry, Tailer } from "./tailer.ts"
import { ASK_END_GRACE_MS, ASK_REMINDER_MAX, unansweredAtRest } from "./thread-asks.ts"

// A QUESTION ONE THREAD ASKS ANOTHER (`frizzctl ask-thread`): the thread asked may not come to rest until it
// has answered, and the thread waiting always learns how it ends. The rule spans the router that registers
// the question, the scheduler that reads the rest, and the database the two projects share, so what is pinned
// here is all of it at once: two projects on one database, each with its own real router and scheduler, wired
// the way context.ts and index.ts wire them. Only the runtimes are stubs: `sent` is what a thread was handed
// by another thread, and `woken` what Frizz itself sent it.

const APP = "5d6e7f80-1a2b-4c3d-8e9f-0a1b2c3d4e5f"
const LIB = "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e"

function row(slug: string, spawnedAt: string): SessionRow {
  return {
    slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: spawnedAt, last_read_at: null,
    unread: 0, exited: 1, archived: 0, rested_at: null, title_auto: 0, title: slug,
    state: "open", meta: null, seen_at: null, transcript_id: null, permission_mode: null,
  }
}

function harness(t: { after: (fn: () => void) => void }) {
  const home = mkdtempSync(join(tmpdir(), "frizz-thread-asks-"))
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  const db = new Database(join(home, "frizz.db"))
  // The router stamps a question with the real clock, so the test's runs ahead of it and never behind.
  let offset = 0
  const now = () => Date.now() + offset
  const spawnedAt = new Date(Date.now() - 3_600_000).toISOString()
  const tenants: Array<ReturnType<NonNullable<AppContext["activeTenants"]>>[number]> = []
  const tenant = (id: string, name: string) => {
    const dir = join(home, "code", name)
    mkdirSync(dir, { recursive: true })
    registerProject({ dir, id }, home)
    const project: Project = { dir, id, name, label: name, stateDir: dir, cwdSlug: name }
    const storage: Storage = createStorage(db, id)
    const tele = new Map<string, SessionTelemetry>()
    const tailer = {
      get: (slug: string) => tele.get(slug) ?? { turn: "idle", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false, lastUserAt: spawnedAt },
      foreignIds: () => [], subAgent: () => undefined, forget: () => {}, start: () => {}, stop: () => {}, tick: () => {},
    } as unknown as Tailer
    const snapshot = { threads: [] } as unknown as BoardSnapshot
    const board = { refresh: () => snapshot, snapshot: async () => snapshot } as unknown as BoardManager
    const sent: { slug: string; text: string }[] = []
    const woken: { slug: string; text: string }[] = []
    const fault: { deliver?: Error; slow?: Promise<void> } = {}
    const ctx = {
      project, storage, board, tailer, transcriptChange: new Emitter<string[]>(), bus: new Bus(),
      codexAppServer: {
        binding: () => ({ state: "active", currentTurnId: null }), turnLiveness: () => undefined, resumeOwnedSession: async () => {},
        followUp: async (input: { threadSlug: string; text: string }) => {
          await fault.slow
          if (fault.deliver) throw fault.deliver
          sent.push({ slug: input.threadSlug, text: input.text })
        },
      },
      activeTenants: () => tenants,
    } as unknown as AppContext
    const router = createRouter(ctx)
    const open = { project, board, storage, threadInbox: ctx.threadInbox! }
    tenants.push(open)
    const scheduler = createScheduler({
      storage, tailer, wakeQuietWindowMs: 0, now, log: () => {},
      resume: async (slug, text) => void woken.push({ slug, text }),
      fetchPr: async () => undefined, fetchGithubReview: async () => [],
      threadAskProject: (projectId) => {
        const found = tenants.find((o) => o.project.id === projectId)
        return found ? { id: projectId, slug: found.project.name, storage: found.storage as Storage, inbox: found.threadInbox! } : undefined
      },
    })
    const thread = (slug: string) => {
      storage.upsertSession(row(slug, spawnedAt))
      storage.setBackend(slug, "codex")
      storage.setCodexRuntime(slug, "app-server")
    }
    /** The thread says something and stops: one turn, opened now, ended now. */
    const rest = (slug: string, over: { hints?: AwaitingHint[]; done?: boolean; telemetry?: Partial<SessionTelemetry> } = {}) => {
      // Past the window in which a message still on its way holds every correction.
      offset += 61_000
      const at = new Date(now()).toISOString()
      tele.set(slug, {
        turn: "idle", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false,
        lastUserAt: new Date(now() - 1_000).toISOString(), lastAssistantAt: at, lastActivityAt: at,
        ...(over.hints ? { lastFence: { kind: "awaiting", body: "", hints: over.hints } } : over.done ? { lastFence: { kind: "done", body: "- Landed it", hints: [] } } : {}),
        ...over.telemetry,
      } as SessionTelemetry)
      offset += 1_000
    }
    const reminders = (slug: string) => woken.filter((w) => w.slug === slug && isThreadAskReminder(w.text))
    return { project, storage, router, scheduler, sent, woken, thread, rest, reminders, fault, tele }
  }
  const app = tenant(APP, "atlas")
  const lib = tenant(LIB, "lib")
  t.after(() => {
    void app.scheduler.stop()
    void lib.scheduler.stop()
    db.close()
    process.env.HOME = previous.HOME
    process.env.USERPROFILE = previous.USERPROFILE
    rmSync(home, { recursive: true, force: true })
  })
  const tick = async () => { await app.scheduler.tick(); await lib.scheduler.tick() }
  const ask = async (from: typeof app, asker: string, to: string, question = "Which id shape does the cache key use?", project?: string) =>
    (await from.router.askThread.handler({ input: { from: asker, to, question, ...(project ? { project } : {}) } })).id
  return { app, lib, tick, ask, close: (p: typeof app) => void tenants.splice(tenants.findIndex((o) => o.project.id === p.project.id), 1), advance: (ms: number) => { offset += ms } }
}

const park = (threads: string | undefined, status: string): AwaitingHint[] =>
  [...(threads ? [{ kind: "thread", value: threads } as AwaitingHint] : []), { kind: "status", value: status }, { kind: "for", value: "2h" }]

test("inbox marks do not answer questions, and answers, steers and corrections stay independent", async (t) => {
  const { app, lib, ask } = harness(t)
  app.thread("desk")
  app.thread("alpha")
  lib.thread("desk")
  lib.thread("beta")
  const id = await ask(app, "desk", "beta", "Sample count?")
  const question = (await lib.router.ownInbox.handler({ input: { slug: "beta" } })).items[0]
  assert.notEqual(question.id, id)
  await lib.router.ownInbox.handler({ input: { slug: "beta", id: question.id, mark: "dismissed" } })
  assert.equal(lib.storage.listOwedAsks("beta")[0].id, id)
  assert.equal(app.sent.length, 0)
  await lib.router.replyThreadAsk.handler({ input: { from: "beta", id, answer: "Seven" } })
  const inbox = (input = {}) => app.router.ownInbox.handler({ input: { slug: "desk", ...input } })
  const send = (message: string) => app.router.steerThread.handler({ input: { from: "alpha", to: "desk", message } })
  await send("Six")
  await send("Six")
  const initial = (await inbox()).items
  const [second, first, answer] = initial
  assert.deepEqual(initial.map((item) => item.sender), ["alpha", "alpha", "lib/beta"])
  assert.equal(new Set(initial.map((item) => item.id)).size, 3)
  assert.ok(answer.preview.includes(id))
  assert.equal((await inbox({ id: answer.id })).message, app.sent[0].text)
  assert.ok(app.sent[1].text.includes(`inbox="${first.id}"`))
  assert.deepEqual((await inbox()).items, initial, "opening an answer is not using it")
  const mark = { id: first.id, mark: "used" }
  const used = await inbox(mark)
  assert.deepEqual(await inbox(mark), used)
  await assert.rejects(inbox({ ...mark, mark: "dismissed" }), /already marked/i)
  await assert.rejects(lib.router.ownInbox.handler({ input: { slug: "desk", id: second.id, mark: "used" } }), /no such message/i)
  await assert.rejects(inbox({ slug: "alpha", id: second.id }), /no such message/i)
  // The same transport receipt twice cannot resurrect a mark. A new send with the same
  // words is a distinct input, as is the correction.
  const { mark: _, acceptedAt, ...receipt } = first
  assert.ok(acceptedAt)
  recordInboxMessage(app.storage, app.storage.getSession("desk")!, { ...receipt, message: app.sent[1].text })
  await send("Correction: eight")
  assert.deepEqual((await inbox()).items.slice(1), [second, answer])
  assert.deepEqual((await inbox({ all: true })).items.map((m) => m.mark), [null, null, "used", null])
  assert.equal((await inbox({ id: first.id })).message, app.sent[1].text)
  assert.equal(app.sent.length, 4)
  assert.equal(lib.sent.length, 1)
  assert.equal((await app.router.markOwnDone.handler({ input: { slug: "desk", body: "- Checked" } })).done, true)
})

test("inbox pages stay stable across concurrent deliveries and marks; failed sends and a recycled slug leak nothing", async (t) => {
  const { app } = harness(t)
  app.thread("alpha")
  app.thread("desk")
  const send = (message: string) => app.router.steerThread.handler({ input: { from: "alpha", to: "desk", message } })
  const inbox = (input = {}) => app.router.ownInbox.handler({ input: { slug: "desk", ...input } })
  app.fault.deliver = Error("Not sent")
  await assert.rejects(send("Lost"), /Not sent/)
  assert.deepEqual(await inbox(), { items: [] })
  app.fault.deliver = undefined
  await send("First")
  await Promise.all(Array.from({ length: 20 }, (_, i) => send("Sample " + i)))
  const page = await inbox()
  assert.equal(page.items.length, 20)
  assert.ok(page.next)
  await inbox({ id: page.items[0].id, mark: "dismissed" })
  await send("Last")
  const older = await inbox({ before: page.next })
  assert.deepEqual(older.items.map((m) => m.preview), ["First"])
  assert.equal(older.next, undefined)
  app.storage.forgetSession("desk")
  app.thread("desk")
  assert.deepEqual(await inbox({ all: true }), { items: [] })
})

test("a thread asked a question is sent back when it rests without answering, and its answer ends it", async (t) => {
  const h = harness(t)
  h.app.thread("asker")
  h.lib.thread("owner")
  const id = await h.ask(h.app, "asker", "owner")

  assert.match(id, /^ask_[0-9a-f]{12}$/)
  const asked = parseThreadMessage(h.lib.sent[0].text)
  assert.deepEqual(asked, { slug: "asker", title: "asker", project: "atlas", body: "Which id shape does the cache key use?", ask: { id, kind: "question" } })
  assert.equal(isHumanTypedMessage(h.lib.sent[0].text), false)

  // It rests with a full sign-off, for the human. Nothing is wrong with the fence; the answer is missing.
  h.lib.rest("owner", { hints: park(undefined, "needs_input") })
  await h.tick()
  await h.tick()
  assert.equal(h.lib.reminders("owner").length, 1, "one reminder for one rest, however many ticks read it")
  assert.ok(h.lib.reminders("owner")[0].text.includes(id))
  assert.equal(h.lib.woken.length, 1, "and nothing else about that rest: no nudge, no park correction beside it")

  const reply = await h.lib.router.replyThreadAsk.handler({ input: { from: "owner", id, answer: "The normalized one." } })
  assert.deepEqual(reply, { id, outcome: "answered", slug: "asker", title: "asker", project: "atlas", stillOwed: [] })
  assert.deepEqual(parseThreadMessage(h.app.sent[0].text), { slug: "owner", title: "owner", project: "lib", body: "The normalized one.", ask: { id, kind: "answer" } })
  assert.match(h.app.sent[0].text, /> Which id shape does the cache key use\?/, "the asker is told again what it asked")

  h.lib.rest("owner", { done: true })
  await h.tick()
  assert.equal(h.lib.reminders("owner").length, 1, "answered: it may rest")
  await assert.rejects(Promise.resolve(h.lib.router.replyThreadAsk.handler({ input: { from: "owner", id, answer: "Again." } })), (err: unknown) => err instanceof RpcRefusal && /already answered/.test(err.message))
  assert.equal(h.app.sent.length, 1)
})

test("whatever a rest is on, its own running work included, it owes the answer; a rest from before the question does not", async (t) => {
  const h = harness(t)
  for (const slug of ["asker", "runs", "watches", "failed"]) h.app.thread(slug)
  const before = new Date(Date.now() - 5_000).toISOString()
  h.app.rest("runs", { done: true, telemetry: { lastUserAt: new Date(Date.now() - 60_000).toISOString(), lastAssistantAt: before } })
  for (const slug of ["runs", "watches", "failed"]) await h.ask(h.app, "asker", slug)
  h.advance(120_000)
  await h.tick()
  assert.equal(h.app.reminders("runs").length, 0, "that rest came before the question, whose own message opens the next turn")

  h.app.rest("runs", { hints: park(undefined, "working") })
  h.app.rest("watches", { hints: park(undefined, "watching") })
  h.app.rest("failed", { telemetry: { apiFault: { message: "overloaded" } as never } })
  await h.tick()
  assert.equal(h.app.reminders("runs").length, 1)
  assert.equal(h.app.reminders("watches").length, 1)
  assert.equal(h.app.reminders("failed").length, 0, "a failed turn is not a rest")
})

test("`--later` lets the thread rest but not sign off done, and the answer is still owed", async (t) => {
  const h = harness(t)
  h.app.thread("asker")
  h.app.thread("owner")
  const id = await h.ask(h.app, "asker", "owner")
  const later = await h.app.router.replyThreadAsk.handler({ input: { from: "owner", id, answer: "Waiting on the build.", later: true } })
  assert.equal(later.outcome, "deferred")
  assert.deepEqual(parseThreadMessage(h.app.sent.at(-1)!.text)?.ask, { id, kind: "later" })

  h.app.rest("owner", { hints: park(undefined, "watching") })
  await h.tick()
  assert.equal(h.app.reminders("owner").length, 0)

  const done = await h.app.router.markOwnDone.handler({ input: { slug: "owner", body: "- Landed it" } })
  assert.equal(done.done, false)
  assert.deepEqual(done.blockingAsks?.map((a) => [a.id, a.from.slug, a.deferred]), [[id, "asker", true]])
  h.app.rest("owner", { done: true })
  await h.tick()
  assert.equal(h.app.reminders("owner").length, 1, "a ```done fence cannot be refused, so it is sent back")

  await h.app.router.replyThreadAsk.handler({ input: { from: "owner", id, answer: "Normalized." } })
  assert.equal((await h.app.router.markOwnDone.handler({ input: { slug: "owner", body: "- Landed it" } })).done, true)
})

test("a thread that never answers is asked a few times, and then the asker is told", async (t) => {
  const h = harness(t)
  h.app.thread("asker")
  h.lib.thread("owner")
  const id = await h.ask(h.app, "asker", "owner")
  for (let i = 1; i <= ASK_REMINDER_MAX; i++) {
    h.lib.rest("owner", { hints: park(undefined, "needs_input") })
    await h.tick()
    assert.equal(h.lib.reminders("owner").length, i)
    assert.equal(h.app.sent.length, 0)
  }
  h.lib.rest("owner", { hints: park(undefined, "needs_input") })
  await h.tick()
  assert.equal(h.lib.reminders("owner").length, ASK_REMINDER_MAX)
  assert.equal(h.app.sent.length, 1)
  assert.deepEqual(parseThreadMessage(h.app.sent[0].text)?.ask, { id, kind: "unanswered" })
  assert.equal(h.app.storage.getThreadAsk(id)?.state, "unanswered")
  await h.tick()
  assert.equal(h.app.sent.length, 1, "told once")
})

test("a question ends with either thread: the asker is told when the other is done or deleted, and nobody is told when the asker is", async (t) => {
  const h = harness(t)
  for (const slug of ["asker", "finished-asker"]) h.app.thread(slug)
  for (const slug of ["archived", "deleted", "reused", "still-here"]) h.lib.thread(slug)
  const toArchived = await h.ask(h.app, "asker", "archived")
  const toDeleted = await h.ask(h.app, "asker", "deleted")
  const toReused = await h.ask(h.app, "asker", "reused")
  const lapsing = await h.ask(h.app, "finished-asker", "still-here")
  h.lib.storage.setState("archived", "archived")
  h.lib.storage.forgetSession("deleted")
  h.lib.storage.forgetSession("reused")
  h.lib.storage.upsertSession(row("reused", new Date(Date.now() + 5_000).toISOString()))
  h.app.storage.setState("finished-asker", "archived")

  await h.tick()
  const told = () => h.app.sent.map((s) => parseThreadMessage(s.text)?.ask)
  assert.deepEqual(told(), [{ id: toDeleted, kind: "unanswered" }, { id: toReused, kind: "unanswered" }], "a done thread gets a moment: a takeover or a message may still bring it back")
  h.advance(ASK_END_GRACE_MS + 60_000)
  await h.tick()
  assert.deepEqual(told().at(-1), { id: toArchived, kind: "unanswered" })
  assert.equal(h.app.sent.length, 3)
  assert.equal(h.app.storage.getThreadAsk(lapsing)?.state, "lapsed")
  h.lib.rest("still-here", { done: true })
  await h.tick()
  assert.equal(h.lib.reminders("still-here").length, 0)
})

test("two threads that ask each other cannot both park on it: the one asked last answers first", async (t) => {
  const h = harness(t)
  h.app.thread("a")
  h.app.thread("b")
  const first = await h.ask(h.app, "a", "b", "Which design are you building?")
  await new Promise((r) => setTimeout(r, 5))
  const clarify = await h.ask(h.app, "b", "a", "Which of the two pages do you mean?")
  // B rests on its own clarifying question, asked after the one it owes; A is parked on the one it asked first.
  h.app.rest("b", { hints: park(clarify, "watching") })
  h.app.rest("a", { hints: park(first, "watching") })
  await h.tick()
  assert.equal(h.app.reminders("b").length, 0)
  assert.equal(h.app.reminders("a").length, 1)
  assert.ok(h.app.reminders("a")[0].text.includes(clarify))
})

test("a steer back settles nothing, and its receipt names what is still owed", async (t) => {
  const h = harness(t)
  h.app.thread("asker")
  h.lib.thread("owner")
  const id = await h.ask(h.app, "asker", "owner")
  const receipt = await h.lib.router.steerThread.handler({ input: { from: "owner", to: "asker", project: "atlas", message: "Looking now." } })
  assert.deepEqual(receipt.owes, [id])
  assert.equal(h.lib.storage.listOwedAsks("owner").length, 1)
  h.lib.rest("owner", { hints: park(undefined, "watching") })
  await h.tick()
  assert.equal(h.lib.reminders("owner").length, 1)
})

test("the asker parks on the question by its id or its thread, and an answer on its way is not corrected", async (t) => {
  const h = harness(t)
  h.app.thread("asker")
  h.lib.thread("owner")
  const id = await h.ask(h.app, "asker", "owner")
  for (const named of [id, "owner", "/project/lib/thread/owner"]) {
    h.app.rest("asker", { hints: park(named, "watching") })
    await h.tick()
  }
  assert.equal(h.app.woken.length, 0, "each is a live wait")
  await h.lib.router.replyThreadAsk.handler({ input: { from: "owner", id, answer: "Normalized." } })
  // The answer is settled on the real clock; move its settlement under the rest the test's clock is at.
  h.app.storage.db.prepare("UPDATE thread_ask SET settled_at = ? WHERE id = ?").run(Date.parse(h.app.tele.get("asker")!.lastAssistantAt!) + 500, id)
  await h.tick()
  assert.equal(h.app.woken.length, 0, "its message is the wake, and it is on its way")
  h.app.rest("asker", { hints: park(id, "watching") })
  await h.tick()
  assert.deepEqual(h.app.woken.map((w) => w.slug), ["asker"])
  assert.match(h.app.woken.map((w) => w.text).join(), /ALREADY ANSWERED/)
})

test("asking again what is still open sends nothing, and a question that never arrived is owed by nobody", async (t) => {
  const h = harness(t)
  h.app.thread("asker")
  h.lib.thread("owner")
  const id = await h.ask(h.app, "asker", "owner")
  const again = await h.app.router.askThread.handler({ input: { from: "asker", to: "owner", question: "Which id shape does the cache key use?" } })
  assert.deepEqual(again, { id, slug: "owner", title: "owner", project: "lib", alreadyOpen: true })
  assert.equal(h.lib.sent.length, 1)

  h.lib.fault.deliver = new Error("the runtime is gone")
  await assert.rejects(h.ask(h.app, "asker", "owner", "And the second one?"), /the runtime is gone/)
  assert.deepEqual(h.lib.storage.listOwedAsks("owner").map((a) => a.id), [id])
})

test("a question whose server stopped before handing it over is asked again, or dropped, never waited on", async (t) => {
  const h = harness(t)
  h.app.thread("asker")
  h.lib.thread("owner")
  const stranded = (id: string, question: string) =>
    h.lib.storage.openThreadAsk({ id, slug: "owner", fromProject: APP, fromSlug: "asker", fromTitle: "asker", toTitle: "owner", question, askedAtMs: Date.now() })
  stranded("ask_00000000000a", "Which one?")
  stranded("ask_00000000000b", "And that one?")
  const id = await h.ask(h.app, "asker", "owner", "Which one?")
  assert.notEqual(id, "ask_00000000000a")
  assert.equal(h.lib.sent.length, 1, "the same question again is delivered this time")
  h.advance(ASK_END_GRACE_MS + 1_000)
  h.lib.rest("owner", { done: true })
  await h.tick()
  assert.deepEqual(h.lib.storage.listOwedAsks("owner").map((a) => a.id), [id])
  assert.equal(h.app.sent.length, 0, "its own command told the asker it failed")
  const reminder = h.lib.reminders("owner")[0].text
  assert.ok(reminder.includes(id) && !reminder.includes("ask_00000000000b"), "nobody is asked for an answer to a question it never saw")
})

test("one answer reaches the asker once, however slowly it is delivered", async (t) => {
  const h = harness(t)
  h.app.thread("asker")
  h.lib.thread("owner")
  const id = await h.ask(h.app, "asker", "owner")
  for (let i = 0; i < ASK_REMINDER_MAX; i++) { h.lib.rest("owner", { done: true }); await h.tick() }
  let arrive = () => {}
  h.app.fault.slow = new Promise((r) => { arrive = r })
  const reply = () => Promise.resolve(h.lib.router.replyThreadAsk.handler({ input: { from: "owner", id, answer: "Normalized." } }))
  const first = reply()
  await assert.rejects(reply(), (err) => err instanceof RpcRefusal && /on its way/.test(err.message), "a retry of a command that timed out")
  h.lib.rest("owner", { done: true })
  await h.tick()
  const history = () => h.app.router.ownInbox.handler({ input: { slug: "asker", all: true } })
  const [arriving] = (await history()).items
  assert.equal(arriving.acceptedAt, null, "the inbox is durable before the bridge returns")
  await h.app.router.ownInbox.handler({ input: { slug: "asker", id: arriving.id, mark: "used" } })
  arrive()
  assert.equal((await first).outcome, "answered")
  const received = (await history()).items
  assert.equal(received.length, 1)
  assert.ok(received[0].acceptedAt)
  assert.equal(received[0].mark, "used", "a transport receipt cannot undo the recipient's mark")
  await h.tick()
  assert.deepEqual(h.app.sent.map((s) => parseThreadMessage(s.text)?.ask?.kind), ["answer"], "and Frizz does not give up on it meanwhile")
  await assert.rejects(reply(), /already answered/)
})

test("an answer does not reopen a thread the human just marked done", async (t) => {
  const h = harness(t)
  h.app.thread("asker")
  h.lib.thread("owner")
  const id = await h.ask(h.app, "asker", "owner")
  h.app.storage.setState("asker", "archived")
  const result = await h.lib.router.replyThreadAsk.handler({ input: { from: "owner", id, answer: "Normalized." } })
  assert.deepEqual([result.outcome, result.stillOwed, h.app.sent.length], ["lapsed", [], 0])
  assert.equal(h.lib.storage.getThreadAsk(id)?.state, "open", "a takeover may be what closed it, and moves the question")
})

test("only the two threads of a question can touch it, and withdrawing it frees the other", async (t) => {
  const h = harness(t)
  for (const slug of ["asker", "bystander"]) h.app.thread(slug)
  h.lib.thread("owner")
  const id = await h.ask(h.app, "asker", "owner")
  const refused = (pattern: RegExp) => (err: unknown) => err instanceof RpcRefusal && pattern.test(err.message)
  await assert.rejects(Promise.resolve(h.app.router.replyThreadAsk.handler({ input: { from: "bystander", id, answer: "x" } })), refused(/no thread asked you/))
  await assert.rejects(Promise.resolve(h.app.router.replyThreadAsk.handler({ input: { from: "asker", id, answer: "x" } })), refused(/YOU asked/))
  await assert.rejects(Promise.resolve(h.lib.router.unask.handler({ input: { slug: "owner", id } })), refused(/asked YOU/))
  assert.equal((await h.app.router.unask.handler({ input: { slug: "bystander", id } })).withdrawn, false)
  await assert.rejects(Promise.resolve(h.app.router.askThread.handler({ input: { from: "asker", to: "asker", question: "x" } })), refused(/your own thread/))
  assert.equal((await h.app.router.markOwnDone.handler({ input: { slug: "asker", body: "- x" } })).blockingWatches[0]?.id, id, "an open question holds the asker's done")

  const withdrawn = await h.app.router.unask.handler({ input: { slug: "asker", id } })
  assert.equal(withdrawn.withdrawn, true)
  assert.deepEqual(withdrawn.thread, { slug: "owner", title: "owner" })
  h.lib.rest("owner", { done: true })
  await h.tick()
  assert.equal(h.lib.reminders("owner").length, 0)
  await assert.rejects(Promise.resolve(h.lib.router.replyThreadAsk.handler({ input: { from: "owner", id, answer: "x" } })), refused(/withdrew it/))
})

test("while the asker's project is closed its question neither holds the thread asked nor ends", async (t) => {
  const h = harness(t)
  h.app.thread("asker")
  h.lib.thread("owner")
  const id = await h.ask(h.app, "asker", "owner")
  h.close(h.app)
  h.lib.rest("owner", { done: true })
  await h.lib.scheduler.tick()
  assert.equal(h.lib.reminders("owner").length, 0)
  assert.equal(h.lib.storage.getThreadAsk(id)?.state, "open")
  assert.equal((await h.lib.router.markOwnDone.handler({ input: { slug: "owner", body: "- x" } })).done, true)
})

test("a takeover moves what the old thread owed and asked, and drops what stood between the two", (t) => {
  const h = harness(t)
  for (const slug of ["old", "new", "other"]) h.app.thread(slug)
  h.lib.thread("owner")
  const open = (storage: Storage, id: string, slug: string, fromProject: string, fromSlug: string) =>
    storage.openThreadAsk({ id, slug, fromProject, fromSlug, fromTitle: fromSlug, toTitle: slug, question: "?", askedAtMs: 1 })
  open(h.app.storage, "ask_owed", "old", LIB, "owner")
  open(h.lib.storage, "ask_out", "owner", APP, "old")
  open(h.app.storage, "ask_between", "old", APP, "new")
  h.app.storage.setState("old", "archived")
  const moves = h.app.storage.takeOverThread({ from: "old", to: "new", atMs: 50 })
  assert.deepEqual([moves.asksOwed, moves.asksOut], [["ask_owed"], ["ask_out"]])
  assert.deepEqual(h.app.storage.listOwedAsks("new").map((a) => [a.id, a.asked_at, a.held_since]), [["ask_owed", 1, 50]], "the order they were asked in survives")
  assert.deepEqual(h.app.storage.listAsksOut("new").map((a) => a.id), ["ask_out"])
  assert.equal(h.app.storage.getThreadAsk("ask_between")?.state, "withdrawn")
})

test("the reminder is the worker's alone, and unlike a fence correction it refuses nothing", () => {
  const ids = ["ask_00000000000a", "ask_00000000000b"]
  const reminder = threadAskReminderMessage(ids.map((id) => ({ id, from: { slug: "asker", title: "Asker" }, question: "See `ask_00000000000c`?" })))
  assert.equal(isWorkerOnlyWake(reminder), true)
  assert.deepEqual(threadAskReminderIds(`${reminder}\n\nYou last spoke 3m ago.`), ids)
  assert.equal(isThreadAskReminder("The build came to rest owing nothing."), false)
})

test("the rest rule reads a park by the question or the thread it names, and ties go to answering", () => {
  const ask = (over: Partial<Parameters<typeof unansweredAtRest>[0][number]>) => ({
    id: "ask_1", project_id: APP, thread_slug: "me", from_project: LIB, from_slug: "them", from_title: "", to_title: "", question: "?",
    state: "open" as const, reminders: 0, reminded_rest: null, deferred_at: null, asked_at: 10, delivered_at: 10, held_since: 10, settled_at: null, ...over,
  })
  const owed = [ask({})]
  const out = (asked_at: number) => [ask({ id: "ask_2", thread_slug: "them", from_slug: "me", asked_at })]
  const on = (threads: string[]) => ({ kind: "awaiting", threads })
  assert.equal(unansweredAtRest(owed, out(11), on(["them"]), 20).length, 0)
  assert.equal(unansweredAtRest(owed, out(11), on(["ask_2"]), 20).length, 0)
  assert.equal(unansweredAtRest(owed, out(10), on(["ask_2"]), 20).length, 1)
  assert.equal(unansweredAtRest(owed, out(11), on(["someone-else"]), 20).length, 1)
  assert.equal(unansweredAtRest(owed, out(11), { kind: "done", threads: ["ask_2"] }, 20).length, 1)
})
