// WHAT ENDS "UNTIL ACTIVITY" (thread-snooze.ts, 2026-12-23), read off a real storage, tailer and board over
// real transcripts: the human parked the thread knowing what it held, so only something NEWER that needs them
// brings it back, and a wake that asks nothing of them leaves it where it was. Each case is one thread: what
// it held when it was snoozed, and what happened since.
import { test } from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { formatThreadMessage, isSnoozed, wakeDeliveryToken, type InteractionRequest, type ThreadView } from "@frizz/shared"
import { createBoard, type BoardManager } from "./board.ts"
import { Bus } from "./bus.ts"
import { humanStepId } from "./human-todos.ts"
import type { Project } from "./project.ts"
import { createStorage, type Storage } from "./storage.ts"
import { createTailer, type Tailer } from "./tailer.ts"

const T0 = Date.now() - 60 * 60_000
const at = (second: number) => new Date(T0 + second * 1000).toISOString()
const user = (second: number, content: string) => JSON.stringify({ type: "user", timestamp: at(second), message: { role: "user", content } })
const wake = (second: number, text = "acme/app#12 has a new comment.") => user(second, `${text}\n\n${wakeDeliveryToken(`w${second}`)}`)
const peer = (second: number) => user(second, `${formatThreadMessage({ slug: "author", title: "Author" }, "Is the cache change in yet?")}\n${wakeDeliveryToken(`p${second}`)}`)
const reply = (second: number, text: string) => JSON.stringify({ type: "assistant", timestamp: at(second), message: { stop_reason: "end_turn", content: [{ type: "text", text }] } })
const working = (second: number) => JSON.stringify({ type: "assistant", timestamp: at(second), message: { stop_reason: "tool_use", content: [{ type: "tool_use", name: "Bash", id: `tool-${second}`, input: { command: "ls" } }] } })
const limitHit = (second: number) => JSON.stringify({ type: "assistant", isApiErrorMessage: true, error: "rate_limit", apiErrorStatus: 429, timestamp: at(second), message: { model: "<synthetic>", content: [{ type: "text", text: "You've hit your session limit" }] } })

const REPORT = "The cache is keyed by id now."
const DONE = "Landed.\n\n```done\n- Fixed the cache key.\n```"
const STEPS = "Over to you.\n\n```awaiting\nsteps:\n  - Approve the sign-in\n---\nThe publish follows.\n```"
const QUIET = "```awaiting\nprs: [acme/app#12]\nstatus: watching\nfor: 7d\n```"
const NEEDS = "```awaiting\nstatus: needs_input\ntitle: Three audits ready\n---\nThey can be read now.\n```"
const BARE = "```awaiting\nstatus: needs_input\n```"

/** The instant every thread below is snoozed at, in seconds. */
const SNOOZED = 20
const QUESTION = JSON.stringify({ question: "Ship it?", kind: "question", options: [{ label: "Yes" }, { label: "No" }] })
const approval = (slug: string): InteractionRequest => ({
  protocolVersion: 1,
  contentFormat: "plain-text",
  provider: { kind: "frizz" },
  source: { kind: "frizz", id: "fixture" },
  owner: { projectId: "p", threadSlug: slug, sessionId: `${slug}-sid`, turnId: "turn", itemId: "req", sessionEpoch: 1, capabilityRevision: 1 },
  providerRequestId: "req",
  allowedDecisions: [{ id: "accept", semantic: "approve", label: "Allow" }],
  payload: { kind: "command-approval", title: "Command", command: { summary: "Test", preview: "pnpm test", redacted: true } },
  expiresAt: null,
})

interface Fixture {
  storage: Storage
  append(line: string): void
  /** Its provider asks for an approval, now. */
  ask(slug: string): void
  /** Its agent process is gone. */
  die(): void
}

interface Case {
  name: string
  slug: string
  /** Its transcript when it was snoozed, all of it before SNOOZED. */
  held?: string[]
  /** What else was true of it by then. */
  before?: (f: Fixture, slug: string) => void
  /** What happened since. */
  since: (f: Fixture, slug: string) => void
  ends: boolean
}

const CASES: Case[] = [
  // WHAT WAS ALREADY WAITING STAYS PARKED.
  { name: "nothing happens to a report", slug: "report", since: () => {}, ends: false },
  { name: "nothing happens to a done card", slug: "done-held", held: [user(1, "go"), reply(4, DONE)], since: () => {}, ends: false },
  { name: "nothing happens to steps", slug: "steps-held", held: [user(1, "go"), reply(4, STEPS)], since: () => {}, ends: false },
  { name: "nothing happens to an open question", slug: "question-held", before: (f, slug) => void f.storage.askThreadQuestion({ id: "qst_h", slug, spec: QUESTION, askedAtMs: T0 + 5_000, handle: "ship" }), since: () => {}, ends: false },
  { name: "nothing happens to a crash", slug: "crash-held", held: [user(1, "go"), working(4)], before: (f) => f.die(), since: () => {}, ends: false },
  { name: "nothing happens to a limit stop", slug: "limit-held", held: [user(1, "go"), limitHit(4)], since: () => {}, ends: false },
  // A WAKE THAT ASKS NOTHING OF THE HUMAN KEEPS IT.
  { name: "a wake parked quietly again", slug: "quiet", held: [user(1, "go"), reply(4, QUIET)], since: (f) => { f.append(wake(30)); f.append(reply(32, QUIET)) }, ends: false },
  { name: "a wake parked quietly over an open question", slug: "quiet-over-question", before: (f, slug) => void f.storage.askThreadQuestion({ id: "qst_q", slug, spec: QUESTION, askedAtMs: T0 + 5_000, handle: "ship" }), since: (f) => { f.append(wake(30)); f.append(reply(32, QUIET)) }, ends: false },
  { name: "a wake answered on the fence alone", slug: "fence-alone", held: [user(1, "go"), reply(4, `Three audits ready.\n\n${NEEDS}`)], since: (f) => { f.append(wake(30)); f.append(reply(32, BARE)) }, ends: false },
  { name: "a wake a registered done stands through", slug: "done-woken", before: (f, slug) => f.storage.markThreadDone(slug, "- Fixed the cache key.", T0 + 5_000), since: (f) => { f.append(wake(30)); f.append(reply(32, "That is the merge I already reported.")) }, ends: false },
  { name: "a reply to another thread", slug: "peer", since: (f) => { f.append(peer(30)); f.append(reply(32, "It is in.")) }, ends: false },
  { name: "a turn still running", slug: "running", since: (f) => { f.append(wake(30)); f.append(working(32)) }, ends: false },
  // SOMETHING NEW THAT NEEDS THEM ENDS IT.
  { name: "a rest that reports", slug: "reports", since: (f) => { f.append(wake(30)); f.append(reply(32, "The comment asks for a rename.")) }, ends: true },
  { name: "a rest that says it needs them", slug: "needs", held: [user(1, "go"), reply(4, QUIET)], since: (f) => { f.append(wake(30)); f.append(reply(32, `Three audits ready.\n\n${NEEDS}`)) }, ends: true },
  { name: "finished work, by its fence", slug: "done-fence", since: (f) => { f.append(wake(30)); f.append(reply(32, DONE)) }, ends: true },
  { name: "finished work, by its command", slug: "done-command", since: (f, slug) => { f.append(wake(30)); f.append(reply(32, "Landed.")); f.storage.markThreadDone(slug, "- Fixed the cache key.", T0 + 31_000) }, ends: true },
  { name: "new steps, by its fence", slug: "steps-fence", since: (f) => { f.append(wake(30)); f.append(reply(32, STEPS)) }, ends: true },
  { name: "new steps by its command, over a quiet rest", slug: "steps-command", held: [user(1, "go"), reply(4, QUIET)], since: (f, slug) => {
    f.append(wake(30))
    f.append(reply(32, QUIET))
    f.storage.putHumanSteps(slug, T0 + 31_000, [{ id: humanStepId("Approve the sign-in"), text: "Approve the sign-in", listedAt: T0 + 31_000, listed: true }])
  }, ends: true },
  { name: "a new question, over a quiet rest", slug: "question-new", held: [user(1, "go"), reply(4, QUIET)], since: (f, slug) => { f.append(wake(30)); f.append(reply(32, QUIET)); f.storage.askThreadQuestion({ id: "qst_n", slug, spec: QUESTION, askedAtMs: T0 + 31_000, handle: "ship" }) }, ends: true },
  { name: "an approval it now waits on", slug: "approval", since: (f, slug) => { f.append(wake(30)); f.append(working(32)); f.ask(slug) }, ends: true },
  { name: "a crash", slug: "crash", since: (f) => { f.append(wake(30)); f.append(working(32)); f.die() }, ends: true },
  { name: "a second crash, after it ran again", slug: "crash-again", held: [user(1, "go"), working(4)], before: (f) => f.die(), since: (f) => { f.append(wake(30)); f.append(working(32)) }, ends: true },
  { name: "a limit stop", slug: "limit", since: (f) => { f.append(wake(30)); f.append(limitHit(32)) }, ends: true },
]

async function withBoard(run: (f: { storage: Storage; board: BoardManager; settle: () => void; fixture: (slug: string) => Fixture; reopen: () => Promise<BoardManager> }) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "frizz-activity-snooze-"))
  const dir = join(root, "project")
  mkdirSync(join(dir, ".frizz"), { recursive: true })
  const logDir = join(root, "-a-project")
  mkdirSync(logDir)
  const project: Project = { dir, id: "p", name: "fixture", label: "fixture", stateDir: root, cwdSlug: "fixture" }
  const now = () => T0 + 120_000
  const dead = new Set<string>()
  const alive = (sessionId: string) => !dead.has(sessionId)
  const storage = createStorage(join(root, "ui.db"), "p")
  for (const { slug, held } of CASES) {
    storage.upsertSession({ slug, session_id: `${slug}-sid`, thread_name: `frizz-${slug}`, spawned_at: at(0), last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: at(4), title_auto: 1, title: `Thread ${slug}`, state: "open", meta: null, seen_at: null, transcript_id: null })
    storage.setBackend(slug, "claude")
    storage.setClaudeRuntime(slug, "broker")
    writeFileSync(join(logDir, `${slug}-sid.jsonl`), (held ?? [user(1, "go"), reply(4, REPORT)]).map((line) => `${line}\n`).join(""))
  }
  const open = (on: Storage): { tailer: Tailer; board: BoardManager } => {
    const tailer = createTailer({ project, storage: on, bus: new Bus(), onChange: () => {}, sessionLogDir: logDir, now, brokerDaemonAlive: alive, shellAlive: () => true })
    const board = createBoard(project, on, new Bus(), tailer, "activity-snooze", { now, claudeBrokerDaemonAlive: alive, subscribe: (async () => ({ unsubscribe: async () => {} })) as never })
    return { tailer, board }
  }
  const settle = (tailer: Tailer, on: Storage) => {
    for (let i = 0; i < 200; i++) {
      tailer.tick()
      if (i > 2 && on.allSessions().every((row) => tailer.get(row.slug))) return
    }
    throw new Error("the tailer never read every thread")
  }
  const { tailer, board } = open(storage)
  const reopened: (() => Promise<void>)[] = []
  try {
    await run({
      storage,
      board,
      settle: () => settle(tailer, storage),
      fixture: (slug) => ({ storage, append: (line) => appendFileSync(join(logDir, `${slug}-sid.jsonl`), `${line}\n`), die: () => void dead.add(`${slug}-sid`), ask: () => {
        storage.interactions.create(approval(slug))
        board.interactionChanged?.({ projectId: "p", threadSlug: slug, sessionId: `${slug}-sid` } as never)
      } }),
      // What a restarted server reads: a fresh connection, a fresh tailer and a fresh board.
      reopen: async () => {
        const again = createStorage(join(root, "ui.db"), "p")
        const next = open(again)
        reopened.push(async () => { await next.board.stop(); next.tailer.stop(); again.close() })
        // Before a single transcript is read, when a thread at rest can look like anything.
        await next.board.rebuild()
        settle(next.tailer, again)
        return next.board
      },
    })
  } finally {
    for (const close of reopened) await close()
    await board.stop()
    tailer.stop()
    storage.close()
    rmSync(root, { recursive: true, force: true })
  }
}

const viewsOf = async (board: BoardManager) => new Map((await board.rebuild()).threads.map((t) => [t.id, t] as const))
const parkedView = (t: ThreadView | undefined) => t?.snooze?.kind === "activity" && t.needsYou !== true

test("until activity parks whatever a thread holds, and only something newer that needs the human ends it", async () => {
  await withBoard(async ({ storage, board, settle, fixture, reopen }) => {
    settle()
    for (const { slug, before } of CASES) before?.(fixture(slug), slug)
    const held = await viewsOf(board)
    for (const { slug } of CASES) storage.setSnooze(slug, { kind: "activity", since: at(SNOOZED), crashed: held.get(slug)!.crashed === true })

    const parked = await viewsOf(board)
    for (const { slug, name } of CASES) {
      assert.ok(parkedView(parked.get(slug)), `${name}: out of the queue once snoozed`)
      assert.ok(isSnoozed(parked.get(slug)!), `${name}: …and in Snoozed`)
    }
    const restarted = await viewsOf(await reopen())
    for (const { slug, name } of CASES) assert.ok(parkedView(restarted.get(slug)), `${name}: still snoozed after a restart`)

    for (const { slug, since } of CASES) since(fixture(slug), slug)
    settle()
    const after = await viewsOf(board)
    for (const { slug, name, ends } of CASES) {
      const view = after.get(slug)!
      assert.equal(view.snooze === undefined, ends, `${name}: ${ends ? "ends" : "keeps"} the snooze`)
      if (ends) assert.equal(view.needsYou, true, `${name}: back in the queue`)
      else if (view.runtime !== "running") assert.ok(isSnoozed(view) && view.needsYou !== true, `${name}: still in Snoozed`)
      // Written down in the same build, so the thread stays back whatever becomes of what ended it.
      assert.equal(storage.getSession(slug)!.indefinite_snooze_at, ends ? null : at(SNOOZED), `${name}: the row says the same`)
    }
  })
})

// WHOSE IT IS decides the one other thing that ends it. The human looks for theirs at the top of Snoozed, so it
// waits for them with nothing left to wake the thread; an agent's is not put there, and would be lost.
test("an agent's until activity lasts while something of the thread's own can wake it, and the human's outlasts that", async () => {
  await withBoard(async ({ storage, board, settle }) => {
    settle()
    const [human, agent] = ["report", "done-held"] as const
    for (const slug of [human, agent]) {
      storage.armThreadTimer({ id: `tmr_${slug}`, slug, fireAtMs: T0 + 600_000, prompt: "Look again.", createdAtMs: T0 + 5_000 })
      storage.setSnooze(slug, { kind: "activity", since: at(SNOOZED), crashed: false, byAgent: slug === agent })
    }
    const waiting = await viewsOf(board)
    assert.deepEqual([human, agent].map((slug) => waiting.get(slug)!.snooze), [{ kind: "activity", since: at(SNOOZED) }, { kind: "activity", since: at(SNOOZED), byAgent: true }])
    assert.ok([human, agent].every((slug) => parkedView(waiting.get(slug)) && isSnoozed(waiting.get(slug)!)))

    for (const slug of [human, agent]) storage.cancelThreadTimer(slug, `tmr_${slug}`, T0 + 60_000)
    const stranded = await viewsOf(board)
    assert.ok(parkedView(stranded.get(human)), "the human's still holds")
    assert.deepEqual([stranded.get(agent)!.snooze, stranded.get(agent)!.needsYou], [undefined, true], "the agent's hands the thread back")
    assert.equal(storage.getSession(agent)!.indefinite_snooze_at, null)
  })
})
