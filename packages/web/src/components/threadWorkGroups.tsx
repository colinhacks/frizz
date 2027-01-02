import { useMemo } from "react"
import { isDirectSubAgent, type ThreadView } from "@frizz/shared"
import { useChildThreads, useMissingChildThreads, type ChatMessage } from "../hooks.ts"
import { useChildOpDismisser } from "../lib/dismissChildOp.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { shellWatched, threadOps, type ThreadOps } from "../lib/threadOps.ts"
import { transcriptBackgroundShells } from "../lib/transcriptShells.ts"
import { AgentRow, BgShellRow, ChildThreadRow, childThreadRowView, CommandWatchRow, GithubWatchRow, MissingChildThreadRow, TimerRow, type WaitGroup } from "./AwaitingBackgroundCard.tsx"

export type WorkKind = Exclude<keyof ThreadOps, "todos" | "files" | "links">
export type WorkGroup = WaitGroup & { kind: WorkKind }

/** WHAT A THREAD HAS RUNNING OR IS WAITING ON, as groups of rows: the full-screen page's rail (FocusRail) and
 *  the phone's ⋯ sheet (MobileThreadActionsSheet WorkListView) draw these same groups, each at its own size. The
 *  human's to-dos and the saved files and links are neither, and each surface has a place of its own for them.
 *
 *  The rows are lib/threadOps', by the rules the counts over the prompt box follow. A new kind there fails the
 *  typecheck here until it has a group, so neither surface can be left without it.
 *
 *  A STALE child — quiet past its window — and a STALE shell — a process the OS confirmed gone — stay listed,
 *  and their rows say so (AgentRow, BgShellRow), with the strip's clear × under its gate. A shell a watch
 *  names says so in its tooltip, as the strip's row does (shellWatched).
 *
 *  `messages` are the transcript's, whose Codex background execs the board reports none of
 *  (lib/transcriptShells).
 *
 *  `descendants`: list every sub-agent, as the panel over a prompt box does, rather than the thread's own. The
 *  rail's table draws no tree, so it keeps one level. A RESTED child is one whose own run ended while
 *  sub-agents it dispatched are still working (the server emits it only while that fan-out runs, tailer
 *  anchorRoots), so there it stands for its branch. */
export function useThreadWorkGroups(thread: ThreadView, messages: readonly ChatMessage[] | undefined, { descendants = false } = {}): WorkGroup[] {
  const now = useNowMs()
  const childOpDismisser = useChildOpDismisser()
  const transcriptShells = useMemo(() => transcriptBackgroundShells(messages ?? []), [messages])
  // The thread's CHILD THREADS, the same list its rail rows and the counts over its prompt box draw.
  const childThreads = useChildThreads(thread.id)
  const missingChildren = useMissingChildThreads(thread.id)
  const ops = threadOps(thread, transcriptShells, childThreads)
  const agents = descendants ? ops.agents : ops.agents.filter(isDirectSubAgent)
  const isWatched = shellWatched(thread)
  // Most alive first, the order of the counts over a prompt box (lib/queueOpsCounts).
  const groups = {
    agents: { head: "Sub-agents", rows: agents.map((a, i) => <AgentRow key={a.id ?? `agent-${i}`} agent={a} slug={thread.id} now={now} onDismiss={childOpDismisser(thread.id, a)} />) },
    children: { head: "Child threads", rows: [
      ...ops.children.map((c) => <ChildThreadRow key={c.id} {...childThreadRowView(c)} now={now} />),
      ...Array.from({ length: missingChildren }, (_, i) => <MissingChildThreadRow key={`missing-${i}`} index={i} />),
    ] },
    shells: { head: "Background shells", rows: ops.shells.map((s, i) => <BgShellRow key={s.id ?? s.launchId ?? `shell-${i}`} shell={s} slug={thread.id} now={now} onDismiss={childOpDismisser(thread.id, s, "SHELL")} watched={isWatched(s)} />) },
    prs: { head: "Pull requests", rows: ops.prs.map((w) => <GithubWatchRow key={w.id} watch={w} />) },
    issues: { head: "Issues", rows: ops.issues.map((w) => <GithubWatchRow key={w.id} watch={w} />) },
    runs: { head: "Workflow runs", rows: ops.runs.map((w) => <GithubWatchRow key={w.id} watch={w} />) },
    commands: { head: "Monitors", rows: ops.commands.map((w) => <CommandWatchRow key={w.id} watch={w} slug={thread.id} now={now} />) },
    timers: { head: "Timers", rows: ops.timers.map((w) => <TimerRow key={w.id} watch={w} slug={thread.id} now={now} />) },
  } satisfies Record<WorkKind, WaitGroup>
  return (Object.keys(groups) as WorkKind[]).map((kind) => ({ kind, ...groups[kind] })).filter((group) => group.rows.length > 0)
}
