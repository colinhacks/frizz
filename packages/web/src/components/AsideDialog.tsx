// ASK ASIDE (2026-12-04): a question about a thread that must not change it. The server answers it from a
// read-only, unsaved copy of the thread's conversation up to its last finished turn (server aside.ts), and
// this dialog polls the run until it ends. Nothing reaches the thread unless the human takes the answer
// somewhere: into the prompt box as a draft (Send to thread), onto the passage it was asked about as a
// pending comment (Keep as comment), or into a fork that starts from the question (Fork from here).
//
// It opens from the header and the phone's actions sheet (a question about the whole thread) and from the
// comment selection bar beside Comment (a question about a passage, which the aside is shown quoted).
import { useEffect, useRef, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useSnapshot } from "valtio"
import { Loader2 } from "lucide-react"
import type { ThreadView } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { showToast, store } from "../store.ts"
import { Dialog } from "./ui/Dialog.tsx"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { draftKey, draftStore, mergeIntoDraft, useProjectDir, useThreadSessionId } from "../lib/drafts.ts"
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
  const [asked, setAsked] = useState<{ id: string; question: string } | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const projectDir = useProjectDir()
  const sessionId = useThreadSessionId(thread.id)

  const ask = useMutation({
    mutationFn: (words: string) => rpc.askAside({ slug: thread.id, question: words, ...(passage ? { quote: passage.quote } : {}) }),
    onSuccess: (res, words) => setAsked({ id: res.id, question: words }),
    onError: (e) => showToast(`Ask aside failed: ${(e as Error).message.slice(0, 100)}`),
  })
  const run = useQuery({
    queryKey: ["asideRun", asked?.id],
    queryFn: () => rpc.asideRun({ id: asked!.id }),
    enabled: Boolean(asked),
    refetchInterval: (q) => (q.state.data && q.state.data.status !== "running" ? false : POLL_MS),
  })
  const view = run.data
  const done = view?.status === "done"
  const answerHtml = useMarkdownHtml(view?.answer ?? "")

  const submit = () => {
    const words = question.trim()
    if (!words || ask.isPending || asked) return
    ask.mutate(words)
  }

  // A run that is gone (the server restarted) reads as failed, with the question back in the box to re-ask.
  useEffect(() => {
    if (run.isError && asked) {
      showToast("The aside was lost; ask again")
      setQuestion(asked.question)
      setAsked(null)
    }
  }, [run.isError]) // eslint-disable-line react-hooks/exhaustive-deps

  const sendToThread = () => {
    if (!asked || !view) return
    mergeIntoDraft(draftKey.followUp(projectDir, thread.id, sessionId), asideTranscript(asked.question, view.answer))
    onClose()
    showToast("Added to the prompt box")
  }
  const keepAsComment = () => {
    if (!asked || !view || !passage) return
    const key = draftKey.comments(projectDir, thread.id)
    const id = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    draftStore.set(key, serializeStoredComments([...parseStoredComments(draftStore.get(key)), { id, ...passage, text: asideTranscript(asked.question, view.answer) }]))
    onClose()
    showToast("Kept as a comment")
  }
  const forkFromHere = () => {
    if (!asked) return
    onClose()
    openForkDialog(thread.id, asked.question)
  }

  const button = "flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] font-medium outline-none disabled:opacity-50 phone:min-h-[44px] phone:flex-1 phone:text-[15px]"
  const primary = `${button} bg-accent-fill text-on-accent hover:brightness-110 focus-visible:ring-1 focus-visible:ring-focus-accent-60`
  const secondary = `${button} border border-border-strong text-fg/85 hover:bg-panel-2 focus-visible:ring-1 focus-visible:ring-focus-ink-60`
  const footer = !asked ? (
    <button type="button" data-dialog-default disabled={!question.trim() || ask.isPending} onClick={submit} className={primary}>
      {ask.isPending && <Loader2 size={12} className="animate-spin" />}
      Ask
    </button>
  ) : done ? (
    <>
      <button type="button" onClick={forkFromHere} className={secondary}>Fork from here</button>
      {passage
        ? <button type="button" data-dialog-default onClick={keepAsComment} className={primary}>Keep as comment</button>
        : <button type="button" data-dialog-default onClick={sendToThread} className={primary}>Send to thread</button>}
    </>
  ) : null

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
        <p className="m-0 leading-relaxed text-muted">
          Answered from this conversation up to its last finished turn. It can read the checkout but not change it, and nothing is added to the thread.
        </p>
        {passage ? <p className="m-0 line-clamp-4 border-l-2 border-border-strong pl-2 text-[12px] leading-snug text-muted phone:text-[13px]">{passage.quote}</p> : null}
        {!asked ? (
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
        ) : (
          <>
            <p className="m-0 font-medium text-fg" data-aside-question="">{asked.question}</p>
            {view?.steps.length ? (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[11.5px] text-muted-75 phone:text-[12.5px]" data-aside-steps="">
                {view.steps.map((step, i) => <li key={i} className="truncate">{step}</li>)}
              </ul>
            ) : null}
            {view?.answer ? <LinkedHtml className="md-body" html={answerHtml} /> : null}
            {!view || view.status === "running" ? (
              <span className="flex items-center gap-1.5 text-muted"><Loader2 size={12} className="animate-spin" /> {view?.answer ? "Still going…" : "Reading the conversation…"}</span>
            ) : null}
            {view?.status === "failed" ? <p className="m-0 text-danger" data-aside-error="">{view.error ?? "The aside could not answer."}</p> : null}
          </>
        )}
      </div>
    </Dialog>
  )
}
