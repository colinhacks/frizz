// ASK ASIDE (2026-12-04): a question about a thread that must not change it. The server answers it from a
// read-only, unsaved copy of the thread's conversation up to its last finished turn (server aside.ts), and
// this dialog polls the run until it ends. Nothing reaches the thread unless the human takes the answer
// somewhere: into the prompt box as a draft (Send to thread), onto the passage it was asked about as a
// pending comment (Keep as comment), or into a fork that starts from the question (Fork from here). The
// thread's recent asides are kept in this browser (lib/asideHistory) and listed under the question box, so
// closing the dialog, even mid-answer, loses none.
//
// It opens from the header and the phone's actions sheet (a question about the whole thread) and from the
// comment selection bar beside Comment (a question about a passage, which the aside is shown quoted).
import { useEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useSnapshot } from "valtio"
import { ChevronLeft, Loader2 } from "lucide-react"
import type { ThreadView } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { showToast, store } from "../store.ts"
import { Dialog } from "./ui/Dialog.tsx"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { draftKey, draftStore, mergeIntoDraft, useDraft, useProjectDir, useThreadSessionId } from "../lib/drafts.ts"
import { keepAside, parseKeptAsides, type KeptAside } from "../lib/asideHistory.ts"
import { relativeAge } from "../lib/activityTime.ts"
import { parseStoredComments, serializeStoredComments } from "../lib/transcriptComments.ts"
import { useThreadSnapshot } from "../hooks.ts"
import { openForkDialog } from "./ForkThreadDialog.tsx"

/** Where an aside was asked from: the whole thread, or a passage of one message. */
export interface AsideRequest {
  slug: string
  /** The passage, with where it is, for an aside started from a selection. */
  passage?: { sourceId: string; start: number; end: number; quote: string }
}

/** Open Ask aside for a thread, or for a passage of it. */
export function openAside(request: AsideRequest): void {
  store.aside = request
}

/** The one Ask aside dialog, hosted by the page (PageHosts) like the Fork dialog. */
export function AsideHost() {
  const request = useSnapshot(store).aside as AsideRequest | null
  const thread = useThreadSnapshot(request?.slug)
  if (!request || !thread) return null
  const key = `${request.slug}:${request.passage?.sourceId ?? ""}:${request.passage?.start ?? ""}`
  return <AsideDialog key={key} thread={thread} passage={request.passage} onClose={() => { store.aside = null }} />
}

/** The question and answer as one block of text, for the prompt box or a comment. */
export function asideTranscript(question: string, answer: string): string {
  return `Asked aside: ${question.trim()}\n\n${answer.trim()}`
}

const POLL_MS = 1000

function AsideDialog({ thread, passage, onClose }: { thread: ThreadView; passage?: AsideRequest["passage"]; onClose: () => void }) {
  const [question, setQuestion] = useState("")
  const field = useRef<HTMLTextAreaElement>(null)
  const projectDir = useProjectDir()
  const sessionId = useThreadSessionId(thread.id)
  // This thread's asides, kept so closing the dialog loses none (lib/asideHistory). The dialog shows one of
  // them, or the question box with the rest listed under it.
  const historyKey = draftKey.asides(projectDir, thread.id)
  const [rawHistory] = useDraft(historyKey)
  const history = useMemo(() => parseKeptAsides(rawHistory), [rawHistory])
  const [shownId, setShownId] = useState<string | null>(null)
  const shown = history.find((a) => a.id === shownId) ?? null
  const keep = (aside: KeptAside) => draftStore.set(historyKey, JSON.stringify(keepAside(parseKeptAsides(draftStore.get(historyKey)), aside)))

  const ask = useMutation({
    mutationFn: (words: string) => rpc.askAside({ slug: thread.id, question: words, ...(passage ? { quote: passage.quote } : {}) }),
    onSuccess: (res, words) => {
      keep({ id: res.id, question: words, at: new Date().toISOString(), status: "running", ...(passage ? { passage } : {}) })
      setShownId(res.id)
      setQuestion("")
    },
    onError: (e) => showToast(`Ask aside failed: ${(e as Error).message.slice(0, 100)}`),
  })
  // A running aside is read from the server until it ends, and each reading is kept, so an aside closed
  // mid-answer reopens where it got to. The server keeps a run for an hour.
  const running = shown?.status === "running" ? shown : null
  const run = useQuery({
    queryKey: ["asideRun", running?.id],
    queryFn: () => rpc.asideRun({ id: running!.id }),
    enabled: Boolean(running),
    refetchInterval: (q) => (q.state.data && q.state.data.status !== "running" ? false : POLL_MS),
    retry: false,
  })
  useEffect(() => {
    if (!running) return
    if (run.data) keep({ ...running, status: run.data.status, answer: run.data.answer, steps: run.data.steps, ...(run.data.error ? { error: run.data.error } : {}) })
    else if (run.isError) keep({ ...running, status: running.answer ? "done" : "failed", ...(running.answer ? {} : { error: "This aside was lost when Frizz restarted. Ask it again." }) })
  }, [run.data, run.isError]) // eslint-disable-line react-hooks/exhaustive-deps

  const done = shown?.status === "done"
  const answerHtml = useMarkdownHtml(shown?.answer ?? "")

  const submit = () => {
    const words = question.trim()
    if (!words || ask.isPending) return
    ask.mutate(words)
  }

  const sendToThread = () => {
    if (!shown?.answer) return
    mergeIntoDraft(draftKey.followUp(projectDir, thread.id, sessionId), asideTranscript(shown.question, shown.answer))
    onClose()
    showToast("Added to the prompt box")
  }
  const keepAsComment = () => {
    if (!shown?.answer || !shown.passage) return
    const key = draftKey.comments(projectDir, thread.id)
    const id = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    draftStore.set(key, serializeStoredComments([...parseStoredComments(draftStore.get(key)), { id, ...shown.passage, text: asideTranscript(shown.question, shown.answer) }]))
    onClose()
    showToast("Kept as a comment")
  }
  const forkFromHere = () => {
    if (!shown) return
    onClose()
    openForkDialog(thread.id, shown.question)
  }

  const button = "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] font-medium outline-none disabled:opacity-50 phone:min-h-[44px] phone:flex-1 phone:text-[15px]"
  const primary = `${button} bg-accent-fill text-on-accent hover:brightness-110 focus-visible:ring-1 focus-visible:ring-focus-accent-60`
  const secondary = `${button} border border-border-strong text-fg/85 hover:bg-panel-2 focus-visible:ring-1 focus-visible:ring-focus-ink-60`
  const footer = !shown ? (
    <button type="button" data-dialog-default disabled={!question.trim() || ask.isPending} onClick={submit} className={primary}>
      {ask.isPending && <Loader2 size={12} className="animate-spin" />}
      Ask
    </button>
  ) : done ? (
    <>
      <button type="button" onClick={forkFromHere} className={secondary}>Fork from here</button>
      {shown.passage
        ? <button type="button" data-dialog-default onClick={keepAsComment} className={primary}>Keep as comment</button>
        : <button type="button" data-dialog-default onClick={sendToThread} className={primary}>Send to thread</button>}
    </>
  ) : null

  const quote = shown ? shown.passage?.quote : passage?.quote
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      title="Ask aside"
      className="w-[560px] max-w-[92vw] max-h-[82vh]"
      onOpenAutoFocus={(event) => { event.preventDefault(); field.current?.focus() }}
      footer={footer}
    >
      <div className="flex flex-col gap-3 p-4 text-[12.5px] phone:text-[14px]" data-aside-dialog="">
        {shown ? (
          <button type="button" onClick={() => setShownId(null)} className="flex items-center gap-1 self-start rounded-sm text-muted outline-none hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60" data-aside-back="">
            <ChevronLeft size={14} aria-hidden />
            Ask something else
          </button>
        ) : (
          <p className="m-0 leading-relaxed text-muted">
            Answered from this conversation up to its last finished turn. It can read the checkout but not change it, and nothing is added to the thread.
          </p>
        )}
        {quote ? <p className="m-0 line-clamp-4 border-l-2 border-border-strong pl-2 text-[12px] leading-snug text-muted phone:text-[13px]">{quote}</p> : null}
        {!shown ? (
          <>
            <textarea
              ref={field}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit() } }}
              rows={3}
              aria-label="Your question"
              placeholder={passage ? "What do you want to know about this?" : "What do you want to know about this thread?"}
              className="w-full resize-y rounded-md border border-border-strong bg-bg px-2.5 py-2 text-fg outline-none placeholder:text-muted-60 focus:border-focus-ink-60 phone:text-[16px]"
            />
            {history.length ? (
              <div className="flex flex-col gap-1" data-aside-history="">
                <span className="text-[11px] font-medium text-muted-75">Earlier asides</span>
                {history.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setShownId(a.id)}
                    className="flex min-w-0 items-baseline gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-panel-2 focus-visible:bg-panel-2 phone:py-2.5"
                  >
                    <span className="min-w-0 flex-1 truncate text-fg/90">{a.question}</span>
                    <span className="shrink-0 text-[11px] text-muted-60 phone:text-[12px]">{a.status === "running" ? "answering…" : relativeAge(a.at) ?? ""}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </>
        ) : (
          <>
            <p className="m-0 font-medium text-fg" data-aside-question="">{shown.question}</p>
            {shown.steps?.length ? (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[11.5px] text-muted-75 phone:text-[12.5px]" data-aside-steps="">
                {shown.steps.map((step, i) => <li key={i} className="truncate">{step}</li>)}
              </ul>
            ) : null}
            {shown.answer ? <LinkedHtml className="md-body" html={answerHtml} /> : null}
            {shown.status === "running" ? (
              <span className="flex items-center gap-1.5 text-muted"><Loader2 size={12} className="animate-spin" /> {shown.answer ? "Still going…" : "Reading the conversation…"}</span>
            ) : null}
            {shown.status === "failed" ? <p className="m-0 text-danger" data-aside-error="">{shown.error ?? "The aside could not answer."}</p> : null}
          </>
        )}
      </div>
    </Dialog>
  )
}
