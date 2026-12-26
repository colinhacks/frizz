// THE ROWS OF A THREAD THAT KEEPS ONE SIGN-OFF (lib/signOffFile, plans/sign-off-file.md): the line its chat stands
// behind, the rule the sign-off starts under, each save's own line in the opened chat, and the human's steps where
// the file writes them. Everything else in the chat and in the file is drawn as in any other thread.
import { memo, useContext, useId, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { FileText } from "lucide-react"
import type { SignOffStep } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { ThreadSlugContext } from "../lib/threadContexts.ts"
import { signOffDiff } from "../lib/signOffFile.ts"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { stepsCardHead } from "./AwaitingBackgroundCard.tsx"
import { StepsList, useStepsList } from "./AwaitingSteps.tsx"
import { FoldGlyph } from "./FoldGlyph.tsx"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { TranscriptCard } from "./TranscriptCard.tsx"
import { Fold } from "./ui/Fold.tsx"
import { DividerChevron, DividerHint, WAKE_DIVIDER_IDENT, WAKE_DIVIDER_WIDE_ONLY, WakeDivider } from "./WakeDivider.tsx"

/** The one line over the sign-off. It opens the whole chat and is gone (maintainer 2026-12-23: no way back). `more`:
 *  the chat reaches back past what this page has loaded, so the counts are of the newer part. */
export const ChatFoldLine = memo(function ChatFoldLine({ foldKey, rounds, calls, more, onExpand }: { foldKey: string; rounds: number; calls: number; more: boolean; onExpand: (key: string) => void }) {
  const counts = ([["round", rounds], ["tool call", calls]] as const)
    .filter(([, n]) => n > 0)
    .map(([word, n]) => `${n}${more ? "+" : ""} ${word}${n === 1 && !more ? "" : "s"}`)
  return (
    <WakeDivider icon={FoldGlyph} marker="chat-fold" onClick={() => onExpand(foldKey)} ariaLabel="Show the chat">
      {counts.length === 0 ? <span className="shrink-0">Show the chat</span> : counts.map((count, i) => (
        <span key={count} className={`flex shrink-0 gap-1 tabular-nums ${i > 0 ? WAKE_DIVIDER_WIDE_ONLY : ""}`}>
          {i > 0 && <span aria-hidden="true" className="opacity-50">·</span>}
          {count}
        </span>
      ))}
      {counts.length > 0 && <DividerHint />}
    </WakeDivider>
  )
})

/** Where the chat ends and the sign-off starts. */
export const SignOffRule = () => <WakeDivider marker="sign-off" ariaLabel="Sign-off">Sign-off</WakeDivider>

/** ONE SAVE, as the worker's own line for what it changed. A chat read back months later says from these what
 *  happened when, and each opens to the lines it put in and took out. */
export function SignOffSaveLine({ rev, note, sourceId, at }: { rev: number; note: string; sourceId?: string; at?: string }) {
  const slug = useContext(ThreadSlugContext)
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  const said = note.trim() || "Updated the sign-off"
  return (
    <div data-frizz-msg={sourceId} className="flex flex-col">
      {/* The note is what this line is for, so a narrow row keeps it over the age: the rest just below has one. */}
      <WakeDivider icon={FileText} marker="sign-off-save" at={at} ageWideOnly trailing={<DividerChevron open={open} />} onClick={() => setOpen((v) => !v)} ariaExpanded={open} ariaControls={bodyId} ariaLabel={`${said}. ${open ? "Hide" : "Show"} what changed in the sign-off`}>
        {/* The worker's sentence, so in ordinary case and spacing, and whole once it is open. */}
        <span title={open ? undefined : said} className={`${WAKE_DIVIDER_IDENT} min-w-0 tracking-normal ${open ? "text-left" : "truncate"}`}>{said}</span>
      </WakeDivider>
      <Fold open={open} id={bodyId}>
        {slug && <SignOffChange slug={slug} rev={rev} read={open} />}
      </Fold>
    </div>
  )
}

function SignOffChange({ slug, rev, read }: { slug: string; rev: number; read: boolean }) {
  // A version never changes once it is saved.
  const change = useQuery({ queryKey: ["signOffVersion", slug, rev], queryFn: () => rpc.signOffVersion({ slug, rev }), enabled: read, staleTime: Infinity })
  const md = useMemo(() => {
    if (!change.data) return ""
    const diff = signOffDiff(change.data.before, change.data.after)
    // Fenced past any fence the file itself holds.
    const ticks = "`".repeat(Math.max(3, ...[...diff.matchAll(/`{3,}/g)].map(([run]) => run.length + 1)))
    return `${ticks}diff\n${diff}\n${ticks}`
  }, [change.data])
  const html = useMarkdownHtml(md)
  return (
    <div className="min-h-9 pt-2">
      {change.isError
        ? <p className="text-center text-[12px] leading-[18px] text-muted">This version could not be read</p>
        : html && <LinkedHtml className="md-body" html={html} />}
    </div>
  )
}

/** The steps standing together in the file, as the card a worker's steps draw in any other thread: the thread's one
 *  to-do list, so a tick here is a tick on it everywhere. */
export function SignOffSteps({ steps }: { steps: readonly SignOffStep[] }) {
  const state = useStepsList(steps)
  const { icon, kind, dimmed } = stepsCardHead(state.status)
  return (
    <TranscriptCard data-sign-off-steps data-steps-state={state.status} icon={icon} kind={kind} label={null} className={dimmed ? "opacity-60" : ""}>
      <StepsList steps={steps} state={state} />
    </TranscriptCard>
  )
}
