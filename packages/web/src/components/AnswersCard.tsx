import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ArrowUp, Check, ChevronDown, ListChecks } from "lucide-react"
import { answersForDisplay, splitAnswerPicks, type PairedAnswer } from "../lib/answersMessage.ts"
import { LinkifiedText } from "./LinkifiedText.tsx"
import { BLOCK_RADIUS, CardContent, CardHead } from "./TranscriptCard.tsx"

// THE HUMAN'S ANSWER, on their own side of the conversation. Three different acts compose the message
// this renders — answering a ```question fence, answering a native ask, and answering a question the
// worker REGISTERED (`frizzctl ask`) — and all three write the one wire form `parseAnswersCard` reads, so
// all three land here rather than in three shapes of bubble. The registered path draws it from the same
// bytes while the answer is in flight (RegisteredQuestionStack, board.answersInFlight), dimmed.
//
// A RECEIPT, NOT A SECOND COPY. Until 2026-12-02 this was a full card restating every question and every
// pick, directly under the question card that had just turned into the same record — everything on screen
// twice (reviewer: "Why does Answered show everything twice though?"). The question card is the record
// now (RegisteredQuestionCards' AnsweredCard), so the reply is the human's own bubble saying what they
// did, "Answered 3 questions", and a tap on it brings the answered card into view. When no answered card
// is on the page to bring — an ask from an older grammar whose card never fills in, or one scrolled out of
// the loaded transcript — the tap opens the answers inside the bubble instead, so nothing is ever lost.
export function AnswersCard({ answers, queued, sourceId }: { answers: PairedAnswer[]; queued?: boolean; sourceId?: string }) {
  const shown = answersForDisplay(answers)
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [card, setCard] = useState(false)
  // Whether the tap has a card to go to, for the arrow it wears: read after every render, since a card
  // placed by its anchor can mount a beat after this message.
  useLayoutEffect(() => {
    const found = ref.current ? answeredCardFor(ref.current, shown) !== null : false
    setCard((was) => (was === found ? was : found))
  })
  const count = shown.length
  const go = () => {
    const target = ref.current ? answeredCardFor(ref.current, shown) : null
    if (!target) {
      setOpen((v) => !v)
      return
    }
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches
    target.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" })
    // A short ring on the card says which one the tap meant once the scroll stops (styles.css).
    target.removeAttribute("data-question-flash")
    void target.offsetWidth
    target.setAttribute("data-question-flash", "")
    window.setTimeout(() => target.removeAttribute("data-question-flash"), 1600)
  }
  return (
    <div ref={ref} data-answers-card data-frizz-msg={sourceId} className={`flex max-w-[85%] flex-col items-end self-end ${queued ? "opacity-50" : ""}`}>
      <div className={`flex min-w-0 flex-col ${BLOCK_RADIUS} rounded-br-sm bg-user-bubble text-user-bubble-fg`}>
        <button
          type="button"
          data-answers-receipt
          aria-expanded={card ? undefined : open}
          onClick={go}
          className={`flex min-w-0 items-center gap-2 ${BLOCK_RADIUS} rounded-br-sm px-3.5 py-2.5 text-left text-[14px] font-medium leading-5 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg`}
        >
          <Check aria-hidden size={15} strokeWidth={2.6} className="shrink-0 opacity-60" />
          <span className="min-w-0">{count === 1 ? "Answered 1 question" : `Answered ${count} questions`}</span>
          {card
            ? <ArrowUp aria-hidden size={15} strokeWidth={2.2} className="shrink-0 opacity-50" />
            : <ChevronDown aria-hidden size={15} strokeWidth={2.2} className={`shrink-0 opacity-50 transition-transform ${open ? "rotate-180" : ""}`} />}
        </button>
        {open && !card && (
          <div data-answers-list className="flex flex-col gap-2.5 border-t border-current/10 px-3.5 pb-3 pt-2.5">
            {shown.map((a, i) => (
              // The worker's id is not drawn: the human reads the question restated right here. It stays on
              // the row as an attribute, for a verifier and for whoever inspects the card.
              <div key={i} data-answer-id={a.handle} className="flex min-w-0 flex-col gap-0.5">
                {a.question && <div className="line-clamp-2 text-[12px] leading-4 opacity-60 [overflow-wrap:anywhere]">{a.question}</div>}
                <AnswerPicks answer={a.answer} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** The answered card a reply answers, if one is on the page. A reply can only claim a card ABOVE it, in
 *  its own thread, and below the previous reply, which answered whatever is further up. Of those, the
 *  nearest one carrying one of the reply's own question ids, else the nearest one. Nearest, because a
 *  worker may ask an id again once it is answered (question-fences.ts), so an older card can carry the
 *  same id with different picks; and in the reply's own thread, because another surface on the page can
 *  hold the same thread's cards, or another thread's with the same id. */
export function answeredCardFor(reply: HTMLElement, answers: readonly PairedAnswer[]): HTMLElement | null {
  const scope: ParentNode = reply.closest("[data-thread-surface]") ?? reply.ownerDocument
  const marks = [...scope.querySelectorAll<HTMLElement>("[data-question-settled], [data-answers-card]")]
  const at = marks.indexOf(reply)
  let from = at - 1
  while (from >= 0 && !marks[from].hasAttribute("data-answers-card")) from--
  const claimable = marks.slice(from + 1, Math.max(at, 0))
  const handles = new Set(answers.flatMap((a) => (a.handle ? [a.handle] : [])))
  const named = claimable.findLast((card) =>
    [card, ...card.querySelectorAll("[data-settled-question]")].some((n) => handles.has(n.getAttribute("data-question-handle") ?? "")))
  return named ?? claimable.at(-1) ?? null
}

/** The frame of a reply the human answered a card with, on their side of the conversation: the to-do
 *  list's report (AwaitingSteps StepsReportCard). */
export function ReplyCard({ label, queued, sourceId, children, ...data }: { label: string; queued?: boolean; sourceId?: string; children: ReactNode } & { [attr: `data-${string}`]: boolean }) {
  return (
    <div {...data} data-frizz-msg={sourceId} className={`self-end flex w-full max-w-[85%] flex-col items-end ${queued ? "opacity-50" : ""}`}>
      <div className={`w-full min-w-0 ${BLOCK_RADIUS} rounded-br-sm border border-border-strong bg-elevated p-4`}>
        <CardHead icon={ListChecks} label={label} />
        <CardContent>{children}</CardContent>
      </div>
    </div>
  )
}

// A multi-select's answer is SEVERAL picks and maybe a note: each pick on its own line, the note under
// them. One line otherwise.
function AnswerPicks({ answer }: { answer: string }) {
  const { picks, note } = splitAnswerPicks(answer)
  if (picks.length === 0) {
    return (
      <span className="whitespace-pre-wrap text-[14px] font-medium leading-5 [overflow-wrap:anywhere]">
        <LinkifiedText text={answer} />
      </span>
    )
  }
  return (
    <div className="flex flex-col gap-0.5 text-[14px] font-medium leading-5 [overflow-wrap:anywhere]">
      {picks.map((pick, i) => (
        <div key={i} className="flex items-baseline gap-1.5">
          <Check aria-hidden size={12} strokeWidth={3} className="shrink-0 translate-y-px opacity-60" />
          <span className="min-w-0"><LinkifiedText text={pick} /></span>
        </div>
      ))}
      {note && <div className="whitespace-pre-wrap font-normal"><LinkifiedText text={note} /></div>}
    </div>
  )
}
