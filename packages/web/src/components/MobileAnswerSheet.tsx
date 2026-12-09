import { useEffect, useRef, useState } from "react"
import { X } from "lucide-react"
import type { MessageAnswering, QuestionKind } from "../lib/questionBlocks.ts"
import { QuestionBlockCard } from "./QuestionBlockCard.tsx"
import { Z_MODAL } from "../lib/layers.ts"
import { ModalSurface } from "./ui/ModalSurface.tsx"
import { usePageCrossing, useSheetDrag, useSheetPhase } from "../lib/sheetMotion.tsx"
import { useBackClosesLayer } from "../lib/backDismiss.ts"

// ANSWERING ON A PHONE — one question at a time, in a sheet that slides up from the bottom.
//
// THIS ONE SERVES THE RETIRED ```question FENCE ONLY: a live fence still exists on a thread dispatched
// before QUESTION_FENCE_RETIRED_AT, and its answer state is per-message (MessageAnswering), sent as a
// composed follow-up. A REGISTERED question — the only kind since 2026-09-11 — is answered in
// RegisteredAnswerSheet, opened from the bottom bar, over the thread-wide registered state and the
// answerQuestions RPC. The two controllers share neither state nor transport, so they stay two sheets.
//
// The mockup's first attempt put a per-question "Answer" button in the transcript that opened a PAGE
// rendering every question at once with a single Send at the bottom, and the maintainer took it apart
// (2026-08-17): "will there be an answer button like that on every question? When you open it up, for
// some reason it's showing you all of the questions. Seems odd, very odd… I think it's nicer to only
// show a single question at a time in that pop-up. It'd also be nicer if it slid up from the bottom,
// the question pane, so it feels more like a modal and less like you are pushing a new page."
//
// So: one step per question, presented as a modal rather than a place you navigate to. The transcript
// keeps the questions in view behind it — read-only, in the context that produced them — which is the
// other half of that review ("you should just be clicking into the thread in order to review the rest
// of the message and the full context, and then answer the questions that way").
//
// IT OWNS NO ANSWER STATE. The chips, the free-text and the send are the SAME `MessageAnswering`
// controller the desktop cards use (lib/answering.ts, scoped to this message), so a phone answer and a
// desktop answer travel the identical path and a half-filled answer survives closing this sheet. All
// this component adds is which block is on screen.
//
// THE VERB IS "CONTINUE" UNTIL THE LAST STEP. With one question in front of you, "Send" would claim the
// whole ask went back when only this answer was kept; the last step is the only one that submits, and
// it is the only one that says so.
export function MobileAnswerSheet({
  blocks,
  answering,
  onClose,
}: {
  blocks: { raw: string; kind: QuestionKind; danger: boolean; bi: number }[]
  answering: MessageAnswering
  onClose: () => void
}) {
  const [step, setStep] = useState(0)
  // Up on the next frame, down while ChatView's <SheetPresence> holds it, and a swipe down closes it
  // (lib/sheetMotion.tsx), as the other phone sheets.
  const { phase, onTransitionEnd } = useSheetPhase()
  const [panel, setPanel] = useState<HTMLDivElement | null>(null)
  const [scrim, setScrim] = useState<HTMLButtonElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useSheetDrag(panel, scrim, () => closeRef.current())
  // Back closes it before the thread under it (lib/backDismiss).
  useBackClosesLayer(true, phase === "leaving", () => closeRef.current())
  // Escape closes, and stops there: the thread sheet underneath must not also unwind (this is a layer
  // over it, and dismissing both would throw the reader back to the board for one keystroke).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [onClose])

  const block = blocks[Math.min(step, blocks.length - 1)]
  // Each question crosses the last, and the sheet eases to its height (lib/sheetMotion usePageCrossing).
  usePageCrossing(String(block?.bi ?? "none"), { scroller: () => panel?.querySelector<HTMLElement>("[data-mobile-answer-body]") ?? null, active: phase === "open", resize: panel })
  if (!block) return null
  const last = step >= blocks.length - 1
  // PORTALED TO THE BODY, and not for tidiness. A `position: fixed` element resolves against the
  // nearest TRANSFORMED ancestor, not the viewport — and this sheet is rendered from inside a message,
  // which sits inside a virtualized transcript that positions its rows with `transform`. Left in place
  // the sheet anchored to the row's window instead of the screen: it floated mid-page with the thread's
  // composer visible and undimmed below it. The portal escapes every transformed ancestor at once.
  // It is ui/ModalSurface's portal, not a bare one: the thread drawer this opens from is a MODAL Radix
  // layer on the phone, which makes everything outside its stack click-through and pulls focus back
  // into itself, so a sheet outside the stack drew over the drawer and took neither a tap nor a keystroke.
  // It HOLDS THE BOTTOM EDGE: its Send button spans 30-80px up, which a toast over a drawer clears at its 80px
  // lift, so unlike the other full-screen surfaces it does not drop that lift (lib/queueDockInset.ts).
  return (
    <ModalSurface data-mobile-answer-sheet label="Answer questions" leaving={phase === "leaving"} holdsBottomEdge className={`fixed inset-0 ${Z_MODAL} flex flex-col justify-end`}>
      <button
        ref={setScrim}
        aria-label="Close"
        onClick={onClose}
        data-sheet-phase={phase}
        className="phone-sheet-scrim absolute inset-0 bg-scrim-50"
      />
      <div
        ref={setPanel}
        data-sheet-phase={phase}
        onTransitionEnd={onTransitionEnd}
        className={`phone-sheet relative flex max-h-[86%] flex-col overflow-hidden rounded-t-[14px] border-t border-border-strong bg-panel pb-[env(safe-area-inset-bottom)] shadow-[0_-20px_60px_-10px_var(--sheet-shadow)]`}
      >
        <div className="mx-auto mt-[6px] h-[5px] w-[36px] shrink-0 rounded-full bg-muted/35" />
        <div className="flex h-[48px] shrink-0 items-center gap-2 border-b border-border/70 px-3">
          <button onClick={onClose} className="flex h-[44px] items-center px-2 text-[16px] text-fg/85">
            Cancel
          </button>
          <span className="flex-1 text-center text-[15px] font-semibold tracking-[-0.01em] text-fg">
            {blocks.length > 1 ? `Question ${step + 1} of ${blocks.length}` : "Question"}
          </span>
          <span className="flex h-[44px] w-[44px] items-center justify-center">
            {/* Balances the Cancel label so the title is centred on the SHEET, not on what is left of it. */}
            <X size={19} className="opacity-0" aria-hidden />
          </span>
        </div>

        {/* Keyed by the question, scroller and all: each step opens at its top, not as far down as the
            last one was scrolled. */}
        <div key={block.bi} data-mobile-answer-body className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          <QuestionBlockCard
            raw={block.raw}
            questionKind={block.kind}
            danger={block.danger}
            interactive={{
              answer: answering.answerFor(block.bi),
              onChip: (optIdx, optText) => answering.onChip(block.bi, optIdx, optText),
              onText: (text) => answering.onText(block.bi, text),
              // Enter inside a step ADVANCES rather than sending, so the keyboard path and the button
              // path cannot disagree about what "done with this question" means.
              onSubmit: () => (last ? submit() : setStep((s) => s + 1)),
            }}
          />
        </div>

        <div className="flex shrink-0 flex-col items-center gap-3 border-t border-border/70 px-4 pb-[30px] pt-3">
          {blocks.length > 1 ? (
            <div className="flex items-center gap-1.5">
              {blocks.map((b, i) => (
                <span key={b.bi} className={`size-[6px] rounded-full ${i === step ? "bg-accent" : "bg-muted/35"}`} />
              ))}
            </div>
          ) : null}
          <div className="flex w-full items-center gap-2">
            {step > 0 ? (
              <button
                onClick={() => setStep((s) => s - 1)}
                className="flex h-[50px] shrink-0 items-center justify-center rounded-[14px] border border-border-strong bg-elevated px-5 text-[17px] text-fg active:bg-panel-2"
              >
                Back
              </button>
            ) : null}
            <button
              onClick={() => (last ? submit() : setStep((s) => s + 1))}
              disabled={last ? !answering.anyAnswered || answering.sending : false}
              className="button-outline flex h-[50px] flex-1 items-center justify-center rounded-[14px] bg-accent-fill px-5 text-[17px] font-semibold text-on-accent transition-[filter,opacity] active:brightness-90 disabled:opacity-40"
            >
              {last ? (answering.sending ? "Sending…" : "Send answers") : "Continue"}
            </button>
          </div>
        </div>
      </div>
    </ModalSurface>
  )

  function submit() {
    answering.onSubmit()
    onClose()
  }
}
