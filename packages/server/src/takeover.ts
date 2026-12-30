// `frizzctl takeover`: the words the taking-over worker reads back (router takeoverThread does the act).
//
// Kept apart from the router so the reply is testable without a server: it is the whole of what the new
// worker is told about the thread it now continues, so what it names must match what was moved.
import type { LimitFault } from "./backend/types.ts"
import { harnessName, questionRenameText } from "./handoff-digest.ts"
import type { TakeoverMoves } from "./storage.ts"

/** One line on how the source stopped, for the digest's head and the reply, or undefined when it did
 *  not stop on a limit Frizz recorded. */
export function limitStopLine(fault: LimitFault | undefined): string | undefined {
  if (!fault) return undefined
  const which = fault.window === "session" ? "its five-hour usage limit"
    : fault.window === "weekly" ? "its weekly usage limit"
    : fault.window === "plan" ? "an account whose plan has ended"
    : fault.window === "model" ? `its ${fault.model ?? "model"} usage limit`
    : "a usage limit"
  const at = Number.isFinite(Date.parse(fault.at)) ? ` at ${new Date(fault.at).toISOString().slice(0, 16).replace("T", " ")}Z` : ""
  const reset = fault.resetClock
    ? `, which resets at ${String(fault.resetClock.hour).padStart(2, "0")}:${String(fault.resetClock.minute).padStart(2, "0")} (${fault.resetClock.timeZone})`
    : ""
  return `It stopped on ${which}${at}${reset}.`
}

export interface TakeoverOrientationInput {
  source: { slug: string; title: string; backend: string; model?: string | null; scratchDir?: string }
  /** The caller's own harness, to say the two may differ. */
  callerBackend: string
  handoffPath: string
  moves: TakeoverMoves
  stopped?: string
  /** The caller keeps a `SIGNOFF.md`, where its questions are asked (plans/sign-off-file.md). */
  keepsSignOff?: boolean
  /** …and it now starts from the source's own. */
  signOffCarried?: boolean
}

function list(ids: readonly string[]): string {
  return ids.map((id) => `\`${id}\``).join(", ")
}

export function takeoverOrientation(input: TakeoverOrientationInput): string {
  const { source, moves } = input
  const model = source.model ? `, ${source.model}` : ""
  const owned: string[] = []
  if (input.signOffCarried) owned.push("- **Its sign-off**, which is your `SIGNOFF.md` now. The human reads it as yours, so correct what is no longer true.")
  if (moves.worktrees.length) {
    owned.push(`- **Worktrees**, now registered to you: ${moves.worktrees.map((w) => `\`${w.path}\``).join(", ")}. Its changes are there, committed or not.`)
  }
  if (moves.prWatches.length) owned.push(`- **PR, issue and run watches**: ${list(moves.prWatches)}. Their wakes come to you now.`)
  if (moves.commandWatches.length) owned.push(`- **Monitors and checks**: ${list(moves.commandWatches)}.`)
  if (moves.boardWatches?.length) owned.push(`- **Board watches**: ${list(moves.boardWatches)}. Their wakes come to you now.`)
  if (moves.threadWatches?.length) owned.push(`- **Thread watches**: ${list(moves.threadWatches)}. Their wakes come to you now.`)
  if (moves.asksOwed?.length) owned.push(`- **Questions other threads asked it**, which you now owe an answer before you rest: ${list(moves.asksOwed)}. \`frizzctl activity\` prints each one, and \`frizzctl reply <id>\` answers it.`)
  if (moves.asksOut?.length) owned.push(`- **Questions it asked other threads**: ${list(moves.asksOut)}. Their answers come to you now.`)
  if (moves.timers.length) owned.push(`- **Timers**: ${list(moves.timers)}. Each prompt was written by the old worker to itself; read it as a note from it.`)
  if (moves.questions.length) {
    owned.push(`- **Open questions** to the human: ${list(moves.questions.map((q) => q.name ?? q.id))}. The answer comes to you.${input.keepsSignOff && !input.signOffCarried ? " Write each one into your sign-off under the same id: that is where the human answers it." : ""}`)
  }
  if (moves.renamedQuestions.length) {
    owned.push(`- **New ids**: you had used some of its question ids yourself, so ${moves.renamedQuestions.map(questionRenameText).join("; ")}.`)
  }
  if (moves.answers.length) owned.push(`- **Answers the human gave it** that it never read: ${list(moves.answers)}. Frizz delivers them to you next.`)
  if (moves.goal) owned.push("- **Its goal**, the text Frizz re-sends: `frizzctl goal get` reads it back.")
  if (moves.children.length) owned.push(`- **Child threads**, which now report to you: ${list(moves.children)}.`)
  if (moves.links.length) {
    const relabeled = moves.relabeledLinks.map((l) => `\`${l.id}\` as «${l.label}»`)
    owned.push(`- **Saved links and files**: ${list(moves.links)}.` + (relabeled.length ? ` You had saved others under the same name, so ${relabeled.join(", ")}.` : ""))
  }
  const lines = [
    `You have taken over «${source.title}» (\`${source.slug}\`), which ran on ${harnessName(source.backend)}${model}.` +
      (input.stopped ? ` ${input.stopped}` : "") +
      " It is marked done now, with a link to this thread, and nothing will resume it.",
    "",
    `Read the handoff first: \`${input.handoffPath}\`. Frizz built it from that thread's transcript without a model: what the human and the agent wrote, each tool call as one line, and the tool output of its last turn, where it stopped. ` +
      "Then read the checkout itself (`git status`, `git diff`): you share it, so its uncommitted work is already here, and the files are the truth where the handoff only says what was done to them.",
    "",
    owned.length ? "Moved to you, so it wakes you instead:" : "It had nothing registered to move to you.",
    ...owned,
    ...(moves.leftParent ? [`- **You are no longer a child thread** of \`${moves.leftParent}\`. You report to the human now: your rests go to their queue, and a decision you need is a \`\`\`question ${input.keepsSignOff ? "block in your sign-off" : "fence"}.`] : []),
    ...(moves.goalKept ? ["- Its goal stayed on it, because you already have one of your own."] : []),
    "",
    ...(moves.title ? [`This thread goes by its title now, «${source.title}».`, ""] : []),
    ...(moves.titleKept ? [`This thread keeps its own title, because the human named or pinned it, so it does not take «${source.title}».`, ""] : []),
    ...(source.scratchDir ? [`Its scratch directory stays where it was, and you can read it: \`${source.scratchDir}/\`. Write your own notes in yours.`] : []),
    `Background shells and sub-agents ran inside its own runtime and did not come with it. Skills, MCP servers and sandbox rules on ${harnessName(input.callerBackend)} may differ from what it had.`,
    "`frizzctl activity` lists everything you now have out. Carry on with the work from where it stopped.",
  ]
  return lines.join("\n")
}
