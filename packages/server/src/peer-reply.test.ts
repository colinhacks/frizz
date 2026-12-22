// A REPLY TO ANOTHER THREAD STAYS OUT OF THE HUMAN'S QUEUE (maintainer 2026-12-17). Standing threads take
// notes from other threads all day (`frizzctl steer`), and each prose answer queued the thread for a human
// who had nothing to say to it: 127 such rests on one day, 119 on Gemini 4 Neon. When only other threads'
// messages fed the turn and the worker rests on prose alone, the board parks it in Snoozed, the sign-off
// reminder leaves it be, and the rail draws it as a reply. A question, `steps:`, a done or
// `status: needs_input` still reach the human.
//
// The reading lives in the tailer's fold (FoldState.peerTurn), so the Claude cases drive the REAL tailer
// over a transcript, then the real board and scheduler over what it read. The other backends fold
// normalized events, whose turn brackets come in a different order per backend.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { formatThreadMessage, fromOtherThreadsOnly, isSnoozed, mergedWakeMessage, SIGN_OFF_MARKER, threadAskReminderMessage, wakeDeliveryToken, wakeTimeHeader } from "@frizz/shared"
import { createBoard } from "./board.ts"
import { Bus } from "./bus.ts"
import type { NormalizedEvent } from "./backend/types.ts"
import type { Project } from "./project.ts"
import { createScheduler } from "./scheduler.ts"
import { createStorage, type SessionRow } from "./storage.ts"
import { applyEvent, createTailer, newTailState } from "./tailer.ts"

const note = (slug: string, body: string, token = slug) =>
  `${formatThreadMessage({ slug, title: `The ${slug}` }, body)}\n${wakeDeliveryToken(token)}`

test("fromOtherThreadsOnly: every delivery in the record is another thread's", () => {
  assert.equal(fromOtherThreadsOnly(note("releaser", "0.15.90 is out.")), true)
  // The runtime joins deliveries queued together into one record, each closed by its own token.
  assert.equal(fromOtherThreadsOnly(`${note("releaser", "0.15.90 is out.", "a")}\n${note("copywriter", "Draft attached.", "b")}`), true)
  assert.equal(fromOtherThreadsOnly(`${note("releaser", "0.15.90 is out.", "a")}\nAlso, rename the card.\n${wakeDeliveryToken("b")}`), false)
  assert.equal(fromOtherThreadsOnly("Rename the card."), false)
  assert.equal(fromOtherThreadsOnly(`Quoting it: ${note("releaser", "0.15.90 is out.")}`), false)
  assert.equal(fromOtherThreadsOnly(""), false)
  // SOURCE 21 (an owed-answer reminder) and merged wakes whose every part is another thread's stay peer-only.
  const reminder = threadAskReminderMessage([{ id: "ask_a1b2c3d4e5f6", from: { slug: "author", title: "Author" }, question: "Draft the release note?" }])
  const deliveredReminder = `${reminder}\n\n${wakeTimeHeader(Date.now())}\n\n${wakeDeliveryToken("rem1")}`
  assert.equal(fromOtherThreadsOnly(deliveredReminder), true, "delivered ask reminder")
  assert.equal(fromOtherThreadsOnly(reminder), false, "un-tokened text mimicking an ask reminder is not a wake")
  const steerA = formatThreadMessage({ slug: "releaser", title: "Releaser" }, "0.15.90 is out.")
  const steerB = formatThreadMessage({ slug: "author", title: "Author" }, "Draft the note.", { ask: { id: "ask_a1b2c3d4e5f6", kind: "question" } })
  const mergedPeers = `${mergedWakeMessage([
    { reason: "a message from another thread (releaser)", message: steerA },
    { reason: "a message from another thread (author)", message: steerB },
  ], Date.now())}\n\n${wakeDeliveryToken("m1")}`
  assert.equal(fromOtherThreadsOnly(mergedPeers), true, "merged wake of peer messages")
  const mergedWithReminder = `${mergedWakeMessage([
    { reason: "a message from another thread (releaser)", message: steerA },
    { reason: "unanswered question from another thread", message: reminder },
  ], Date.now())}\n\n${wakeDeliveryToken("m2")}`
  assert.equal(fromOtherThreadsOnly(mergedWithReminder), true, "merged wake of peer message + ask reminder")
  const mergedMixed = `${mergedWakeMessage([
    { reason: "a message from another thread (releaser)", message: steerA },
    { reason: "timer elapsed", message: "Your timer fired." },
  ], Date.now())}\n\n${wakeDeliveryToken("m3")}`
  assert.equal(fromOtherThreadsOnly(mergedMixed), false, "merged wake carrying a non-peer wake")
  assert.equal(fromOtherThreadsOnly(mergedWakeMessage([
    { reason: "a message from another thread (releaser)", message: steerA },
    { reason: "a message from another thread (author)", message: steerB },
  ], Date.now())), false, "un-tokened merged envelope cannot spoof a peer turn")
})

test("formatThreadMessage tells incoming steers and questions to rest on prose without frizzctl done, but not incoming answers", () => {
  const from = { slug: "author", title: "Author" }
  assert.match(formatThreadMessage(from, "Draft the note."), /no `frizzctl done` or signal fence/)
  assert.match(formatThreadMessage(from, "Draft the note?", { ask: { id: "ask_a1b2c3d4e5f6", kind: "question" } }), /no `frizzctl done` or signal fence/)
  assert.doesNotMatch(formatThreadMessage(from, "Here is the draft.", { ask: { id: "ask_a1b2c3d4e5f6", kind: "answer", question: "Draft the note?" } }), /no `frizzctl done` or signal fence/)
  assert.doesNotMatch(formatThreadMessage(from, "Still checking.", { ask: { id: "ask_a1b2c3d4e5f6", kind: "later", question: "Draft the note?" } }), /no `frizzctl done` or signal fence/)
  assert.doesNotMatch(formatThreadMessage(from, "No reply.", { ask: { id: "ask_a1b2c3d4e5f6", kind: "unanswered", question: "Draft the note?" } }), /no `frizzctl done` or signal fence/)
})

// ---- CLAUDE: THE REAL TAILER, BOARD AND SCHEDULER --------------------------------------------------

const T0 = Date.now() - 10 * 60_000
const at = (s: number) => new Date(T0 + s * 1000).toISOString()
type Rec = Record<string, unknown>
const human = (s: number, text: string): Rec => ({ type: "user", timestamp: at(s), message: { role: "user", content: text } })
const rest = (s: number, text: string): Rec => ({ type: "assistant", timestamp: at(s), message: { stop_reason: "end_turn", content: [{ type: "text", text }] } })
const typedMidTurn = (s: number, text: string): Rec[] => [
  { type: "queue-operation", operation: "enqueue", timestamp: at(s), content: text },
  { type: "attachment", timestamp: at(s + 1), attachment: { type: "queued_command", commandMode: "prompt", origin: { kind: "human" }, prompt: text } },
]
const deliveredMidTurn = (s: number, text: string): Rec => (
  { type: "attachment", timestamp: at(s), attachment: { type: "queued_command", commandMode: "prompt", origin: { kind: "human" }, prompt: text } }
)
const PROSE = "Noted: the release notes now lead with the search."
// The thread's first turn, the human's, rested on a write-up.
const OPENING = [human(0, "Keep the release notes current."), rest(10, `${SIGN_OFF_MARKER}\nThe notes are current.`)]

// `peer`: the fold reads the turn as a reply. `parked`: out of the queue. `reminded`: sign-off reminders,
// for a rest the reminder reads at all (a fence is a sign-off of its own). `asks`: the question the router
// registers when the message carrying its fence lands.
const cases: Array<{ what: string; records: Rec[]; peer: boolean; parked: boolean; reminded?: 0 | 1; asks?: string; doneAtSecond?: number }> = [
  { what: "another thread's note, answered in prose", records: [human(20, note("releaser", "0.15.90 is out.")), rest(30, PROSE)], peer: true, parked: true, reminded: 0 },
  { what: "a stale frizzctl done from Turn 1 followed by another thread's note answered in prose", records: [human(20, note("releaser", "0.15.90 is out.")), rest(30, PROSE)], peer: true, parked: true, reminded: 0, doneAtSecond: 10 },
  { what: "frizzctl done recorded DURING a peer turn (task thread finishing after a peer answer)", records: [human(20, `${formatThreadMessage({ slug: "copywriter", title: "Copywriter" }, "Here is the draft.", { ask: { id: "ask_a1b2c3d4e5f6", kind: "answer", question: "Draft the note?" } })}\n${wakeDeliveryToken("ans1")}`), rest(30, "Landed the drafted copy.")], peer: true, parked: false, doneAtSecond: 25 },
  { what: "a SOURCE 21 ask-reminder answered in prose", records: [human(20, `${threadAskReminderMessage([{ id: "ask_a1b2c3d4e5f6", from: { slug: "author", title: "Author" }, question: "Draft the note?" }])}\n\n${wakeTimeHeader(Date.parse(at(20)))}\n\n${wakeDeliveryToken("rem1")}`), rest(30, PROSE)], peer: true, parked: true, reminded: 0 },
  { what: "a merged wake carrying only other threads' notes, answered in prose", records: [human(20, `${mergedWakeMessage([{ reason: "a message from another thread (releaser)", message: formatThreadMessage({ slug: "releaser", title: "Releaser" }, "0.15.90 is out.") }, { reason: "a message from another thread (author)", message: formatThreadMessage({ slug: "author", title: "Author" }, "Draft attached.") }], Date.parse(at(20)))}\n\n${wakeDeliveryToken("mw1")}`), rest(30, PROSE)], peer: true, parked: true, reminded: 0 },
  { what: "two threads' notes in one record, answered in prose", records: [human(20, `${note("releaser", "0.15.90 is out.", "a")}\n${note("copywriter", "Draft attached.", "b")}`), rest(30, PROSE)], peer: true, parked: true, reminded: 0 },
  { what: "a marked write-up answering another thread", records: [human(20, note("releaser", "0.15.90 is out.")), rest(30, `${SIGN_OFF_MARKER}\n${PROSE}`)], peer: true, parked: true, reminded: 0 },
  { what: "another thread's note mid-turn of one", records: [human(20, note("releaser", "0.15.90 is out.", "a")), deliveredMidTurn(25, note("copywriter", "Draft attached.", "b")), rest(30, PROSE)], peer: true, parked: true, reminded: 0 },
  { what: "the human's message, answered in prose", records: [human(20, "Update the notes for 0.15.90."), rest(30, PROSE)], peer: false, parked: false, reminded: 1 },
  { what: "a wake from Frizz, answered in prose", records: [human(20, `Your timer fired.\n${wakeDeliveryToken("t1")}`), rest(30, PROSE)], peer: false, parked: false, reminded: 1 },
  { what: "another thread's note the human typed under while it ran", records: [human(20, note("releaser", "0.15.90 is out.")), ...typedMidTurn(24, "Lead with search."), rest(30, PROSE)], peer: false, parked: false },
  { what: "another thread's note mid-turn of the human's", records: [human(20, "Update the notes."), deliveredMidTurn(25, note("releaser", "0.15.90 is out.")), rest(30, PROSE)], peer: false, parked: false, reminded: 1 },
  { what: "a wake after a reply to another thread", records: [human(20, note("releaser", "0.15.90 is out.")), rest(30, PROSE), human(40, `Your timer fired.\n${wakeDeliveryToken("t1")}`), rest(50, PROSE)], peer: false, parked: false, reminded: 1 },
  // The worker keeps every way to reach the human.
  { what: "another thread's note, answered with a question", records: [human(20, note("releaser", "0.15.90 is out.")), rest(30, "Which lead?\n\n```question\nid: lead\nkind: choice\nquestion: Which feature should the 0.15.90 notes lead with?\noptions:\n  - Search\n  - Labels\n```")], peer: true, parked: false, asks: "Which feature should the 0.15.90 notes lead with?" },
  { what: "another thread's note, answered with status: needs_input", records: [human(20, note("releaser", "0.15.90 is out.")), rest(30, "```awaiting\nstatus: needs_input\nfor: 1h\n---\nThe draft in `notes.md` is ready to read.\n```")], peer: true, parked: false },
  { what: "another thread's note, answered with done", records: [human(20, note("releaser", "0.15.90 is out.")), rest(30, "```done\n- Updated `notes.md` for 0.15.90.\n```")], peer: true, parked: false },
]

for (const { what, records, peer, parked, reminded, asks, doneAtSecond } of cases) {
  test(`claude: ${what} ${parked ? "stays out of the queue" : "queues"}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "frizz-peer-reply-"))
    const logDir = join(dir, "-a-project")
    mkdirSync(logDir, { recursive: true })
    const project: Project = { dir, id: "p", name: "fixture", label: "fixture", stateDir: dir, cwdSlug: "fixture" }
    const storage = createStorage(join(dir, "ui.db"), "p")
    const slug = "notes"
    storage.upsertSession({
      slug, session_id: "sid", thread_name: `frizz-${slug}`, spawned_at: at(-60), last_read_at: null, unread: 0,
      exited: 0, archived: 0, rested_at: null, title_auto: 1, title: slug, state: "open", meta: null, seen_at: null, transcript_id: null,
    } as SessionRow)
    storage.setBackend(slug, "claude")
    storage.setClaudeRuntime(slug, "broker")
    if (doneAtSecond !== undefined) storage.markThreadDone(slug, "- **Finished** the earlier turn.", Date.parse(at(doneAtSecond)))
    if (asks) storage.askThreadQuestion({ id: "qst_lead", slug, spec: JSON.stringify({ question: asks, kind: "question", options: [{ label: "Search" }, { label: "Labels" }] }), askedAtMs: Date.parse(at(30)), handle: "lead" })
    writeFileSync(join(logDir, "sid.jsonl"), [...OPENING, ...records].map((r) => JSON.stringify(r) + "\n").join(""))
    const tailer = createTailer({ project, storage, bus: new Bus(), onChange: () => {}, now: () => Date.now(), paneDead: () => false, sessionLogDir: logDir })
    const board = createBoard(project, storage, new Bus(), tailer, "peer-reply", { claudeBrokerDaemonAlive: () => true })
    const scheduler = createScheduler({ wakeQuietWindowMs: 0, storage, tailer, resume: async () => {}, log: () => {} })
    try {
      tailer.tick()
      const tele = tailer.get(slug)
      assert.equal(tele?.turn, "idle")
      assert.equal(tele?.peerTurn === true, peer, "the fold's reading")
      const view = board.refresh().threads.find((t) => t.id === slug)!
      assert.equal(view.runtime, "turn-idle")
      assert.equal(view.needsYou, !parked, "queued")
      assert.equal(view.peerReply === true, parked, "drawn as a reply")
      assert.equal(isSnoozed(view), parked, "in Snoozed")
      if (parked) assert.equal(view.waitStatus, "watching")
      if (reminded === undefined) return
      await scheduler.tick()
      const reminders = storage.db
        .prepare("SELECT 1 FROM wake_delivery WHERE thread_slug = ? AND fence_id LIKE 'signoff:%' AND state = 'delivered'")
        .all(slug)
      assert.equal(reminders.length, reminded, "sign-off reminders")
    } finally {
      void scheduler.stop()
      board.stop()
      tailer.stop()
      storage.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

// ---- THE NORMALIZED FOLD: CODEX, ACP, OPENCODE ------------------------------------------------------

const ev = (e: Partial<NormalizedEvent> & { kind: NormalizedEvent["kind"] }, s: number) => ({ at: at(s), ...e }) as NormalizedEvent
const fold = (events: NormalizedEvent[]) => {
  const s = newTailState("t", "sid", "/x")
  for (const e of events) applyEvent(s, e)
  return s
}
const PEER = note("releaser", "0.15.90 is out.")
const said = (s: number) => ev({ kind: "turn-end", finalText: PROSE }, s)

test("normalized fold: the message that opens a turn decides it, in either bracket order", () => {
  // Codex writes the turn's start before the message; ACP writes the message first.
  assert.equal(fold([ev({ kind: "turn-start" }, 1), ev({ kind: "user-message", text: PEER, synthetic: false }, 2), said(3)]).peerTurn, true)
  assert.equal(fold([ev({ kind: "user-message", text: PEER, synthetic: false }, 1), ev({ kind: "turn-start" }, 2), said(3)]).peerTurn, true)
  assert.equal(fold([ev({ kind: "user-message", text: "Update the notes.", synthetic: false }, 1), ev({ kind: "turn-start" }, 2), said(3)]).peerTurn, false)
  // Each turn reads its own opener: a human turn after a reply, and a reply after a human turn.
  const human = ev({ kind: "user-message", text: "Update the notes.", synthetic: false }, 4)
  assert.equal(fold([ev({ kind: "user-message", text: PEER, synthetic: false }, 1), said(2), human, said(5)]).peerTurn, false)
  assert.equal(fold([human, said(5), ev({ kind: "user-message", text: PEER, synthetic: false }, 6), said(7)]).peerTurn, true)
})

test("normalized fold: anything else the turn takes makes it the human's", () => {
  const peer = ev({ kind: "user-message", text: PEER, synthetic: false }, 1)
  // The human steering mid-turn, either way round.
  assert.equal(fold([peer, ev({ kind: "user-message", text: "Lead with search.", synthetic: false }, 2), said(3)]).peerTurn, false)
  assert.equal(fold([ev({ kind: "user-message", text: "Update the notes.", synthetic: false }, 1), ev({ kind: "user-message", text: PEER, synthetic: false }, 2), said(3)]).peerTurn, false)
  // A second thread's note mid-turn keeps it a reply, and a tool's synthetic echo is no message at all.
  assert.equal(fold([peer, ev({ kind: "user-message", text: note("copywriter", "Draft attached."), synthetic: false }, 2), said(3)]).peerTurn, true)
  assert.equal(fold([peer, ev({ kind: "user-message", text: "tool output", synthetic: true }, 2), said(3)]).peerTurn, true)
  // A turn no message opened (a sub-agent's return, the backend's own continuation) and a synthetic wake.
  assert.equal(fold([peer, said(2), ev({ kind: "turn-start" }, 3), said(4)]).peerTurn, false)
  assert.equal(fold([peer, said(2), ev({ kind: "user-message", text: "wake", synthetic: true }, 3), ev({ kind: "turn-start" }, 4), said(5)]).peerTurn, false)
  // A failed turn ends the turn too, so the next message opens its own.
  const failed = ev({ kind: "provider-error", error: { message: "overloaded", retrying: false } } as Partial<NormalizedEvent> & { kind: "provider-error" }, 2)
  assert.equal(fold([ev({ kind: "user-message", text: "Update the notes.", synthetic: false }, 1), failed, ev({ kind: "user-message", text: PEER, synthetic: false }, 3), said(4)]).peerTurn, true)
})
