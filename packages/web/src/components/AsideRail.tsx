// A THREAD'S ASIDES IN THE RAIL BESIDE IT (2026-12-04, colinhacks/frizz#216): where its side questions live
// when the rail is in sight (maintainer). One row per aside, newest first, the one just asked open with its
// answer filling in; a row opens and closes on a click. With no rail in sight the answer comes up over the
// prompt box instead (AsideAnswer), and SidePane tells the box which it is (store.asideRails).
import { memo, useCallback, useEffect, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { useSnapshot } from "valtio"
import { Loader2, MessageCircleQuestion } from "lucide-react"
import type { AsideRunView, ThreadView } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { store } from "../store.ts"
// The project scope's directory (lib/drafts), as the prompt box keys its draft, not the board's: on the
// Console the board is every project's, and Add to prompt wrote under a key no box read.
import { draftKey, mergeIntoDraft, useProjectDir } from "../lib/drafts.ts"
import { asideHeading, asideStatusLine, asideTranscript, asideUnfinished } from "../lib/aside.ts"
import { compactAge } from "../lib/activityTime.ts"
import { useMarkdownHtml } from "../lib/useMarkdown.ts"
import { LinkedHtml } from "./LinkedHtml.tsx"
import { ON_CAP, WaitRow } from "./AwaitingBackgroundCard.tsx"
import type { RailViewUpdate } from "./FocusRail.tsx"

const POLL_MS = 1000

/** The rail's Asides rows: the thread's asides, and the one just asked before the server has named it. */
/** `open` and `updateView` are the rail's own (FocusRail useRailView), held in its box so the answers the reader
 *  opened outlast the rows when a narrower window unmounts them. */
export function useAsideRailRows(thread: ThreadView, now: number, open: ReadonlySet<string>, updateView: RailViewUpdate): ReactNode[] {
  const snap = useSnapshot(store)
  const projectDir = useProjectDir()
  const asked = snap.aside?.slug === thread.id ? snap.aside : null
  const list = useQuery({
    queryKey: ["threadAsides", thread.id],
    queryFn: () => rpc.threadAsides({ slug: thread.id }),
    refetchInterval: (q) => (asked && !asked.id) || q.state.data?.asides.some((a) => asideUnfinished(a.status)) ? POLL_MS : false,
    // An idle list polls nothing, so one asked from another tab or device turns up when this page is looked at again.
    refetchOnWindowFocus: true,
  })
  const { refetch } = list
  // The one just asked opens; any other opens and closes on a click.
  useEffect(() => {
    if (!asked?.id) return
    const id = asked.id
    updateView((view) => ({ asidesOpen: new Set(view.asidesOpen).add(id) }))
    void refetch()
  }, [asked?.id, refetch, updateView])
  // Held, as each row is (AsideRailItem): the rail draws these rows on every board delta to its thread.
  const toggle = useCallback((id: string) => updateView((view) => {
    const next = new Set(view.asidesOpen)
    if (!next.delete(id)) next.add(id)
    return { asidesOpen: next }
  }), [updateView])
  const slug = thread.id
  const sessionId = thread.sessionId
  const addToPrompt = useCallback((text: string) => {
    mergeIntoDraft(draftKey.followUp(projectDir, slug, sessionId), text)
    if (store.aside?.slug === slug) store.aside = null
    document.querySelector<HTMLTextAreaElement>('textarea[data-surface="chatComposer"]')?.focus({ preventScroll: true })
  }, [projectDir, slug, sessionId])
  const asides = list.data?.asides ?? []
  const rows: ReactNode[] = []
  // Asked, and not yet in the list: the server has not named it, or the list has not caught up.
  if (asked && !asides.some((a) => a.id === asked.id)) {
    rows.push(<AsideRailItem key="asking" question={asked.question} open onToggle={NO_TOGGLE} now={now} onAdd={addToPrompt} />)
  }
  for (const aside of asides) {
    rows.push(<AsideRailItem key={aside.id} question={aside.question} run={aside} open={open.has(aside.id)} onToggle={toggle} now={now} onAdd={addToPrompt} />)
  }
  return rows
}

const NO_TOGGLE = () => {}

// Memoized, with the list's callbacks held, so a board delta to the thread draws no row and reads no answer's
// Markdown again (FocusRail draws these on every one).
const AsideRailItem = memo(function AsideRailItem({ question, run, open, onToggle, now, onAdd }: {
  question: string
  /** Absent while the server has yet to take it. */
  run?: AsideRunView
  open: boolean
  /** Opens or closes the row, by its run's id. */
  onToggle: (id: string) => void
  now: number
  onAdd: (text: string) => void
}) {
  const busy = !run || asideUnfinished(run.status)
  const status = !run || run.status === "waiting" ? "queued" : run.status === "running" ? "answering" : run.status === "failed" ? "failed" : compactAge(run.at, now)
  return (
    <div data-aside-rail={run?.id ?? "asking"}>
      <WaitRow
        testKind="aside"
        testId={run?.id ?? "asking"}
        mark={busy
          ? <Loader2 size={12} aria-hidden className={`${ON_CAP} animate-spin text-muted-60`} />
          : <MessageCircleQuestion size={12} aria-hidden className={`${ON_CAP} text-muted-60`} />}
        name={asideHeading(question)}
        title={question}
        onOpen={() => onToggle(run?.id ?? "")}
        expanded={open}
        status={status}
      />
      {open && <AsideRailAnswer question={question} run={run} onAdd={onAdd} />}
    </div>
  )
})

// Under its row, on the name's column: 8px of the row's inset, the 12px mark and the 6px after it.
function AsideRailAnswer({ question, run, onAdd }: { question: string; run?: AsideRunView; onAdd: (text: string) => void }) {
  const answer = run?.answer ?? ""
  const html = useMarkdownHtml(answer)
  const line = asideStatusLine(run, null)
  return (
    <div data-aside-rail-answer="" className="card-md mb-2 ml-[26px] mr-2 mt-0.5 text-[12px] leading-5 text-fg/85">
      {answer ? <LinkedHtml className="md-body" html={html} /> : null}
      {line ? (
        line.failed
          ? <p className="m-0 text-danger" data-aside-error="">{line.text}</p>
          : <p className={`m-0 truncate text-muted ${answer ? "mt-1.5" : ""}`} data-aside-status="">{line.text}</p>
      ) : null}
      {run?.status === "done" && answer ? (
        <button
          type="button"
          data-aside-add=""
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onAdd(asideTranscript(question, answer))}
          className="mt-2 rounded-md border border-border-strong px-2 py-0.5 text-[11.5px] leading-4 font-medium text-fg/90 outline-none transition-colors hover:bg-panel-2 focus-visible:ring-1 focus-visible:ring-focus-ink-60"
        >
          Add to prompt
        </button>
      ) : null}
    </div>
  )
}
