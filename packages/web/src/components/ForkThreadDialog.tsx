// FORK A THREAD (2026-12-04): the dialog behind the header's Fork button. It starts a NEW thread whose
// Claude session is a copy of this one's conversation, cut after a finished turn (router.ts forkThread).
// The original keeps running untouched; the fork inherits none of its watches, questions or shells.
//
// What it asks: where to cut (every finished turn on the page, newest first, plus "rewrite" points that
// cut before a sent message and put its words in the box), the fork's first message, and whether to ask
// the fork for a worktree of its own. Both threads share the checkout, and Frizz makes no worktree itself:
// the checkbox only adds that request to the message. Pending comments on the kept part of the
// conversation ride in the first message, like a send carries them, and leave this thread.
import { useEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useSnapshot } from "valtio"
import { Loader2 } from "lucide-react"
import type { ThreadView, TranscriptMessage } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { showToast, store } from "../store.ts"
import { Dialog } from "./ui/Dialog.tsx"
import { Select } from "./ui/Select.tsx"
import { Switch } from "./ui/Switch.tsx"
import { draftKey, draftStore, useProjectDir } from "../lib/drafts.ts"
import { boxKey, isForcedSendChord } from "../lib/composerKeyboard.ts"
import { buildMessageWithComments, parseStoredComments, serializeStoredComments, type TranscriptComment } from "../lib/transcriptComments.ts"
import { openStartedThread, screenNow } from "../lib/openStartedThread.ts"
import { useThreadSnapshot } from "../hooks.ts"
import { ProjectScope } from "../lib/projectScope.tsx"
import { keyProject } from "../lib/threadKey.ts"
import { OPAQUE_PORTAL_SURFACE_ABOVE_DIALOG_Z } from "../lib/overlaySurface.ts"

/** Open the Fork dialog for a thread, from any surface (the header, the phone's actions sheet). */
export function openForkDialog(slug: string, prompt?: string, at?: string): void {
  store.forkDialogPrompt = prompt ?? null
  store.forkDialogAt = at ?? null
  store.forkDialogFor = slug
}

/** The one Fork dialog, hosted by the page (PageHosts) so a sheet that closes as it opens cannot take it along. */
export function ForkDialogHost() {
  const { forkDialogFor: slug, forkDialogPrompt, forkDialogAt } = useSnapshot(store)
  const thread = useThreadSnapshot(slug)
  if (!slug || !thread) return null
  // In the thread's project (AsideHost.tsx says why): the comments a fork carries are that project's.
  return (
    <ProjectScope project={keyProject(slug)}>
      <ForkThreadDialog key={slug} thread={thread} initialPrompt={forkDialogPrompt ?? ""} initialAt={forkDialogAt ?? undefined} onClose={() => { store.forkDialogFor = null; store.forkDialogPrompt = null; store.forkDialogAt = null }} />
    </ProjectScope>
  )
}

/** One place the fork can start from: after a finished turn, or before a sent message to rewrite it. */
export interface ForkPoint {
  /** The rest divider the fork is cut after (its sourceId). */
  at: string
  /** Which point it is ("After turn 12", "Rewrite message 13"). */
  label: string
  /** The words the cut keeps last, or the message being rewritten. */
  excerpt: string
  /** A rewrite puts the sent message's words in the box. */
  rewrite?: string
}

const firstLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 140)

/** A picker row: the point, then the start of its words. A long thread lists a hundred or more points,
 *  and "After turn 37" alone says nothing about which turn that was (stress test, 2026-12-04). */
export function forkPointOption(p: ForkPoint): string {
  return p.excerpt ? `${p.label} · ${p.excerpt.length > 60 ? `${p.excerpt.slice(0, 60).trimEnd()}…` : p.excerpt}` : p.label
}

/**
 * Every place this page of the transcript can be forked from, newest first: after each finished turn (its
 * rest divider), and before each sent message that follows one, to rewrite that message in the fork.
 */
export function forkPoints(messages: readonly TranscriptMessage[]): ForkPoint[] {
  const out: ForkPoint[] = []
  let lastRest: string | undefined
  let lastWords = ""
  let turn = 0
  for (const m of messages) {
    if (m.sourceId?.endsWith("#rest")) {
      turn++
      lastRest = m.sourceId
      out.push({ at: m.sourceId, label: `After turn ${turn}`, excerpt: lastWords })
      continue
    }
    if (m.role === "assistant" && m.text?.trim()) lastWords = firstLine(m.text)
    if (m.role === "user" && lastRest && !m.queued) {
      const words = (m.displayText ?? m.text ?? "").trim()
      if (words) out.push({ at: lastRest, label: `Rewrite message ${turn + 1}`, excerpt: firstLine(words), rewrite: words })
    }
  }
  if (out.length) {
    const latest = out.filter((p) => !p.rewrite).at(-1)
    if (latest) latest.label += ", the latest"
  }
  return out.reverse()
}

/**
 * The picker's points with a turn chosen before the dialog opened (Fork from here) kept in it. That turn
 * can be older than the page the picker reads, and swapping it for the latest one would hand the fork
 * conversation the aside never saw; the server resolves it by its own name (claudeTurnEnd).
 */
export function withChosenPoint(points: ForkPoint[], at: string | undefined): ForkPoint[] {
  if (!at || points.some((p) => p.at === at && !p.rewrite)) return points
  return [{ at, label: "The turn the aside read up to", excerpt: "" }, ...points]
}

/** The byte offset a transcript sourceId names (`claude:<id>:<offset>[#rest]`), for ordering within one file. */
function sourceOffset(sourceId: string): number {
  const bare = sourceId.replace(/#rest$/, "")
  return Number(bare.slice(bare.lastIndexOf(":") + 1))
}

const WORKTREE_ASK = "Work in a git worktree of your own under `.frizz/worktrees/`: the original thread is working in this checkout too."

export function ForkThreadDialog({ thread, initialPrompt = "", initialAt, onClose }: { thread: ThreadView; initialPrompt?: string; initialAt?: string; onClose: () => void }) {
  const page = useQuery({ queryKey: ["forkPoints", thread.id], queryFn: () => rpc.threadTranscript({ slug: thread.id }) })
  const points = useMemo(() => withChosenPoint(forkPoints(page.data?.messages ?? []), initialAt), [page.data, initialAt])
  // A turn chosen before the dialog opened (Fork from here: the turn the aside read up to), when this page
  // of the transcript has it; the latest turn otherwise.
  const [choice, setChoice] = useState<string | undefined>(initialAt ? `${initialAt}|` : undefined)
  const point = points.find((p) => `${p.at}|${p.rewrite ?? ""}` === choice) ?? points[0]
  const [prompt, setPrompt] = useState(initialPrompt)
  const [worktree, setWorktree] = useState(true)
  const field = useRef<HTMLTextAreaElement>(null)

  // A rewrite point puts the sent message in the box, to be edited; picking another point leaves alone
  // whatever has been typed since.
  const prefilled = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!point?.rewrite) return
    if (prompt === "" || prompt === prefilled.current) {
      setPrompt(point.rewrite)
      prefilled.current = point.rewrite
    }
  }, [point?.rewrite]) // eslint-disable-line react-hooks/exhaustive-deps

  const projectDir = useProjectDir()
  const commentsKey = draftKey.comments(projectDir, thread.id)
  const carried = useMemo((): TranscriptComment[] => {
    if (!point) return []
    const cut = sourceOffset(point.at)
    return parseStoredComments(draftStore.get(commentsKey)).filter((c) => sourceOffset(c.sourceId) <= cut)
  }, [point, commentsKey])

  const fork = useMutation({
    // The comments the prompt carries travel with the call: the picker can move while it is in flight,
    // and only what was sent is cleared.
    mutationFn: (input: { at: string; prompt: string; carriedIds: string[] }) => rpc.forkThread({ slug: thread.id, at: input.at, prompt: input.prompt }),
    onMutate: () => ({ screen: screenNow() }),
    onSuccess: (res, input, context) => {
      if (input.carriedIds.length) {
        const ids = new Set(input.carriedIds)
        draftStore.set(commentsKey, serializeStoredComments(parseStoredComments(draftStore.get(commentsKey)).filter((c) => !ids.has(c.id))))
      }
      onClose()
      if (context && openStartedThread(res.slug, context.screen)) store.toast = null
      else showToast("Fork started", { link: { label: "Open fork", slug: res.slug } })
    },
    onError: (e) => showToast(`Fork failed: ${(e as Error).message.slice(0, 100)}`),
  })

  const words = prompt.trim()
  const submit = () => {
    if (!point || !words || fork.isPending) return
    const body = buildMessageWithComments(worktree ? `${words}\n\n${WORKTREE_ASK}` : words, carried)
    fork.mutate({ at: point.at, prompt: body, carriedIds: carried.map((c) => c.id) })
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !fork.isPending) onClose() }}
      title="Fork this thread"
      className="w-[520px] max-w-[92vw] max-h-[82vh]"
      onOpenAutoFocus={(event) => { event.preventDefault(); field.current?.focus() }}
      footer={
        <button
          type="button"
          data-dialog-default
          disabled={!point || !words || fork.isPending}
          onClick={submit}
          className="flex items-center justify-center gap-1.5 rounded-md bg-accent-fill px-3 py-1.5 text-[12.5px] font-medium text-on-accent outline-none hover:brightness-110 focus-visible:ring-1 focus-visible:ring-focus-accent-60 disabled:opacity-50 phone:min-h-[44px] phone:flex-1 phone:text-[15px]"
        >
          {fork.isPending && <Loader2 size={12} className="animate-spin" />}
          Fork thread
        </button>
      }
    >
      <div className="flex flex-col gap-4 p-4 text-[12.5px] phone:text-[14px]">
        <p className="m-0 leading-relaxed text-muted">
          A new thread that starts from this conversation. This one keeps going, untouched, and keeps its watches, questions and shells.
        </p>
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-medium text-muted-75">Start from</span>
          {page.isPending ? (
            <span className="flex items-center gap-1.5 text-muted"><Loader2 size={12} className="animate-spin" /> Reading the conversation…</span>
          ) : point ? (
            <>
              <Select
                variant="bordered"
                ariaLabel="Start the fork from"
                menuZClass={OPAQUE_PORTAL_SURFACE_ABOVE_DIALOG_Z}
                value={`${point.at}|${point.rewrite ?? ""}`}
                onValueChange={setChoice}
                options={points.map((p) => ({ value: `${p.at}|${p.rewrite ?? ""}`, label: forkPointOption(p), title: p.excerpt }))}
              />
              {point.excerpt ? <p className="m-0 line-clamp-2 border-l-2 border-border-strong pl-2 text-[12px] leading-snug text-muted">{point.excerpt}</p> : null}
            </>
          ) : (
            <span className="text-muted">This thread has no finished turn to fork from yet.</span>
          )}
        </div>
        <label className="flex flex-col gap-1.5">
          <span className="text-[11px] font-medium text-muted-75">First message to the fork</span>
          <textarea
            data-1p-ignore
            ref={field}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => { if (isForcedSendChord(boxKey(e))) { e.preventDefault(); submit() } }}
            rows={4}
            placeholder="What should the fork do differently?"
            className="w-full resize-y rounded-md border border-border-strong bg-bg px-2.5 py-2 text-fg outline-none placeholder:text-muted-60 focus:border-focus-ink-60"
          />
        </label>
        <div className="flex items-start gap-2.5">
          <Switch checked={worktree} onChange={setWorktree} label="Ask the fork to work in its own git worktree" />
          <div className="leading-snug">
            <div className="text-fg">Ask the fork to work in its own git worktree</div>
            <div className="text-[11.5px] text-muted phone:text-[13px]">Both threads start in the same checkout. Frizz makes no worktree itself.</div>
          </div>
        </div>
        {carried.length ? (
          <p className="m-0 text-[11.5px] text-muted phone:text-[13px]">
            Your {carried.length} pending comment{carried.length === 1 ? "" : "s"} on this part of the conversation go{carried.length === 1 ? "es" : ""} with the first message.
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}
