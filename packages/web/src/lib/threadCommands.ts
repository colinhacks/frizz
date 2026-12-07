import type { ThreadSkill } from "@frizz/shared"

// FRIZZ'S OWN SLASH COMMANDS in a Claude thread's prompt box (2026-12-04, colinhacks/frizz#216). Each sends
// what follows it once, somewhere other than this thread's turn: `/fork` to a new thread that starts as a copy
// of this conversation (server router.ts forkThread), `/btw` as a side question about it that the thread never
// sees (server aside.ts). The maintainer asked for exactly these two after a menu row for each: "I almost just
// want it to be a slash command", and "a side can be its own btw slash command". The thread's header Fork button
// starts `/fork ` in an empty box (ThreadComposerBox).

export type ThreadCommandName = "fork" | "btw"

/** `/fork …` or `/btw …`, and the words after it; null for anything else, `/forked` included. */
export function parseThreadCommand(text: string): { name: ThreadCommandName; text: string } | null {
  const match = /^\/(fork|btw)(?:\s+([\s\S]*))?$/.exec(text.trim())
  return match ? { name: match[1] as ThreadCommandName, text: (match[2] ?? "").trim() } : null
}

/** The two at the top of the `/` typeahead, ahead of the harness's own list. */
export const THREAD_COMMANDS: readonly ThreadSkill[] = [
  { name: "fork", description: "Start a new thread from this conversation, with this as its first message", source: "builtin", argumentHint: "<message>" },
  { name: "btw", description: "Ask a side question this thread never sees", source: "builtin", argumentHint: "<question>" },
]

/** The harness's list with Frizz's own on top. One of the same name from the harness is left out: typed, the
 *  command is Frizz's, so the row that says otherwise would be wrong. */
export function withThreadCommands(skills: readonly ThreadSkill[]): ThreadSkill[] {
  return [...THREAD_COMMANDS, ...skills.filter((skill) => !THREAD_COMMANDS.some((own) => own.name === skill.name))]
}
