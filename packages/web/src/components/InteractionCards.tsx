import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, ExternalLink, KeyRound, ShieldCheck } from "lucide-react"
import type {
  InteractionField,
  InteractionRecord,
  InteractionValues,
  ThreadView,
} from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { boxKey, shouldSubmitStagedEnter } from "../lib/composerKeyboard.ts"
import {
  failClosedAmbiguousInteraction,
  interactionRecordKey,
  pendingInteractionsKey,
  reconcileCachedInteraction,
} from "../api/interaction-cache.ts"
import { pendingInteractionScope, usePendingInteractions } from "../hooks.ts"
import { ApprovalDetails } from "./ApprovalDetails.ts"
import { BLOCK_RADIUS } from "./TranscriptCard.tsx"
import {
  canonicalInteractionDecisions,
  initialInteractionDraft,
  interactionDecisionSignature,
  interactionDeliveryPresentation,
  interactionProviderLabel,
  interactionSourceLabel,
  parseInteractionDraft,
  updateInteractionDraft,
  type CanonicalInteractionDecision,
  type InteractionDraft,
  type InteractionDraftValue,
} from "../lib/typedInteractions.ts"
import { safeHttpUrl } from "../lib/external-links.ts"
import { draftKey, draftStore, useDraftValues, useProjectDir } from "../lib/drafts.ts"
import { clearSteered, markSteered } from "../lib/steering.ts"
// THE question card. A native AskUserQuestion is a question, not an authorization request, so it
// renders through the very component a ```question fence renders through — same card, same option
// chips, same free-text box, same Send answers verb (maintainer 2026-07-27). Only the plumbing differs: a fence answers by composing a user message, a
// native question answers by resolving this interaction.
import { QuestionBlockCard } from "./QuestionBlockCard.tsx"
import { QueueDismissContext } from "./ChatView.tsx"
import { interactionQuestionValues, interactionQuestions } from "../lib/interactionQuestion.ts"
import type { BlockAnswer } from "../lib/questionBlocks.ts"
import { ReadAndAnswerCardNote } from "./ReadAndAnswerNote.tsx"
import { usePhoneApprovals } from "../lib/phoneApprovals.ts"
import { useTouchPrimary } from "../lib/touch.ts"
import { createListeners } from "../lib/listeners.ts"
import { sameProps } from "../lib/sameWhileEqual.ts"
import { NO_AUTOFILL } from "../lib/autofill.ts"

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : "The request could not be updated."
  return message.length > 240 ? `${message.slice(0, 239)}…` : message
}

function newResponseId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID()
  return `frizz-response-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

type InteractionStackProps = {
  thread: ThreadView | undefined
  className?: string
  autoFocusFirst?: boolean
}

// Memoized: the transcript draws it at its tail and re-renders on every change to a running thread's
// transcript, which leaves the thread, and so this stack, as it was.
export const InteractionStack = memo(function InteractionStack({
  thread,
  className = "",
  autoFocusFirst = false,
}: InteractionStackProps) {
  const scope = pendingInteractionScope(thread)
  const query = usePendingInteractions(thread)
  const interactions = useMemo(
    () => [...(query.data?.interactions ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
    [query.data?.interactions],
  )
  if (!scope) return null
  if (query.isError && interactions.length === 0) {
    return (
      <div
        data-interactions-error
        role="alert"
        className={`${BLOCK_RADIUS} border border-attention-fill/35 bg-attention-fill/[0.07] p-4 text-[12px] text-attention-soft ${className}`}
      >
        <div className="font-medium">Pending requests could not be loaded.</div>
        <div className="mt-1 break-words text-attention-soft-75">{errorText(query.error)}</div>
        <button
          type="button"
          onClick={() => void query.refetch()}
          className="mt-2 rounded-md border border-attention/40 px-2 py-1 text-[11px] hover:bg-attention-fill/10"
        >
          Try again
        </button>
      </div>
    )
  }
  if (interactions.length === 0) return null
  return (
    <section
      data-typed-interactions
      aria-label={`${interactions.length} pending request${interactions.length === 1 ? "" : "s"}`}
      className={`flex min-w-0 flex-col gap-3 ${className}`}
    >
      {interactions.map((interaction, index) => (
        <InteractionCard
          key={interaction.id}
          record={interaction}
          autoFocus={autoFocusFirst && index === 0}
          siblings={interactions}
        />
      ))}
    </section>
  )
}, sameProps<InteractionStackProps>({
  // WHAT IT READS OF THE THREAD, compared (2026-12-18): the session its requests are asked under. The thread is
  // a new object on every board delta to it, several a second while it runs.
  thread: (a, b) => sameInteractionScope(pendingInteractionScope(a), pendingInteractionScope(b)),
  className: Object.is,
  autoFocusFirst: Object.is,
}))

function sameInteractionScope(a: { slug: string; sessionId: string } | undefined, b: { slug: string; sessionId: string } | undefined): boolean {
  return a === b || (!!a && !!b && a.slug === b.slug && a.sessionId === b.sessionId)
}

type MutationAction = {
  decision: CanonicalInteractionDecision
  values?: InteractionValues
  responseId: string
}

type MutationResult = {
  effect: string
  interaction: InteractionRecord
  waitingForProvider: boolean
}

// A question interaction, rendered as THE question card — identical to a ```question fence, because it
// is literally the same component fed by the other producer (lib/interactionQuestion.ts). No shield
// chrome, no typed-form fieldset: a question is not an authorization request and must not wear the
// authorization card's clothes. Answers stage exactly as a fence's do — pick a chip and/or type, then
// Send answers; nothing sends on a single click.
function InteractionQuestionCard({
  record,
  questions,
  autoFocus,
  siblings,
}: {
  record: InteractionRecord
  questions: NonNullable<ReturnType<typeof interactionQuestions>>
  autoFocus: boolean
  siblings: readonly InteractionRecord[]
}) {
  const qc = useQueryClient()
  const readAndAnswerHost = useReadAndAnswerHost()
  const turn = useTurnRelease(record, siblings)
  const cardRef = useRef<HTMLElement>(null)
  const responseIds = useRef(new Map<string, string>())
  const projectDir = useProjectDir()
  const delivery = interactionDeliveryPresentation(record.delivery?.effect)
  const answerDecision = useMemo(
    () => canonicalInteractionDecisions(record).find((decision) => decision.semantic === "answer"),
    [record],
  )
  // Free text persists through a remount the same way a fence answer does — an operator who typed half
  // a paragraph and switched surfaces must not lose it.
  const textKeys = questions.flatMap((entry) => entry.notesFieldId
    ? [draftKey.interaction(projectDir, record.owner.projectId, record.owner.threadSlug, record.owner.sessionId, record.owner.sessionEpoch, record.id, entry.notesFieldId)]
    : [])
  const persistedText = useDraftValues(textKeys)
  const [picks, setPicks] = useState<Array<{ chosen: number | null; chosenSet: number[] }>>(
    () => questions.map(() => ({ chosen: null, chosenSet: [] })),
  )
  const answers: BlockAnswer[] = questions.map((entry, index) => ({
    chosen: picks[index]?.chosen ?? null,
    chosenSet: picks[index]?.chosenSet ?? [],
    text: entry.notesFieldId
      ? persistedText.get(draftKey.interaction(projectDir, record.owner.projectId, record.owner.threadSlug, record.owner.sessionId, record.owner.sessionEpoch, record.id, entry.notesFieldId)) ?? ""
      : "",
  }))
  const values = interactionQuestionValues(questions, answers)
  const [error, setError] = useState<string>()
  const [sent, setSent] = useState(false)

  useEffect(() => {
    if (!autoFocus) return
    const active = document.activeElement
    if (active && active !== document.body) return
    requestAnimationFrame(() => cardRef.current?.focus())
  }, [autoFocus, record.id])

  const mutation = useMutation({
    mutationFn: async (input: { decisionId: string; values: InteractionValues; responseId: string }) => rpc.interactionResolve({
      slug: record.owner.threadSlug,
      sessionId: record.owner.sessionId,
      interactionId: record.id,
      sessionEpoch: record.owner.sessionEpoch,
      capabilityRevision: record.owner.capabilityRevision,
      expectedRecordRevision: record.recordRevision,
      responseId: input.responseId,
      decisionId: input.decisionId,
      values: input.values,
    }),
    onSuccess: (result) => {
      setSent(true)
      reconcileCachedInteraction(qc, result.interaction)
      void qc.invalidateQueries({ queryKey: pendingInteractionsKey(record.owner.threadSlug, record.owner.sessionId) })
      void qc.invalidateQueries({ queryKey: interactionRecordKey(record.owner.threadSlug, record.owner.sessionId, record.id) })
    },
    onError: (cause) => {
      // Fail CLOSED on an ambiguous write, exactly as the typed card does: a response frizz cannot
      // prove landed must not look re-sendable.
      failClosedAmbiguousInteraction(qc, record)
      turn.rollback()
      setError(errorText(cause))
      // …and then FIND OUT, as the typed card does. Failing closed without a re-read left this card
      // read-only with no Send button until a window refocus or a reload: the journal had not changed,
      // so no push arrived, and a question never expires, so nothing polled. A record proven still
      // awaiting the operator re-enables the same answer under the same response id; one that did land
      // leaves the list; an unreachable server stays closed.
      void rpc.interactionGet({
        slug: record.owner.threadSlug,
        sessionId: record.owner.sessionId,
        interactionId: record.id,
      }).then(({ interaction }) => {
        reconcileCachedInteraction(qc, interaction)
        qc.setQueryData(interactionRecordKey(record.owner.threadSlug, record.owner.sessionId, record.id), { interaction })
        void qc.invalidateQueries({ queryKey: pendingInteractionsKey(record.owner.threadSlug, record.owner.sessionId), exact: true })
      }).catch(() => {})
    },
  })

  const submit = () => {
    if (!answerDecision || !values || mutation.isPending || sent || !delivery.actionsEnabled) return
    setError(undefined)
    const signature = interactionDecisionSignature(answerDecision.id, values)
    const responseId = responseIds.current.get(signature) ?? newResponseId()
    responseIds.current.set(signature, responseId)
    // The answer releases the blocked turn, so the rail row moves to the running band now rather than
    // when the tailer next sees the turn advance — see steerOnDecision.
    turn.release(true)
    mutation.mutate({ decisionId: answerDecision.id, values, responseId })
  }
  const setText = (entry: (typeof questions)[number], text: string) => {
    if (!entry.notesFieldId) return
    draftStore.set(draftKey.interaction(projectDir, record.owner.projectId, record.owner.threadSlug, record.owner.sessionId, record.owner.sessionEpoch, record.id, entry.notesFieldId), text)
  }

  return (
    <article
      ref={cardRef}
      tabIndex={-1}
      data-interaction-id={record.id}
      data-interaction-kind={record.payload.kind}
      data-interaction-question="native"
      data-delivery-effect={record.delivery?.effect}
      className="flex min-w-0 flex-col gap-2 outline-none"
    >
      {questions.map((entry, index) => (
        <QuestionBlockCard
          key={entry.optionFieldId ?? entry.notesFieldId ?? index}
          question={entry.question}
          interactive={delivery.actionsEnabled && !sent ? {
            answer: answers[index],
            onChip: (optIdx) => {
              // SINGLE: picking a chip makes it the answer; re-picking toggles off — mirroring the
              // fence card exactly. The typed draft is never cleared (maintainer 2026-09-02): it stays
              // in the box as an unselected draft, and interactionQuestionValues submits the chip
              // while one is chosen (the box taking focus clears the chip via onText below).
              setPicks((prev) => prev.map((pick, i) => {
                if (i !== index) return pick
                if (entry.question.kind === "multi") {
                  const set = pick.chosenSet.includes(optIdx) ? pick.chosenSet.filter((v) => v !== optIdx) : [...pick.chosenSet, optIdx]
                  return { ...pick, chosenSet: set }
                }
                return { ...pick, chosen: pick.chosen === optIdx ? null : optIdx }
              }))
            },
            onText: (text) => {
              setText(entry, text)
              // SINGLE: the free-text box taking over — a keystroke OR just focusing it — drops the
              // chosen chip, as the fence producer does (the card's onFocus calls this with the text
              // unchanged for exactly that reason).
              if (entry.question.kind !== "multi") setPicks((prev) => (prev[index]?.chosen === null || prev[index] === undefined)
                ? prev
                : prev.map((pick, i) => (i === index ? { ...pick, chosen: null } : pick)))
            },
            onSubmit: submit,
          } : undefined}
        />
      ))}
      {error && <div role="alert" className="break-words text-[11px] leading-snug text-danger-soft">{error}</div>}
      {(delivery.status || mutation.isPending || sent) && (
        <div role="status" aria-live="polite" className="text-[11px] leading-snug text-muted">
          {delivery.status ?? (sent ? "Answer sent." : "Sending…")}
        </div>
      )}
      {readAndAnswerHost && <ReadAndAnswerCardNote className="text-[12px] text-muted">This has to be answered on {readAndAnswerHost}.</ReadAndAnswerCardNote>}
      {delivery.actionsEnabled && !sent && !readAndAnswerHost && (
        // The SAME Send answers verb, chrome and placement a fence question's message-level button uses.
        <div className="flex justify-start">
          <button
            type="button"
            data-send-answers
            disabled={!values || mutation.isPending}
            onClick={submit}
            onMouseDown={(e) => e.preventDefault()}
            className="button-outline rounded-md bg-fg px-3 py-1.5 text-[12px] font-medium text-bg outline-none transition-all hover:opacity-90 active:scale-95 disabled:opacity-30 disabled:hover:opacity-30"
          >
            Send answers
          </button>
        </div>
      )}
    </article>
  )
}

export function InteractionCard({
  record,
  autoFocus = false,
  siblings,
}: {
  record: InteractionRecord
  autoFocus?: boolean
  // Every request this thread has pending, this one included — what decides whether answering this one
  // releases the turn (useTurnRelease). Absent ⇒ this is the only one.
  siblings?: readonly InteractionRecord[]
}) {
  // A QUESTION renders as the shared question card, not as this authorization chrome. Anything that
  // cannot be expressed as a question (a numeric or secret prompt) falls through to the typed form
  // below rather than silently dropping an input the operator still has to fill.
  const asQuestions = useMemo(() => interactionQuestions(record), [record])
  const all = siblings ?? [record]
  if (asQuestions) return <InteractionQuestionCard record={record} questions={asQuestions} autoFocus={autoFocus} siblings={all} />
  return <InteractionApprovalCard record={record} autoFocus={autoFocus} siblings={all} />
}

// A RESPONSE TO A BLOCKED TURN IS A STEER. The provider is mid-turn, parked on this request, and every
// decision but `cancel` hands the tool its result and lets the turn run on — a denial included, which the
// model reads and works around. So the row takes the steer's optimistic overlay the instant the human
// commits, exactly as a composer send does, instead of sitting in the queue until the tailer sees the
// turn move (lib/steering.ts). `cancel` is left alone: it may end the turn, and a guess of "running"
// there would be one the server has to take back.
function steerOnDecision(decision: CanonicalInteractionDecision): boolean {
  return decision.semantic !== "cancel"
}

// THE ROW AND THE CARD MOVE TOGETHER. The steer puts the rail row in Running, so the queue card has to
// leave on the same click — a row in Running with a card still in the queue breaks the rail's one
// invariant (groups.inActiveBand), and it is the same dissolve a registered answer or a composer steer
// makes. Null context on the thread page, where there is no card to dismiss.
//
// ONLY THE LAST OPEN REQUEST RELEASES THE TURN. With two out, answering one leaves the turn blocked on the
// other, so the steer and the dismissal wait for the response that clears the last of them. "Open" is
// judged at the click, not from the list: the list refetches only after a response lands, so answering
// two in quick succession would otherwise see the first still pending and never move the row. A request
// is settled for this purpose once THIS browser has responded to it (any copy of the card — the queue
// card and the drawer share the module-level set) or the server already reports it sending.
const respondedInteractions = new Set<string>()
const releasedThreads = new Set<string>()

function useTurnRelease(record: InteractionRecord, siblings: readonly InteractionRecord[]) {
  const queueDismiss = useContext(QueueDismissContext)
  const slug = record.owner.threadSlug
  return {
    // Every response, whatever its decision, stops this request being one the turn waits on; `steer`
    // says whether the decision lets the turn run on (see steerOnDecision).
    release: (steer: boolean) => {
      respondedInteractions.add(record.id)
      if (!steer) return
      const lastOpen = siblings.every((i) => i.id === record.id || respondedInteractions.has(i.id) || i.delivery?.effect === "sending")
      if (!lastOpen) return
      releasedThreads.add(slug)
      markSteered(slug)
      ;(queueDismiss?.sent ?? queueDismiss?.dismiss)?.()
    },
    // A failed response puts its request back, and with it any release a later response made on the
    // strength of it: the turn is still blocked on this one.
    rollback: () => {
      respondedInteractions.delete(record.id)
      if (!releasedThreads.delete(slug)) return
      clearSteered(slug)
      queueDismiss?.cancel()
    },
  }
}

// A RESPONSE'S OUTCOME BELONGS TO ITS REQUEST, NOT TO THE BUTTONS THAT SENT IT. On a phone the bar sends,
// and a failed send marks the request unanswerable until it is re-read (failClosedAmbiguousInteraction),
// so the bar moves past it and unmounts. An error held in the bar's own state went with it, and the card,
// which never sent, had nothing to say (pullfrog on colinhacks/frizz#160). Kept per request, the error and
// the status are shown by every surface drawing that request: the card in the transcript, the bar, the sheet.
type ResponseNote = { error?: string; status?: string }
const NO_NOTE: ResponseNote = {}
const responseNotes = new Map<string, ResponseNote>()
const responseNoteListeners = createListeners()
const subscribeResponseNotes = responseNoteListeners.subscribe
function responseNoteKey(record: InteractionRecord): string {
  return `${record.owner.threadSlug}\u0000${record.owner.sessionId}\u0000${record.id}`
}
function setResponseNote(key: string, patch: ResponseNote): void {
  responseNotes.set(key, { ...responseNotes.get(key), ...patch })
  responseNoteListeners.notify()
}

// ONE SEND PATH FOR A REQUEST, whatever draws its buttons: the card in the transcript, and on a phone the
// bottom bar and the choices sheet (PhoneApprovals.tsx). The idempotent response id, the persistent-approval
// confirmation, the turn release and the fail-closed recovery after an ambiguous write all live here, so a
// pill under the thumb sends exactly what the card's button sends.
export function useInteractionResponder(
  record: InteractionRecord,
  siblings: readonly InteractionRecord[],
  { valuesFor, onAccepted }: {
    // A form's values for a decision that takes them; null stops the send (the form shows why). Absent for
    // a request whose decisions take none.
    valuesFor?: (decision: CanonicalInteractionDecision, fail: (message: string) => void) => InteractionValues | undefined | null
    onAccepted?: () => void
  } = {},
) {
  const qc = useQueryClient()
  const turn = useTurnRelease(record, siblings)
  const responseIds = useRef(new Map<string, string>())
  const noteKey = responseNoteKey(record)
  const note = useSyncExternalStore(subscribeResponseNotes, () => responseNotes.get(noteKey) ?? NO_NOTE)
  const { error, status } = note
  const setError = (message?: string) => setResponseNote(noteKey, { error: message })
  const setStatus = (message?: string) => setResponseNote(noteKey, { status: message })
  const [responseAccepted, setResponseAccepted] = useState(false)
  const [confirming, setConfirming] = useState<CanonicalInteractionDecision>()
  const [durableAcknowledged, setDurableAcknowledged] = useState(false)
  const delivery = interactionDeliveryPresentation(record.delivery?.effect)

  useEffect(() => {
    if (delivery.actionsEnabled) return
    setConfirming(undefined)
    setDurableAcknowledged(false)
  }, [delivery.actionsEnabled])

  const mutation = useMutation<MutationResult, unknown, MutationAction>({
    mutationFn: async ({ decision, values, responseId }) => {
      // A Frizz-owned request has no provider delivery to acknowledge; its advertised cancel is a
      // journal cancellation. Provider-backed cancel choices travel through resolve so the provider
      // receives the exact advertised decision.
      if (decision.semantic === "cancel" && record.provider.kind === "frizz") {
        const result = await rpc.interactionCancel({
          slug: record.owner.threadSlug,
          sessionId: record.owner.sessionId,
          interactionId: record.id,
          sessionEpoch: record.owner.sessionEpoch,
          capabilityRevision: record.owner.capabilityRevision,
          expectedRecordRevision: record.recordRevision,
        })
        return { effect: result.effect, interaction: result.interaction, waitingForProvider: false }
      }
      const result = await rpc.interactionResolve({
        slug: record.owner.threadSlug,
        sessionId: record.owner.sessionId,
        interactionId: record.id,
        sessionEpoch: record.owner.sessionEpoch,
        capabilityRevision: record.owner.capabilityRevision,
        expectedRecordRevision: record.recordRevision,
        responseId,
        decisionId: decision.id,
        ...(values === undefined ? {} : { values }),
      })
      return {
        effect: result.effect,
        interaction: result.interaction,
        waitingForProvider: result.interaction.delivery?.effect === "sending" ||
          result.effect === "queued" || result.effect === "already-queued",
      }
    },
    onSuccess: (result, action) => {
      if (!result.waitingForProvider) {
        responseIds.current.delete(interactionDecisionSignature(action.decision.id, action.values))
      }
      setError(undefined)
      setConfirming(undefined)
      setDurableAcknowledged(false)
      setResponseAccepted(true)
      onAccepted?.()
      setStatus(result.waitingForProvider ? "Response sent. Waiting for the provider to acknowledge it…" : "Request completed.")
      reconcileCachedInteraction(qc, result.interaction)
      qc.setQueryData(
        interactionRecordKey(record.owner.threadSlug, record.owner.sessionId, record.id),
        { interaction: result.interaction },
      )
      void qc.invalidateQueries({
        queryKey: pendingInteractionsKey(record.owner.threadSlug, record.owner.sessionId),
        exact: true,
      })
      if (result.waitingForProvider) {
        window.setTimeout(() => {
          void qc.invalidateQueries({
            queryKey: pendingInteractionsKey(record.owner.threadSlug, record.owner.sessionId),
            exact: true,
          })
        }, 1_000)
      }
    },
    onError: (cause) => {
      setStatus(undefined)
      turn.rollback()
      setError(errorText(cause))
      // The write may have committed even though its HTTP response was lost. Fail the shared list
      // cache closed before attempting reconciliation so a remount (or a second copy of this card in
      // Queue) cannot expose a different decision during an ambiguous network window. Only a
      // successful scoped GET proving `awaiting-user` may enable an idempotent retry.
      failClosedAmbiguousInteraction(qc, record)
      // Re-read the exact record after a stale/concurrent/network-ambiguous failure. A terminal result
      // removes the card; an unreachable server stays fail-closed. A proven awaiting-user result keeps
      // the idempotent response id and safely re-enables the same action.
      void rpc.interactionGet({
        slug: record.owner.threadSlug,
        sessionId: record.owner.sessionId,
        interactionId: record.id,
      }).then(({ interaction }) => {
        reconcileCachedInteraction(qc, interaction)
        qc.setQueryData(
          interactionRecordKey(record.owner.threadSlug, record.owner.sessionId, record.id),
          { interaction },
        )
        if (interaction.delivery?.effect === "sending") {
          setError(undefined)
          setStatus(undefined)
          setResponseAccepted(true)
        } else if (interaction.delivery?.effect === "reconnect-required") {
          setError(undefined)
          setStatus(undefined)
        } else if (interaction.lifecycle !== "pending" || interaction.recordRevision !== record.recordRevision) {
          setError(undefined)
          setStatus(interaction.lifecycle === "expired" ? "This request expired." : "This request changed in another client.")
          void qc.invalidateQueries({
            queryKey: pendingInteractionsKey(record.owner.threadSlug, record.owner.sessionId),
            exact: true,
          })
        }
        void qc.invalidateQueries({
          queryKey: pendingInteractionsKey(record.owner.threadSlug, record.owner.sessionId),
          exact: true,
        })
      }).catch(() => {})
    },
  })

  function submitDecision(decision: CanonicalInteractionDecision, confirmed = false): void {
    if (!delivery.actionsEnabled || mutation.isPending || responseAccepted) return
    setError(undefined)
    const values = valuesFor ? valuesFor(decision, setError) : undefined
    if (values === null) return
    if (decision.durable && !confirmed) {
      setConfirming(decision)
      setDurableAcknowledged(false)
      return
    }
    const signature = interactionDecisionSignature(decision.id, values)
    const responseId = responseIds.current.get(signature) ?? newResponseId()
    responseIds.current.set(signature, responseId)
    turn.release(steerOnDecision(decision))
    mutation.mutate({ decision, values, responseId })
  }

  return {
    delivery,
    error,
    status,
    responseAccepted,
    confirming,
    durableAcknowledged,
    setDurableAcknowledged,
    cancelConfirm: () => {
      setConfirming(undefined)
      setDurableAcknowledged(false)
    },
    pending: mutation.isPending,
    // The one decision on its way, so only the button that sent it says "Sending…".
    pendingDecisionId: mutation.isPending ? mutation.variables?.decision.id : undefined,
    submitDecision,
  }
}

function InteractionApprovalCard({
  record,
  autoFocus = false,
  siblings,
}: {
  record: InteractionRecord
  autoFocus?: boolean
  siblings: readonly InteractionRecord[]
}) {
  const readAndAnswerHost = useReadAndAnswerHost()
  const headingId = useId()
  const cardRef = useRef<HTMLElement>(null)
  const fields = record.payload.kind === "mcp-elicitation-form" || record.payload.kind === "agent-question"
    ? record.payload.fields
    : []
  const hasSecretFields = fields.some((field) => field.secret)
  const projectDir = useProjectDir()
  const textKeys = fields.filter((field) => !field.secret && (field.input === "text" || field.input === "multiline")).map((field) =>
    draftKey.interaction(projectDir, record.owner.projectId, record.owner.threadSlug, record.owner.sessionId, record.owner.sessionEpoch, record.id, field.id),
  )
  const persistedText = useDraftValues(textKeys)
  const [localDraft, setDraft] = useState<InteractionDraft>(() => initialInteractionDraft(fields))
  // Persist only free text. Checkboxes, selections, numeric values and every secret stay in-memory.
  const draft = useMemo(() => {
    const next = { ...localDraft }
    fields.forEach((field) => {
      if (!field.secret && (field.input === "text" || field.input === "multiline")) {
        const key = draftKey.interaction(projectDir, record.owner.projectId, record.owner.threadSlug, record.owner.sessionId, record.owner.sessionEpoch, record.id, field.id)
        next[field.id] = persistedText.get(key) ?? ""
      }
    })
    return next
  }, [fields, localDraft, persistedText, projectDir, record.id, record.owner])
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const decisions = useMemo(() => canonicalInteractionDecisions(record), [record])
  const visibleDecisions = decisions.filter((decision) => !(hasSecretFields && decision.requiresValues))
  const unavailableCount = record.allowedDecisions.length - visibleDecisions.length
  const setInteractionDraft = useCallback((next: InteractionDraft) => {
    for (const field of fields) {
      if (!field.secret && (field.input === "text" || field.input === "multiline")) {
        const value = next[field.id]
        if (typeof value === "string") draftStore.set(draftKey.interaction(projectDir, record.owner.projectId, record.owner.threadSlug, record.owner.sessionId, record.owner.sessionEpoch, record.id, field.id), value)
      }
    }
    setDraft(next)
  }, [fields, projectDir, record.id, record.owner])

  useEffect(() => {
    if (!autoFocus) return
    const active = document.activeElement
    if (active && active !== document.body) return
    requestAnimationFrame(() => cardRef.current?.focus())
  }, [autoFocus, record.id])

  function valuesFor(decision: CanonicalInteractionDecision, fail: (message: string) => void): InteractionValues | undefined | null {
    if (!decision.requiresValues) {
      setFieldErrors({})
      return undefined
    }
    const parsed = parseInteractionDraft(fields, draft)
    setFieldErrors(parsed.errors)
    if (parsed.formError) {
      fail(parsed.formError)
      return null
    }
    if (!parsed.values) return null
    return parsed.values
  }
  const respond = useInteractionResponder(record, siblings, { valuesFor, onAccepted: () => textKeys.forEach((key) => draftStore.clear(key)) })
  const { delivery, error, status, responseAccepted, confirming, durableAcknowledged, setDurableAcknowledged, submitDecision } = respond
  // ON THE PHONE THREAD PAGE an approval is answered from the bottom bar and its sheet (lib/phoneApprovals),
  // so the card drops its decision buttons and is a reading surface: larger type, one control that opens the
  // sheet at it, and a tap anywhere on it does the same.
  const phoneApprovals = usePhoneApprovals()
  const phonePosition = phoneApprovals?.positionOf(record.id)
  const onPhoneBar = phonePosition !== undefined

  const primaryFormDecision = visibleDecisions.find((decision) => decision.requiresValues && decision.tone === "primary")
  function onSubmit(event: FormEvent): void {
    event.preventDefault()
    if (delivery.actionsEnabled && primaryFormDecision) submitDecision(primaryFormDecision)
  }

  return (
    <article
      ref={cardRef}
      tabIndex={-1}
      aria-labelledby={headingId}
      data-interaction-id={record.id}
      data-interaction-kind={record.payload.kind}
      data-delivery-effect={record.delivery?.effect}
      data-phone-approval={onPhoneBar ? "" : undefined}
      // A tap on the card opens the choices sheet at it, as a tap on a phone question card does: a shortcut
      // for a pointer over what the bar already offers, so the card takes no role. A link, a disclosure or a
      // button inside keeps its own tap.
      onClick={onPhoneBar
        ? (event) => {
            if (event.target instanceof Element && event.target.closest("a, summary, button, [role=button], input, textarea, select, label")) return
            phoneApprovals?.open(record.id)
          }
        : undefined}
      className={`min-w-0 ${BLOCK_RADIUS} border border-question-border bg-question outline-none focus-visible:ring-2 focus-visible:ring-focus-accent-60`}
    >
      {/* No eyebrow. "PERMISSION APPROVAL · NEEDS YOU" in uppercase amber above "Approve Bash?" said
          the same thing twice in a louder font, and the delivery states it also carried (sending,
          runtime unavailable) already have their own live status line below. The title alone is the
          heading; the shield marks this card as an approval gate. */}
      <div className="flex min-w-0 items-center gap-3 border-b border-question-border px-4 py-3">
        <ShieldCheck aria-hidden="true" size={onPhoneBar ? 18 : 16} className="shrink-0 text-accent" />
        <h3 id={headingId} className={`min-w-0 flex-1 break-words font-semibold leading-snug text-fg ${onPhoneBar ? "text-[16px]" : "text-[14px]"}`}>
          {record.payload.title}
        </h3>
        {/* Which of the waiting requests the bar is stepping through this is, when there is more than one. */}
        {phonePosition && phonePosition.count > 1 && (
          <span className="shrink-0 text-[12px] tabular-nums text-muted">{phonePosition.index} of {phonePosition.count}</span>
        )}
      </div>

      <form
        onSubmit={onSubmit}
        // The three Enter keys every box shares (2026-08-26): Enter or ⌘/Ctrl-Enter submits the
        // primary decision from any field — the multiline box included, where Shift/Option-Enter
        // make the newline — replacing the one-line input's implicit form submission (which would
        // otherwise double up with this). Enter on a button still activates the button.
        onKeyDown={(event) => {
          if (event.target instanceof HTMLButtonElement) return
          if (shouldSubmitStagedEnter(boxKey(event))) {
            event.preventDefault()
            if (delivery.actionsEnabled && primaryFormDecision) submitDecision(primaryFormDecision)
          }
        }}
        className="min-w-0 px-4 py-3.5"
        noValidate
      >
        <fieldset disabled={!delivery.actionsEnabled} className="min-w-0 border-0 p-0">
          <legend className="sr-only">Interaction request</legend>
        <InteractionPayloadBody
          record={record}
          instanceId={headingId}
          draft={draft}
          setDraft={setInteractionDraft}
          errors={fieldErrors}
          autoFocus={autoFocus}
          large={onPhoneBar}
        />

        {hasSecretFields && (
          <div data-secret-fallback className="mt-3 rounded-md border border-attention-fill/35 bg-attention-fill/[0.07] p-3 text-[12px] leading-snug text-attention-soft-90">
            <div className="flex items-start gap-2">
              <KeyRound aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
              <div>
                <div className="font-medium">Secret input is unavailable in this page.</div>
                <div className="mt-1 text-attention-soft-70">Frizz will not persist or send secret values through the current RPC.</div>
              </div>
            </div>
            <div className="mt-2 font-medium">Use the provider's trusted secret-input flow. The thread terminal cannot answer this typed request.</div>
          </div>
        )}

        {unavailableCount > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-attention-fill/25 bg-attention-fill/[0.05] px-3 py-2 text-[11px] leading-snug text-attention-soft-75">
            <AlertTriangle aria-hidden="true" size={13} className="mt-0.5 shrink-0" />
            <span>{unavailableCount === 1 ? "One advertised choice" : `${unavailableCount} advertised choices`} cannot be safely labeled or delivered in Frizz and is not shown.</span>
          </div>
        )}

        {confirming && !onPhoneBar && (
          <div data-durable-confirmation role="group" aria-label={`Confirm ${confirming.label}`} className="mt-3 rounded-md border border-attention/45 bg-attention-fill/[0.08] p-3">
            <div className="text-[12px] font-semibold text-attention-soft">This approval persists beyond the current request.</div>
            <div className="mt-1 text-[11px] leading-snug text-attention-soft-75">{confirming.scope}</div>
            <label className="mt-2.5 flex cursor-pointer items-start gap-2 text-[11px] leading-snug text-fg/85">
              <input
                type="checkbox"
                autoFocus
                checked={durableAcknowledged}
                onChange={(event) => setDurableAcknowledged(event.target.checked)}
                className="mt-0.5 accent-[var(--color-accent)]"
              />
              <span>I understand this may authorize later matching actions in this session.</span>
            </label>
            <div className="mt-3 flex flex-wrap justify-start gap-2">
              <button
                type="button"
                onClick={respond.cancelConfirm}
                className={`rounded-md border border-border px-2.5 py-1.5 text-[11px] text-muted hover:bg-panel-2 hover:text-fg ${TOUCH_BUTTON}`}
              >
                Back
              </button>
              <button
                type="button"
                disabled={!durableAcknowledged || respond.pending}
                onClick={() => submitDecision(confirming, true)}
                className={`rounded-md border border-attention/50 bg-attention-fill/15 px-2.5 py-1.5 text-[11px] font-semibold text-attention-faint hover:bg-attention-fill/25 disabled:opacity-35 ${TOUCH_BUTTON}`}
              >
                Confirm {confirming.label.toLowerCase()}
              </button>
            </div>
          </div>
        )}

        {error && <div role="alert" className="mt-3 break-words text-[11px] leading-snug text-danger-soft">{error}</div>}
        {(delivery.status ?? status) && <div role="status" aria-live="polite" className="mt-3 text-[11px] leading-snug text-muted">{delivery.status ?? status}</div>}

        {/* The server refuses both of these to a read-and-answer session (remote-gate.ts), since a hostile
            relay can act as one, so the card names where to answer it rather than offering what cannot work. */}
        {readAndAnswerHost && <ReadAndAnswerCardNote className="mt-3 text-[12px] text-muted">This has to be answered on {readAndAnswerHost}.</ReadAndAnswerCardNote>}
        {delivery.actionsEnabled && !confirming && !responseAccepted && visibleDecisions.length > 0 && !readAndAnswerHost && !onPhoneBar && (
          <div className="mt-4 flex flex-wrap justify-start gap-2">
            {visibleDecisions.map((decision) => (
              <button
                key={decision.id}
                type={decision === primaryFormDecision ? "submit" : "button"}
                data-interaction-decision={decision.id}
                disabled={respond.pending}
                aria-describedby={decision.durable ? `${headingId}-scope-${decision.id}` : undefined}
                onClick={decision === primaryFormDecision ? undefined : () => submitDecision(decision)}
                className={decisionButtonClass(decision)}
              >
                {respond.pendingDecisionId === decision.id ? "Sending…" : decision.label}
                {decision.durable && <span className="sr-only">; persistent approval</span>}
              </button>
            ))}
            {visibleDecisions.filter((decision) => decision.durable).map((decision) => (
              <span key={`scope-${decision.id}`} id={`${headingId}-scope-${decision.id}`} className="sr-only">{decision.scope}</span>
            ))}
          </div>
        )}

        {/* THE CARD'S OWN WAY IN ON A PHONE. The bar is the composer's resting row, and the composer draws
            its prompt instead while it has focus or a draft: with a steer typed and nothing else, a waiting
            approval had no control anywhere (pullfrog on colinhacks/frizz#160). So the card keeps one, and
            it opens the same sheet the bar's ⌃ does. */}
        {onPhoneBar && delivery.actionsEnabled && !readAndAnswerHost && (
          <button
            type="button"
            data-phone-approval-open
            onClick={() => phoneApprovals?.open(record.id)}
            className="mt-4 flex h-11 w-full items-center justify-center rounded-[12px] border border-border-strong bg-panel text-[15px] font-semibold text-fg outline-none active:bg-hover focus-visible:ring-2 focus-visible:ring-focus-ink-50"
          >
            See choices
          </button>
        )}

        {!APPROVAL_KINDS.has(record.payload.kind) && <RequestMetadata record={record} />}
        </fieldset>
      </form>
    </article>
  )
}

// A finger's target wherever a card keeps its own buttons on a touch screen: a form or a URL request on a
// phone, whose answer is typed into the card, and every request in a tablet's pane. 44px, at 14px. (A
// phone's approvals are answered from its bottom bar instead: lib/phoneApprovals.)
const TOUCH_BUTTON = "pointer-coarse:min-h-11 pointer-coarse:px-3.5 pointer-coarse:text-[14px]"

function decisionButtonClass(decision: CanonicalInteractionDecision): string {
  const base = `rounded-md border px-2.5 py-1.5 text-[11px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus-ink-50 disabled:opacity-40 ${TOUCH_BUTTON}`
  if (decision.tone === "primary") return `${base} border-border-strong bg-panel-2 text-fg hover:bg-inset`
  if (decision.tone === "danger") return `${base} border-danger/35 bg-danger-fill/[0.07] text-danger-faint hover:bg-danger-fill/15`
  return `${base} border-border bg-panel text-muted hover:bg-panel-2 hover:text-fg`
}

function InteractionPayloadBody({
  record,
  instanceId,
  draft,
  setDraft,
  errors,
  autoFocus,
  large = false,
}: {
  record: InteractionRecord
  instanceId: string
  draft: InteractionDraft
  setDraft: (draft: InteractionDraft) => void
  errors: Record<string, string>
  autoFocus: boolean
  // The phone's reading size (lib/phoneApprovals): the card there is read, not clicked.
  large?: boolean
}) {
  const payload = record.payload
  const setValue = (id: string, value: InteractionDraftValue) => setDraft(updateInteractionDraft(draft, id, value))
  let content: ReactNode
  if (payload.kind === "command-approval" || payload.kind === "file-approval" || payload.kind === "permission-approval") {
    content = <ApprovalDetails payload={payload} large={large} />
  } else if (payload.kind === "mcp-elicitation-url") {
    content = <UrlElicitation url={payload.url} />
  } else {
    content = (
      <InteractionFields
        instanceId={instanceId}
        fields={payload.fields}
        draft={draft}
        setValue={setValue}
        errors={errors}
        autoFocus={autoFocus}
      />
    )
  }
  return (
    <>
      {"message" in payload && payload.message && <BoundedPlainText text={payload.message} large={large} />}
      <div className={("message" in payload && payload.message) ? "mt-3" : ""}>{content}</div>
    </>
  )
}

// An approval card names its own provider, source and scope in the body — the drawer only restated
// them, above the buttons, in front of the decision. For an MCP elicitation or an agent question it is
// the ONLY place `source.label` appears, which is how you learn WHICH server is asking, so it survives
// there — underneath the decision it belongs to rather than in front of it.
const APPROVAL_KINDS = new Set(["command-approval", "file-approval", "permission-approval"])

function BoundedPlainText({ text, large = false }: { text: string; large?: boolean }) {
  const long = text.length > 600 || text.split("\n").length > 6
  if (!long) return <div className={`whitespace-pre-wrap break-words leading-relaxed text-fg/80 ${large ? "text-[14px]" : "text-[12px]"}`}>{text}</div>
  return (
    <details className="rounded-md border border-border/70 bg-panel/60">
      <summary className="cursor-pointer px-2.5 py-2 text-[11px] text-muted outline-none focus-visible:inset-ring focus-visible:inset-ring-focus-ink-50">Request message</summary>
      <div data-scroll-view="one" className="max-h-52 overflow-auto border-t border-border/60 px-2.5 py-2 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-fg/80">{text}</div>
    </details>
  )
}

function UrlElicitation({ url }: { url: string }) {
  const href = safeHttpUrl(url, location.href)
  return (
    <div>
      <div className="text-[11px] font-medium text-fg">Open this page to continue</div>
      <code data-scroll-view="one" className="mt-1.5 block max-h-24 overflow-auto break-all rounded-md border border-border bg-bg/40 px-2.5 py-2 font-mono-keep text-[10.5px] text-fg/80">{url}</code>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-border bg-panel px-2.5 py-1.5 text-[11px] font-medium text-fg hover:bg-panel-2"
        >
          <ExternalLink aria-hidden="true" size={12} />
          Open page
        </a>
      ) : (
        <div role="alert" className="mt-1.5 break-words text-[11px] text-danger-soft">
          This request did not provide a safe http(s) URL.
        </div>
      )}
    </div>
  )
}

function RequestMetadata({ record }: { record: InteractionRecord }) {
  return (
    <details className="mt-3 border-t border-border/50 pt-2 text-[10.5px] text-muted-70">
      <summary className="cursor-pointer w-fit outline-none hover:text-muted focus-visible:ring-1 focus-visible:ring-focus-ink-50">Request details</summary>
      <dl className="mt-2 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt>Provider</dt><dd className="min-w-0 break-all text-fg/65">{interactionProviderLabel(record.provider.kind)}</dd>
        {record.provider.name && <><dt>Reported name</dt><dd className="min-w-0 break-all text-fg/65">{record.provider.name}</dd></>}
        {record.provider.version && <><dt>Reported version</dt><dd className="min-w-0 break-all text-fg/65">{record.provider.version}</dd></>}
        <dt>Source</dt><dd className="min-w-0 break-all text-fg/65">{interactionSourceLabel(record.source.kind)}</dd>
        {record.source.label && <><dt>Reported source</dt><dd className="min-w-0 break-all text-fg/65">{record.source.label}</dd></>}
        <dt>Scope</dt><dd className="min-w-0 break-all text-fg/65">This thread · this request</dd>
        {record.expiresAt && <><dt>Expires</dt><dd className="min-w-0 break-all text-fg/65">{record.expiresAt}</dd></>}
      </dl>
    </details>
  )
}

function InteractionFields({
  instanceId,
  fields,
  draft,
  setValue,
  errors,
  autoFocus,
}: {
  instanceId: string
  fields: readonly InteractionField[]
  draft: InteractionDraft
  setValue: (id: string, value: InteractionDraftValue) => void
  errors: Record<string, string>
  autoFocus: boolean
}) {
  const firstEditable = fields.findIndex((field) => !field.secret)
  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">Requested information</legend>
      <div className="flex min-w-0 flex-col gap-3">
        {fields.map((field, index) => (
          <InteractionFieldControl
            key={field.id}
            instanceId={instanceId}
            field={field}
            value={draft[field.id]}
            setValue={(value) => setValue(field.id, value)}
            error={errors[field.id]}
            autoFocus={autoFocus && index === firstEditable}
          />
        ))}
      </div>
    </fieldset>
  )
}

function InteractionFieldControl({
  instanceId,
  field,
  value,
  setValue,
  error,
  autoFocus: wantsFocus,
}: {
  instanceId: string
  field: InteractionField
  value: InteractionDraftValue | undefined
  setValue: (value: InteractionDraftValue) => void
  error?: string
  autoFocus: boolean
}) {
  // Never on a touch screen: outside a tap iOS leaves its keyboard down for a field focused by script, and the
  // focus lands while the thread is still sliding in, where it lets go of the page's height (lib/pageScrollLock).
  const autoFocus = !useTouchPrimary() && wantsFocus
  // The same request can be visible in Queue and the open thread drawer at once. Scope form ids to
  // this mounted card so both copies retain valid, unambiguous label/description associations.
  const baseId = `${instanceId}-${field.id}`
  const descriptionId = field.description ? `${baseId}-description` : undefined
  const errorId = error ? `${baseId}-error` : undefined
  const describedBy = [descriptionId, errorId].filter(Boolean).join(" ") || undefined
  const label = <>{field.label}{field.required && <span aria-hidden="true" className="ml-0.5 text-accent">*</span>}</>
  const commonClass = "mt-1 w-full min-w-0 rounded-md border border-border bg-bg/45 px-2.5 py-2 text-[12px] text-fg outline-none focus:border-accent focus:ring-1 focus:ring-focus-accent-40"
  let control: ReactNode
  if (field.secret) {
    control = <div className="mt-1 text-[11px] text-attention-soft-70">Use the secure fallback below.</div>
  } else if (field.input === "multiline") {
    control = (
      <textarea
        id={baseId}
        data-1p-ignore
        {...NO_AUTOFILL}
        value={typeof value === "string" ? value : ""}
        onChange={(event) => setValue(event.target.value)}
        required={field.required}
        minLength={field.minLength}
        maxLength={field.maxLength}
        aria-describedby={describedBy}
        aria-invalid={Boolean(error)}
        autoFocus={autoFocus}
        rows={4}
        className={`${commonClass} resize-y`}
      />
    )
  } else if (field.input === "text") {
    const type = field.format === "email" ? "email" : field.format === "uri" ? "url" : field.format === "date" ? "date" : "text"
    control = (
      <input
        id={baseId}
        name={field.id}
        type={type}
        value={typeof value === "string" ? value : ""}
        onChange={(event) => setValue(event.target.value)}
        required={field.required}
        minLength={field.minLength}
        maxLength={field.maxLength}
        placeholder={field.format === "date-time" ? "2026-07-13T12:00:00Z" : undefined}
        aria-describedby={describedBy}
        aria-invalid={Boolean(error)}
        autoFocus={autoFocus}
        className={commonClass}
      />
    )
  } else if (field.input === "number" || field.input === "integer") {
    control = (
      <input
        id={baseId}
        name={field.id}
        type="number"
        step={field.input === "integer" ? 1 : "any"}
        min={field.minimum}
        max={field.maximum}
        value={typeof value === "string" ? value : ""}
        onChange={(event) => setValue(event.target.value)}
        required={field.required}
        aria-describedby={describedBy}
        aria-invalid={Boolean(error)}
        autoFocus={autoFocus}
        className={commonClass}
      />
    )
  } else if (field.input === "boolean") {
    control = (
      <label htmlFor={baseId} className="mt-1 flex cursor-pointer items-center gap-2 rounded-md border border-border bg-bg/30 px-2.5 py-2 text-[12px] text-fg/85">
        <input
          id={baseId}
          name={field.id}
          type="checkbox"
          checked={value === true}
          onChange={(event) => setValue(event.target.checked)}
          aria-describedby={describedBy}
          autoFocus={autoFocus}
          className="accent-[var(--color-accent)]"
        />
        <span>{label}</span>
      </label>
    )
  } else if (field.input === "select") {
    control = (
      <select
        id={baseId}
        name={field.id}
        value={typeof value === "string" ? value : ""}
        onChange={(event) => setValue(event.target.value)}
        required={field.required}
        aria-describedby={describedBy}
        aria-invalid={Boolean(error)}
        autoFocus={autoFocus}
        className={commonClass}
      >
        <option value="">Choose an option…</option>
        {field.options.map((option, index) => <option key={index} value={String(index)}>{option.label}</option>)}
      </select>
    )
  } else if (field.input === "multi-select") {
    const selected = Array.isArray(value) ? value : []
    control = (
      <fieldset id={baseId} aria-describedby={describedBy} className="mt-1 rounded-md border border-border bg-bg/30 px-2.5 py-2">
        <legend className="px-1 text-[11px] font-medium text-fg/85">{label}</legend>
        <div className="flex flex-col gap-1.5">
          {field.options.map((option, index) => {
            const token = String(index)
            return (
              <label key={token} className="flex cursor-pointer items-start gap-2 text-[12px] text-fg/85">
                <input
                  type="checkbox"
                  name={field.id}
                  value={token}
                  checked={selected.includes(token)}
                  onChange={(event) => setValue(event.target.checked ? [...selected, token] : selected.filter((item) => item !== token))}
                  autoFocus={autoFocus && index === 0}
                  className="mt-0.5 accent-[var(--color-accent)]"
                />
                <span>{option.label}</span>
              </label>
            )
          })}
        </div>
      </fieldset>
    )
  }
  return (
    <div className="min-w-0">
      {field.secret
        ? <div className="text-[11px] font-medium text-fg/85">{label}</div>
        : field.input !== "boolean" && field.input !== "multi-select"
          ? <label htmlFor={baseId} className="block text-[11px] font-medium text-fg/85">{label}</label>
          : null}
      {field.description && <div id={descriptionId} className="mt-0.5 whitespace-pre-wrap break-words text-[10.5px] leading-snug text-muted">{field.description}</div>}
      {control}
      {error && <div id={errorId} role="alert" className="mt-1 text-[10.5px] text-danger-soft">{error}</div>}
    </div>
  )
}
