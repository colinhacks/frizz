// WHERE A THREAD WITH A SIGN-OFF FILE RESTS, as the scheduler reads it (plans/sign-off-file.md): which waits hold, and
// that nothing Frizz sends an ordinary thread about how it signed off, or about its Goal being over, reaches one whose
// sign-off is a file. Every fence here is the one `frizzctl signoff` prints (sign-off-files signOffFence).
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { humanStepId } from "./human-todos.ts"
import { createScheduler } from "./scheduler.ts"
import { signOffFence, type SignOffRest } from "./sign-off-files.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import { parseSignalFence, type FenceView, type SessionTelemetry, type Tailer } from "./tailer.ts"

const NOW = Date.parse("2026-12-20T12:00:00.000Z")
const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString()

const row = (slug: string): SessionRow => ({
  slug, session_id: `sid-${slug}`, thread_name: `frizz-${slug}`, spawned_at: at(-3600),
  last_read_at: null, unread: 0, exited: 0, archived: 0, rested_at: null, title_auto: 0,
  title: slug, state: "open", meta: null, seen_at: null, transcript_id: null,
})

const TEXT = "The importer reads both files."
const fenceOf = (rest: SignOffRest, text = TEXT): FenceView => parseSignalFence(signOffFence(rest, { text, reply: "" }))!

/** `file` keeps its sign-off in one and `chat` does not: the same rest on both, told apart by the stamp alone. */
function harness(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "frizz-sched-sign-off-"))
  const storage = createStorage(join(dir, "ui.db"), "p")
  const tele = new Map<string, SessionTelemetry>()
  const sent: { slug: string; message: string }[] = []
  const restOn = (slug: string, fence: string) => void tele.set(slug, { ...tele.get(slug)!, lastFence: parseSignalFence(fence) })
  const tailer = { restOn, get: (slug: string) => tele.get(slug), foreignIds: () => [], subAgent: () => undefined, forget: () => {}, start: () => {}, stop: () => {}, tick: () => {} } as Tailer
  const scheduler = createScheduler({
    storage, tailer, now: () => NOW + 60_000, log: () => {}, wakeQuietWindowMs: 0,
    resume: (slug, message) => void sent.push({ slug, message }), wakeRuntimeState: () => "alive",
    fetchPr: async () => undefined, fetchGithubReview: async () => undefined,
    fetchFailedStep: async () => undefined, fetchAttemptStart: async () => undefined,
  })
  for (const slug of ["file", "chat"]) storage.upsertSession(row(slug))
  storage.setSignOffFile("file")
  t.after(() => { storage.close(); rmSync(dir, { recursive: true, force: true }) })
  const rest = (slug: string, lastFence?: FenceView, over: Partial<SessionTelemetry> = {}) =>
    tele.set(slug, { turn: "idle", permPrompt: false, subAgents: [], bgShells: [], pendingQuestion: false, lastFence, lastUserAt: at(0), lastAssistantAt: at(30), ...over })
  return {
    storage, rest, scheduler,
    standing: (slug: string) => tele.get(slug)?.lastFence?.kind,
    refusal: (slug: string, fence: FenceView) => scheduler.waitRefusal(slug, fence),
    /** Everything the thread is sent for the rest it is on. */
    told: async (slug: string) => { sent.length = 0; await scheduler.tick(); return sent.filter((s) => s.slug === slug).map((s) => s.message).join("\n\n") },
    goal: (slug: string) => storage.setRecurringPromptBySlug(slug, { prompt: "Keep going until both importers match.", stopHook: true, heartbeat: false, postCompaction: false, intervalMs: null, armedAt: at(-60) }),
  }
}

const shell = { label: "nub run test", startedAt: at(-60), state: "running" as const, id: "toolu_1", taskId: "bash_1" }

test("a thread that keeps a file is not told how to sign off when it ends on words alone", async (t) => {
  const h = harness(t)
  for (const slug of ["file", "chat"]) h.rest(slug)
  assert.match(await h.told("chat"), /rested without a fence/)
  h.rest("file", undefined, { lastAssistantAt: at(40) })
  assert.equal(await h.told("file"), "")
})

test("a save that waits on nothing rests there, whatever its first words are", async (t) => {
  const h = harness(t)
  for (const text of [TEXT, "```lightbox\n/Users/me/a.png\n```", "- [ ] Approve the sign-in\n"]) {
    h.rest("file", fenceOf({ kind: "human" }, text))
    assert.equal(await h.told("file"), "", text)
  }
})

test("a wait holds while everything it names runs, and says what does not", async (t) => {
  const h = harness(t)
  const waiting = (names: object, over: object = {}) => fenceOf({ kind: "waiting", waiting: { status: "working", for: "2h", ...names, ...over } })
  h.storage.armThreadTimer({ id: "tmr_1", slug: "file", prompt: "Look", fireAtMs: NOW + 3600_000, createdAtMs: NOW })
  h.rest("file", undefined, { turn: "in-flight", bgShells: [shell], retiredShells: [{ ...shell, id: "toolu_2", taskId: "bash_2", state: "stale", finishedAt: at(10) }] as never })

  const both = waiting({ shells: ["bash_1"], timers: ["tmr_1"] })
  assert.equal(h.refusal("file", both), undefined)
  // What the command accepts, no pass corrects once the thread has rested on it.
  h.rest("file", both, { bgShells: [shell] })
  assert.equal(await h.told("file"), "")

  h.rest("file", undefined, { turn: "in-flight", bgShells: [shell], retiredShells: [{ ...shell, id: "toolu_2", taskId: "bash_2", finishedAt: at(10) }] as never })
  const refused = h.refusal("file", waiting({ shells: ["bash_1", "bash_2", "bash_3"], prs: ["acme/app#12"] }))!
  assert.doesNotMatch(refused, /bash_1/, "the one still running is not listed as a fault")
  assert.match(refused, /bash_2\]` — FINISHED/)
  assert.match(refused, /bash_3\]` — NOT RUNNING/)
  assert.match(refused, /acme\/app#12\]` — NOT REGISTERED/)
  assert.match(h.refusal("file", waiting({}))!, /Nothing of yours is running or armed/)
})

test("what a wait naming nothing waits on is everything running or armed, by names the wait's own check accepts", async (t) => {
  const h = harness(t)
  assert.deepEqual(Object.values(h.scheduler.runningNow("file")).flat(), [])
  h.storage.armThreadTimer({ id: "tmr_1", slug: "file", prompt: "Look", fireAtMs: NOW + 3600_000, createdAtMs: NOW })
  h.storage.armThreadTimer({ id: "tmr_2", slug: "file", prompt: "Look", fireAtMs: NOW + 1000, createdAtMs: NOW })
  h.storage.markThreadTimerFired("tmr_2", NOW + 2000)
  for (const [id, kind, number] of [["prw_1", "pull", 12], ["prw_2", "issue", 13], ["prw_3", "run", 14]] as const) {
    h.storage.armPrWatch({ id, slug: "file", owner: "acme", repo: "app", number, kind, createdAtMs: NOW, expiresAtMs: NOW + 3600_000 })
  }
  // Codex lists the shell running this very command until it returns.
  const itself = { ...shell, id: "81", taskId: undefined, label: `frizzctl timer set --in 20s --input - <<'EOF' && frizzctl signoff <<'END'\n{"prompt":"Look"}\nEOF\n{"waiting":{"status":"working","for":"1m"}}\nEND` }
  h.rest("file", undefined, { turn: "in-flight", bgShells: [shell, itself, { ...shell, id: "toolu_2", taskId: "bash_2", state: "stale" }] as never, subAgents: [{ ...shell, id: "toolu_3", taskId: "agent_1" }] as never })
  const names = h.scheduler.runningNow("file")
  assert.deepEqual(Object.fromEntries(Object.entries(names).filter(([, ids]) => ids.length > 0)), {
    shells: ["bash_1"], agents: ["agent_1"], timers: ["tmr_1"], prs: ["acme/app#12"], issues: ["acme/app#13"], runs: ["acme/app/actions/runs/14"],
  })
  assert.equal(h.refusal("file", fenceOf({ kind: "waiting", waiting: { status: "working", for: "2h", ...names } })), undefined)
})

test("the timer that woke the worker is over at once, though its row is settled a pass later", async (t) => {
  const h = harness(t)
  h.storage.armThreadTimer({ id: "tmr_1", slug: "file", prompt: "Look for the file", fireAtMs: NOW + 1000, createdAtMs: NOW })
  h.rest("file")
  assert.match(await h.told("file"), /Look for the file/)
  assert.equal(h.storage.getThreadTimer("tmr_1")!.state, "armed", "the pass that settles it has not come round")
  assert.deepEqual(h.scheduler.runningNow("file").timers, [])
  const rest: SignOffRest = { kind: "waiting", waiting: { status: "working", for: "2h", timers: ["tmr_1"] }, was: "human" }
  assert.match(h.refusal("file", fenceOf(rest))!, /tmr_1\]` — already FIRED/)
  // Where the command is not run at all, the thread's own rest is what is left to read.
  h.storage.setSignOffRest("file", JSON.stringify(rest))
  h.storage.markThreadTimerFired("tmr_1", NOW + 90_000)
  h.rest("file", fenceOf(rest), { restedQuietly: true, lastUserAt: at(60), lastAssistantAt: at(62) })
  assert.equal(await h.told("file"), "")
  assert.equal(h.storage.getSession("file")!.sign_off_rest, '{"kind":"human"}')
})

test("a wait that ended with nothing to add goes back to where the thread stood before it, and wakes nobody", async (t) => {
  const h = harness(t)
  h.storage.armThreadTimer({ id: "tmr_1", slug: "file", prompt: "Look", fireAtMs: NOW + 1000, createdAtMs: NOW })
  h.storage.markThreadTimerFired("tmr_1", NOW + 2000)
  const waiting = { status: "watching" as const, for: "2h", timers: ["tmr_1"] }
  const quiet = (was?: "done" | "human", over: Partial<SessionTelemetry> = {}) => {
    const rest: SignOffRest = { kind: "waiting", waiting, ...(was ? { was } : {}) }
    h.storage.setSignOffRest("file", JSON.stringify(rest))
    h.rest("file", fenceOf(rest), { restedQuietly: true, ...over })
  }
  quiet("human", { lastAssistantAt: at(29) })
  assert.equal(await h.told("file"), "", "before it had anything to sign off")
  assert.equal(h.storage.getSession("file")!.sign_off_rest, '{"kind":"human"}')
  h.storage.saveSignOff("file", { atMs: NOW, note: "First version", text: TEXT })
  quiet("human")
  assert.deepEqual([await h.told("file"), h.standing("file"), h.storage.getThreadDone("file")], ["", "awaiting", undefined])
  assert.equal(h.storage.getSession("file")!.sign_off_rest, '{"kind":"human"}')
  quiet("done", { lastAssistantAt: at(31) })
  assert.deepEqual([await h.told("file"), h.standing("file"), h.storage.getThreadDone("file")?.body], ["", "done", `title: ${TEXT}\n---\n${TEXT}`])

  // The sign-off was changed for the wait, so its words may be about it; or the worker did not say it had nothing.
  quiet(undefined, { lastAssistantAt: at(32) })
  assert.match(await h.told("file"), /park is over/)
  quiet("human", { lastAssistantAt: at(33), restedQuietly: undefined })
  assert.match(await h.told("file"), /park is over/)
})

test("a Goal goes on past a save, and stops at done, at a wait and at a step only the human can do", async (t) => {
  const h = harness(t)
  for (const slug of ["file", "chat"]) h.goal(slug)
  h.rest("file", fenceOf({ kind: "human" }))
  assert.match(await h.told("file"), /Keep going until both importers match/)

  h.rest("file", fenceOf({ kind: "done" }), { lastAssistantAt: at(41) })
  assert.equal(await h.told("file"), "")
  h.rest("file", fenceOf({ kind: "waiting", waiting: { status: "working", for: "2h", shells: ["bash_1"] } }), { lastAssistantAt: at(42), bgShells: [shell] })
  assert.equal(await h.told("file"), "")

  const text = "Approve the sign-in"
  h.storage.putHumanSteps("file", NOW, [{ id: humanStepId(text), text, listedAt: NOW, listed: true }])
  h.rest("file", fenceOf({ kind: "human" }), { lastAssistantAt: at(43) })
  assert.equal(await h.told("file"), "")
})
