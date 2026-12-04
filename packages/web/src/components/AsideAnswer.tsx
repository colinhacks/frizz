// ASK ASIDE'S ANSWER (2026-12-04): a panel over the thread's prompt box, where the question was sent from
// (the Send menu's "Ask aside", and holding Send on a phone). The server answers it from a read-only,
// unsaved copy of the thread's conversation up to its last finished turn (server aside.ts), and this panel
// polls the run until it ends, the answer filling in as it is written. Nothing reaches the thread unless
// the human takes the answer: Add to prompt puts the question and answer into the draft.
//
// It stays up while the human reads the thread, types or scrolls (a click elsewhere does not close it), and
// goes on Escape, its ×, or Add to prompt. Its Radix root and anchor are the prompt box's
// (ThreadComposerBox), so this is only the panel. It renders Markdown, so it is part of the thread-surfaces
// chunk (threadSurfaces.ts), loaded through lazySurfaces.tsx the first time an aside is asked.
import { useQuery } from "@tanstack/react-query"
import { Loader2, X } from "lucide-react"
import type { AsideStatus } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { PopoverContent } from "./ui/Popover.tsx"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { parseSentComments } from "../lib/transcriptComments.ts"

/** The question and answer as one block of text, for the prompt box. */
export function asideTranscript(question: string, answer: string): string {
  return `Asked aside: ${question.trim()}\n\n${answer.trim()}`
}

/** The question as the panel's heading: the typed words, or, for a question that was only comments, theirs. */
export function asideHeading(question: string): string {
  const sent = parseSentComments(question)
  if (!sent) return question.trim()
  return sent.note.trim() || sent.items.map((item) => item.text.trim()).join(" · ")
}

const POLL_MS = 1000
const unfinished = (status: AsideStatus | undefined) => status === "waiting" || status === "running"

export function AsideAnswer({ slug, question, id, onAdd, onClose }: {
  slug: string
  question: string
  /** The aside, once the server has taken it. */
  id?: string
  /** Add to prompt: the question and answer as one block, for the draft. */
  onAdd: (text: string) => void
  onClose: () => void
}) {
  const run = useQuery({
    queryKey: ["asideRun", id],
    queryFn: () => rpc.asideRun({ slug, id: id! }),
    enabled: id !== undefined,
    refetchInterval: (q) => (q.state.data && !unfinished(q.state.data.status) ? false : POLL_MS),
    retry: false,
  })
  const shown = run.data
  const answer = shown?.answer ?? ""
  const answerHtml = useMarkdownHtml(answer)
  const status = shown?.status
  const step = shown?.steps.at(-1)

  const line = run.isError
    ? { failed: true, text: (run.error as Error).message || "This aside is no longer available. Ask again." }
    : !shown
      ? { text: "Starting…" }
      : status === "waiting"
        ? { text: shown.ahead ? `${shown.ahead} ahead in queue…` : "Queued…" }
        : status === "running"
          ? { text: answer ? "Answering…" : step ?? "Reading thread…" }
          : status === "failed"
            ? { failed: true, text: shown.error ?? "Couldn't answer." }
            : null

  return (
    <PopoverContent
      side="top"
      align="end"
      sideOffset={6}
      data-aside-answer=""
      // The prompt box keeps the caret: the human may go on typing while the answer comes.
      onOpenAutoFocus={(event) => event.preventDefault()}
      onCloseAutoFocus={(event) => event.preventDefault()}
      // A click on the thread, or in the prompt box, is reading or writing, not dismissing.
      onInteractOutside={(event) => event.preventDefault()}
      // No panel spans the box it opens from (lib/overlaySurface.ts panelWidthOn): 70% of it, between 320px
      // and 560px, and never wider than the box. As tall as the room above the box allows, up to 60% of the
      // window, and the answer scrolls inside.
      style={{
        width: "min(560px, max(320px, calc(var(--radix-popover-trigger-width) * 0.7)), var(--radix-popover-trigger-width))",
        maxHeight: "min(60vh, var(--radix-popover-content-available-height))",
      }}
      className="flex min-h-0 flex-col text-[12.5px] phone:text-[14px]"
    >
      <div className="flex shrink-0 items-start gap-2 border-b border-border py-2.5 pl-3 pr-1.5">
        <p className="m-0 line-clamp-2 min-w-0 flex-1 font-medium leading-snug text-fg" data-aside-question="">{asideHeading(question)}</p>
        {/* Centered on the question's FIRST line (its 1.375em line box), however many lines it takes: the
            negative margins hand back what the target is taller than the line. Its ink then sits on that line's
            cap band within 0.25px at 12.5px and 14px (sans, a real 2x screen, 2026-12-04). */}
        <button
          type="button"
          aria-label="Close"
          data-aside-close=""
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClose}
          className="my-[calc((1.375em_-_24px)/2)] flex size-6 shrink-0 items-center justify-center rounded-md text-muted outline-none hover:bg-panel-2 hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60 phone:my-[calc((1.375em_-_36px)/2)] phone:size-[36px]"
        >
          <X size={14} strokeWidth={2.2} aria-hidden />
        </button>
      </div>
      {/* Keyed on the aside, so the next one asked opens at its top. */}
      <div key={id ?? question} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2.5">
        {answer ? <LinkedHtml className="md-body" html={answerHtml} /> : null}
        {line ? (
          line.failed
            ? <p className="m-0 text-danger" data-aside-error="">{line.text}</p>
            : (
              // The spinner's ink on the words' cap band in any font and size: a 1em box on the baseline, moved down
              // by half an em less half a cap height; within 0.25px at 12.5px and 14px (sans, a real 2x screen).
              <span className={`flex min-w-0 items-baseline gap-1.5 text-muted ${answer ? "mt-2" : ""}`} data-aside-status="">
                <span aria-hidden className="relative block size-[1em] shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)]">
                  <Loader2 className="absolute inset-0 size-full animate-spin" />
                </span>
                <span className="truncate">{line.text}</span>
              </span>
            )
        ) : null}
      </div>
      {status === "done" && answer ? (
        <div className="flex shrink-0 justify-end border-t border-border px-2 py-2">
          <button
            type="button"
            data-aside-add=""
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onAdd(asideTranscript(question, answer))}
            className="rounded-md bg-fg px-2.5 py-1 text-[12px] font-medium text-bg outline-none hover:bg-fg/90 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-elevated phone:min-h-[40px] phone:px-4 phone:text-[14px]"
          >
            Add to prompt
          </button>
        </div>
      ) : null}
    </PopoverContent>
  )
}
