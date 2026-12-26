// THE CHAT OF A THREAD THAT KEEPS ONE SIGN-OFF (plans/sign-off-file.md, server sign-off-projection.ts). Its transcript
// holds the thread's `SIGNOFF.md` as one message, and that message is what the human came to read: what is true now,
// and what is wanted of them. So the chat stands behind ONE line over it, and what stays in view beside the sign-off
// is only what it cannot say: the human's own last message, what they were told since in the chat, and, while the
// thread runs, the work under way.
//
// It opens one way, into the whole chat with nothing folded in it. A thread with no file has no such line, and folds
// stretch by stretch as every other thread does (lib/stretchFolds).
//
// Pure index logic: ChatView turns it into rows, and keeps what the reader has on screen from folding under them.
import type { ChatMessage } from "../hooks.ts"
import { diffLines } from "./diff/diff.ts"
import { isHumanInteraction, isHumanTurn } from "./messagePresentation.ts"

export type SignOffChatMsg = Pick<ChatMessage, "role"> & Partial<Pick<ChatMessage, "text" | "displayText" | "kind" | "boundary" | "signOff" | "signOffFile" | "signOffSave" | "humanInteraction" | "queued" | "wake" | "peerFrom" | "agentInstruction" | "sessionPeer" | "providerError">> & { tools?: readonly unknown[] }

export interface SignOffChat {
  /** The sign-off itself. */
  file: number
  /** The human's newest message or answers, or -1. */
  human: number
  /** What the closed chat draws, the sign-off included. Everything else is behind the line. */
  kept: ReadonlySet<number>
  /** What a turn FRIZZ started drew after the human last wrote. It folds the moment the turn is over, though the
   *  reader watched it: the sign-off they are reading then stays where it is. */
  wakes: ReadonlySet<number>
  /** The rounds and tool calls behind the line, the turn under way left out so the line does not tick. */
  rounds: number
  calls: number
}

/** The one line's fold key. It is the same for the thread's whole life, so an opened chat stays open. */
export const SIGN_OFF_CHAT_FOLD = "fold:chat"

const lastWhere = <T>(list: readonly T[], test: (item: T) => boolean): number => {
  for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) return i
  return -1
}
/** A message the human typed, or their answers: what they said, not what they pressed. */
const typed = (m: SignOffChatMsg) => isHumanTurn(m) && !isHumanInteraction(m)
/** A turn started here: something reached the agent and it began to work. */
const opensTurn = (m: SignOffChatMsg) => (m.role === "user" && !m.kind && !m.queued) || m.boundary === "wake"

/** What one save did to the file, as the lines it took out and put in, a blank line where something between two
 *  changes stands as it was. */
export function signOffDiff(before: string, after: string): string {
  const a = before.trimEnd() ? before.trimEnd().split("\n") : []
  const b = after.trimEnd() ? after.trimEnd().split("\n") : []
  const out: string[] = []
  let stood = false
  for (const { type, a: from, b: to } of diffLines(a, b)) {
    const line = type === "del" ? a[from!]! : b[to!]!
    if (type === "eq") stood = true
    else if (line.trim()) {
      if (stood && out.length > 0) out.push("")
      stood = false
      out.push(`${type === "del" ? "-" : "+"}${line}`)
    }
  }
  return out.join("\n")
}

/** Undefined on a thread with no sign-off file, whose chat is an ordinary one. */
export function signOffChat(messages: readonly SignOffChatMsg[], opts: { running: boolean }): SignOffChat | undefined {
  const file = lastWhere(messages, (m) => m.signOffFile !== undefined)
  if (file < 0) return undefined
  const human = lastWhere(messages, typed)
  const lastRest = lastWhere(messages, (m) => m.boundary === "rest")
  const kept = new Set<number>([file])
  const keepFrom = (from: number) => {
    for (let i = from; i < messages.length; i++) if (messages[i].signOffSave === undefined) kept.add(i)
  }

  if (human >= 0) {
    kept.add(human)
    // …and the ones just before it that nothing has answered: a steer sent while the first was being worked on.
    for (let i = human - 1; i >= 0 && messages[i].signOff !== true && messages[i].boundary !== "rest"; i--) {
      if (typed(messages[i])) kept.add(i)
    }
  }
  let answered = false
  for (let i = human + 1; i < messages.length; i++) {
    if (i === file || messages[i].signOff !== true) continue
    kept.add(i)
    answered = true
  }
  // Nothing has answered them since the sign-off was written, so the work on it is what there is to read.
  if (human > file && !answered) keepFrom(human)
  // The turn under way.
  const live = opts.running ? Math.max(lastRest, file, human) + 1 : messages.length
  keepFrom(live)
  // A harness that marks no rests has no word for the message a turn ended on either: the last thing it said.
  if (!opts.running && lastRest < 0 && !answered) {
    const spoke = lastWhere(messages, (m) => m.role === "assistant" && !m.kind && (m.text ?? "").trim() !== "")
    if (spoke > Math.max(file, human)) kept.add(spoke)
  }
  // Why the thread stopped, and what the human last did with it.
  for (let i = file + 1; i < messages.length; i++) if (messages[i].providerError && i > human) kept.add(i)
  const pressed = lastWhere(messages, isHumanInteraction)
  if (pressed > Math.max(file, human)) kept.add(pressed)
  // A send the transcript has not echoed yet, drawn in its place already.
  for (const [i, m] of messages.entries()) if (m.queued) kept.add(i)

  const wakes = new Set<number>()
  let byFrizz = false
  let rounds = 0
  let calls = 0
  let opened = false
  for (const [i, m] of messages.entries()) {
    if (typed(m)) byFrizz = false
    else if (opensTurn(m)) byFrizz = true
    if (byFrizz && i > human && i !== file) wakes.add(i)
    if (i >= live) continue
    // Two wakes delivered together are one round.
    if (opensTurn(m)) {
      if (!opened) rounds++
      opened = true
    } else if (m.boundary !== "rest" && m.signOffSave === undefined) opened = false
    calls += m.tools?.length ?? 0
  }
  return { file, human, kept, wakes, rounds, calls }
}
