// `frizzctl signoff` (plans/sign-off-file.md): one call that changes a thread's `SIGNOFF.md`, says what the worker
// has to say to the human, and ends its turn saying where the thread stands. Judged whole before anything is
// written, so a refusal changes nothing and the worker's next try starts from the same file.
//
// THE COMMAND SAYS WHERE THE TURN RESTS, whether Frizz stops it there (Claude Code) or the worker goes on to one
// closing message (sign-off-mode.ts turnEndsAtSignOff). So what a rest must never be is refused here, while the worker
// can still do something about it: silent when the human wrote, finished over an open question, waiting on work that
// has ended. The reminders and corrections a thread without the file gets after it has rested are these refusals
// (scheduler SOURCES 9 and 18 skip a thread that keeps one).
import { randomUUID } from "node:crypto"
import { RpcRefusal } from "@frizz/rpc/server"
import {
  applySignOffEdits, NOTHING_TO_ADD, questionFenceBlocks, SIGN_OFF_MAX_CHARS, SIGN_OFF_NOTE_MAX_CHARS, SIGN_OFF_REPLY_MAX_CHARS, SIGN_OFF_WAITING_KEYS, signalFenceBlocks, signedOffOutput,
  signOffSteps, tidySignOff, type SaveSignOffInput, type SaveSignOffResult,
} from "@frizz/shared"
import { doneEndsAt, registeredDoneFence } from "./board.ts"
import type { HumanStep } from "./human-todos.ts"
import type { Scheduler } from "./scheduler.ts"
import { afterWait, parseSignOffRest, readSignOffFile, readSignOffQuestions, signOffDoneBody, signOffFence, signOffHumanSteps, writeSignOffFile, type SignOffRest } from "./sign-off-files.ts"
import { keepsSignOffFile, turnEndsAtSignOff } from "./sign-off-mode.ts"
import type { SessionRow, Storage } from "./storage.ts"
import { parseSignalFence, type Tailer } from "./tailer.ts"

export interface SaveSignOffDeps {
  storage: Storage
  tailer: Tailer
  scheduler: Pick<Scheduler, "waitRefusal" | "runningNow">
  projectDir: string
  /** What else holds the thread open against `done`, each as a line naming it (router doneBlockers). */
  doneBlockers: (slug: string) => string[]
  /** The human's list as they see it, and the ids they have ticked (router ownHumanList). */
  humanList: (slug: string) => { steps: HumanStep[]; ticked: ReadonlySet<string> }
  /** Why this thread may not put a decision to the human, or undefined (router: a Goal, or a parent thread). */
  askRefusal: (row: SessionRow) => string | undefined
  /** The worker ran `frizzctl archive` this turn, which files the thread away once it rests. */
  archiving: (slug: string) => boolean
}

const NOT_KEPT = "this thread has no sign-off file: sign off in the message that ends the turn, as the worker contract says"

const oneLine = (text: string | undefined) => text?.replace(/\s+/g, " ").trim() ?? ""

/** What a worker is told to end its turn on, where the turn goes on past the command (sign-off-mode.ts). */
const closeOn = (saved: boolean, owesAWord: boolean) =>
  `${saved ? "Saved" : "Noted"}. Now end your turn on ${owesAWord ? `a short message to the human: what they asked that the sign-off does not say. If it says all of it, end on \`${NOTHING_TO_ADD}\`` : `\`${NOTHING_TO_ADD}\``}`

export function saveSignOff(deps: SaveSignOffDeps, input: SaveSignOffInput): SaveSignOffResult {
  const { storage } = deps
  const { slug } = input
  const row = storage.getSession(slug)
  if (!row) throw new RpcRefusal(`thread ${slug} is not registered`)
  if (!keepsSignOffFile(row)) throw new RpcRefusal(NOT_KEPT)
  // The message that woke the worker may be a poll away from being folded, and whether the human wrote it decides
  // whether this call needs an answer for them.
  try {
    deps.tailer.tick()
  } catch {
    // the tailer reports its own tick failures; what it already folded is read below
  }
  const tele = deps.tailer.get(slug)

  // ── What it says ──
  const reply = input.reply?.trim() ?? ""
  if (input.waiting && input.done) throw new RpcRefusal("`waiting` and `done` say two different things. Send one of them.")
  if (reply.length > SIGN_OFF_REPLY_MAX_CHARS) throw new RpcRefusal(`\`reply\` is ${reply.length} characters and the most is ${SIGN_OFF_REPLY_MAX_CHARS}. What stays true belongs in the sign-off, and a long report in a file it links.`)
  if (questionFenceBlocks(reply).length > 0) throw new RpcRefusal("`reply` holds a ```question block. A question goes in the sign-off, under the paragraph it decides: add it with an edit.")
  if (signalFenceBlocks(reply).length > 0) throw new RpcRefusal("`reply` holds a ```done or ```awaiting block. Where the thread stands is said with `done` or `waiting`.")
  const endsHere = turnEndsAtSignOff(row.backend)
  if (endsHere && input.reply === undefined && tele?.humanInTurn) {
    throw new RpcRefusal('The human wrote to you this turn, so say something back: put what they asked, and the sign-off does not say, in `reply`. When the sign-off already answers all of it, send `"reply": ""`.')
  }

  // ── What the file will read ──
  const stored = storage.signOffVersion(slug)?.text ?? ""
  // Its own copy, which it may have edited by hand. Emptied or deleted, that is what it says now.
  const onDisk = readSignOffFile(deps.projectDir, row.session_id)
  const edited = applySignOffEdits(onDisk === undefined ? stored : tidySignOff(onDisk), input.edits ?? [])
  if ("error" in edited) throw new RpcRefusal(edited.error)
  if (edited.text.length > SIGN_OFF_MAX_CHARS) throw new RpcRefusal(`The sign-off would be ${edited.text.length} characters and the most is ${SIGN_OFF_MAX_CHARS}. It says where things stand now: take out what no longer matters, and link a file for the rest. Nothing was changed.`)
  const rows = storage.listThreadQuestions(slug)
  const asks = readSignOffQuestions(edited.text, stored, rows)
  if (asks.faults.length > 0) throw new RpcRefusal(["The sign-off holds a question nobody could answer:", "", ...asks.faults.map((fault) => `- ${fault}`), "", "Nothing was changed."].join("\n"))
  const decisions = asks.ask.filter((ask) => !ask.spec.secret)
  const mayNot = decisions.length > 0 ? deps.askRefusal(row) : undefined
  if (mayNot) throw new RpcRefusal(`${decisions.map((ask) => `\`${ask.id}\``).join(", ")}: ${mayNot} Nothing was changed.`)
  // A question the human settled leaves the file by itself, which is no change of the worker's.
  const saved = asks.text !== readSignOffQuestions(stored, stored, rows).text
  const note = oneLine(input.note)
  if (saved && !note) throw new RpcRefusal(`The sign-off changed${input.edits?.length ? "" : " on disk"}, so say what changed in \`note\`: one line, like a commit message. Nothing was changed.`)
  if (note.length > SIGN_OFF_NOTE_MAX_CHARS) throw new RpcRefusal(`\`note\` is ${note.length} characters and the most is ${SIGN_OFF_NOTE_MAX_CHARS}. It is one line, like a commit message. Nothing was changed.`)

  // ── Where the thread stands ──
  const now = Date.now()
  const quiet = !saved && !reply && !input.waiting && !input.done
  const said = { text: asks.text, reply }
  const waitFault = (rest: SignOffRest) => {
    if (rest.kind !== "waiting") return undefined
    const fence = parseSignalFence(signOffFence(rest, said))
    return fence ? deps.scheduler.waitRefusal(slug, fence) : "`waiting` could not be read"
  }
  const stood = parseSignOffRest(row.sign_off_rest)
  // A quiet wake that ended the wait goes back to where the thread stood before it, when that is known.
  const before = quiet && waitFault(stood) ? (afterWait(stood) ?? stood) : stood
  const was = saved ? undefined : stood.kind === "waiting" ? stood.was : stood.kind
  const waiting = input.waiting && !SIGN_OFF_WAITING_KEYS.some((key) => input.waiting![key]?.length) ? { ...input.waiting, ...deps.scheduler.runningNow(slug) } : input.waiting
  const rest: SignOffRest =
    waiting ? { kind: "waiting", waiting, ...(was ? { was } : {}) }
    : input.done || deps.archiving(slug) ? { kind: "done" }
    : quiet ? before
    : { kind: "human" }
  // A thread may wait before it has anything to sign off, and that wait may come to nothing.
  const waitedOnly = quiet && stood.kind === "waiting"
  if (!asks.text && !reply && rest.kind !== "waiting" && !waitedOnly && !deps.archiving(slug)) {
    throw new RpcRefusal("This thread has no sign-off yet, so there is nothing to rest on. Write one with `edits`, or say what you are waiting on with `waiting`.")
  }
  const list = deps.humanList(slug)
  const steps = signOffSteps(asks.text)
  const nextSteps = signOffHumanSteps(list.steps, steps, now)
  const refusal = waitFault(rest)
  if (refusal) {
    throw new RpcRefusal(input.waiting ? `${refusal}\n\nNothing was changed.` : `${refusal}\n\nThat is what this thread last said it was waiting on, so say where it stands now: what you are still waiting on in \`waiting\`, or what is true now in \`edits\`.`)
  }
  if (rest.kind === "done") {
    // One that came here from another thread is open without being in the file yet (readSignOffQuestions).
    const inFile = new Set(questionFenceBlocks(asks.text).flatMap(({ read }) => (read.form === "ask" ? [read.id] : [])))
    const owed = nextSteps.filter((step) => step.listed && !list.ticked.has(step.id))
    const holding = [
      ...asks.open.map((id) => `- \`${id}\`, a question the human has not answered. ${inFile.has(id) ? "Take it out of the sign-off" : `Withdraw it with \`frizzctl unask ${id}\``} if you decided it yourself`),
      ...owed.map((step) => `- a step the human has not done: ${step.text}`),
      ...deps.doneBlockers(slug),
    ]
    if (holding.length > 0) throw new RpcRefusal(["This thread is not finished:", "", ...holding, "", "Settle each one, or rest without `done`. Nothing was changed."].join("\n"))
  }

  // ── Write it ──
  if (asks.text !== stored) storage.saveSignOff(slug, { atMs: now, note: saved ? note : "", text: asks.text })
  if (asks.text !== onDisk) writeSignOffFile(deps.projectDir, row.session_id, asks.text)
  for (const { row: question, spec } of asks.change) storage.growThreadQuestionSpec(slug, question.id, JSON.stringify(spec))
  for (const question of asks.withdraw) storage.withdrawThreadQuestion(slug, question.id, now)
  for (const { id, spec } of asks.ask) {
    storage.askThreadQuestion({ id: `qst_${randomUUID().replace(/-/g, "").slice(0, 12)}`, slug, spec: JSON.stringify(spec), askedAtMs: now, handle: id })
  }
  if (JSON.stringify(nextSteps) !== JSON.stringify(list.steps)) storage.putHumanSteps(slug, now, nextSteps)
  storage.setSignOffRest(slug, JSON.stringify(rest))
  storage.resetParkBumps(slug)
  const doneRow = storage.getThreadDone(slug)
  if (rest.kind === "done") {
    // A wake with nothing new leaves a completion that still stands as it was, with the time it was given.
    if (!quiet || !registeredDoneFence(doneRow, doneEndsAt(tele))) {
      storage.markThreadDone(slug, signOffDoneBody(asks.text, reply), now, deps.archiving(slug))
    }
  } else if (doneRow) storage.clearThreadDone(slug)

  // ANOTHER THREAD'S MESSAGE WAS THE WHOLE TURN, and nothing in it is for the human: it rests as a prose reply to
  // that thread does (board peerReplyRest), instead of putting an old sign-off in front of them again.
  const toAnotherThread = quiet && rest.kind !== "waiting" && tele?.peerTurn === true
  const settled = asks.settled.length > 0 ? `Taken out of the sign-off, because the human has settled it: ${asks.settled.map((id) => `\`${id}\``).join(", ")}.\n\n` : ""
  return {
    output: settled + signedOffOutput({ rev: storage.signOffVersion(slug)?.rev ?? 0, saved, ...(saved ? { note } : {}), reply, fence: toAnotherThread ? "" : signOffFence(rest, said) }, endsHere ? undefined : closeOn(saved, tele?.humanInTurn === true && !reply)),
  }
}
