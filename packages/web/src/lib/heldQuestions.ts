import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react"
import { questionFenceBlocks, questionHandles, type AskedQuestion, type RegisteredQuestionView, type ThreadView } from "@frizz/shared"
import { createListeners } from "./listeners.ts"
import { sameContent } from "./transcript-sync.ts"

// A QUESTION SOMEBODY HAS STARTED ANSWERING KEEPS ITS CARD AND ITS WORDS UNTIL THEY ARE DONE WITH IT
// (plans/sign-off-file.md). A thread that keeps one sign-off file rewrites it whenever something changes, and its
// questions live there, so one could change its options or leave the page under the human's hands. Nothing else in
// Frizz does that: a question in a chat message is only ever answered, dismissed or withdrawn.
//
// "Started" is a pick, a word typed, a secret pasted, or the focus in the card (or its page open on a phone), read
// by the surface that draws it. From then on every surface in this tab draws the question as it read at that moment,
// and says so. It is an overlay on what the board says, never written to it: the hold ends with the answer, with the
// draft cleared and the focus gone, or with the page. The server takes an answer to either version (router
// settleQuestionAnswers).

/** A question as it is drawn. `superseded`: the file has moved on from it, to `now`, or to nothing when the worker
 *  took it out. */
export type DrawnQuestion = RegisteredQuestionView & { superseded?: { now?: AskedQuestion } }

const NONE: ReadonlyMap<string, RegisteredQuestionView> = new Map()
let held = NONE
const answering = new Map<object, readonly RegisteredQuestionView[]>()
const changed = createListeners()

function hold(next: ReadonlyMap<string, RegisteredQuestionView>): void {
  if (next.size === held.size && [...next].every(([id, q]) => held.get(id) === q)) return
  held = next
  changed.notify()
}

const asked = ({ superseded: _, ...q }: DrawnQuestion): RegisteredQuestionView => q

/** `owner` is answering these now. The first to start one decides which words are held; the last to stop lets go. */
export function answeringQuestions(owner: object, questions: readonly RegisteredQuestionView[]): void {
  if (questions.length > 0) answering.set(owner, questions)
  else if (!answering.delete(owner)) return
  const next = new Map<string, RegisteredQuestionView>()
  for (const list of answering.values()) for (const q of list) if (!next.has(q.id)) next.set(q.id, held.get(q.id) ?? asked(q))
  hold(next.size > 0 ? next : NONE)
}

/** Has somebody started answering this one in this tab? */
export const isBeingAnswered = (id: string): boolean => held.has(id)

/** Answer the newer words instead: what is typed or picked stays, wherever it still fits. */
export function answerNewerWords(q: DrawnQuestion): void {
  if (q.superseded?.now) hold(new Map(held).set(q.id, { ...asked(q), spec: q.superseded.now }))
}

/** Take the card away at once, whoever is answering it: the human closed one the worker had withdrawn. */
export function letGoOfQuestion(id: string): void {
  for (const [owner, list] of answering) if (list.some((q) => q.id === id)) answering.set(owner, list.filter((q) => q.id !== id))
  if (!held.has(id)) return
  const next = new Map(held)
  next.delete(id)
  hold(next)
}

/** The thread as its surfaces draw it: the board's own copy, but for the questions being answered here. The same
 *  object while none of them has moved. */
export function withHeldQuestions<T extends Pick<ThreadView, "questions" | "closedQuestions" | "signOffFile">>(thread: T, holding: ReadonlyMap<string, RegisteredQuestionView> = held): T {
  if (thread.signOffFile === undefined || holding.size === 0) return thread
  const open = thread.questions ?? []
  let moved = false
  const questions = open.map((q): DrawnQuestion => {
    const was = holding.get(q.id)
    if (!was || sameContent(was.spec, q.spec)) return q
    moved = true
    return { ...q, spec: was.spec, superseded: { now: q.spec } }
  })
  // Only one the worker took back. An answer or a dismissal is the human's own, and closes the card.
  const back = (thread.closedQuestions ?? []).flatMap((q) => {
    const was = q.state === "withdrawn" && q.movedTo === undefined ? holding.get(q.id) : undefined
    return was ? [{ ...was, superseded: {} } satisfies DrawnQuestion] : []
  })
  if (!moved && back.length === 0) return thread
  const ids = new Set(back.map((q) => q.id))
  return {
    ...thread,
    questions: [...questions, ...back].sort((a, b) => (a.askedAt < b.askedAt ? -1 : a.askedAt > b.askedAt ? 1 : 0)),
    closedQuestions: thread.closedQuestions?.filter((q) => !ids.has(q.id)),
  }
}

export function useHeldQuestions<T extends ThreadView | undefined>(thread: T): T {
  const holding = useSyncExternalStore(changed.subscribe, () => held)
  return useMemo(() => (thread ? withHeldQuestions(thread, holding) : thread), [thread, holding])
}

export function useHeldQuestionsOf(threads: readonly ThreadView[]): readonly ThreadView[] {
  const holding = useSyncExternalStore(changed.subscribe, () => held)
  return useMemo(() => (holding.size === 0 ? threads : threads.map((t) => withHeldQuestions(t, holding))), [threads, holding])
}

/** This surface is answering `questions`, for as long as it is mounted. */
export function useAnswering(questions: readonly RegisteredQuestionView[]): void {
  const owner = useRef({}).current
  useLayoutEffect(() => answeringQuestions(owner, questions), [owner, questions])
  useEffect(() => () => answeringQuestions(owner, []), [owner])
}

// ---- THE FOCUS ----

let focused: string | undefined
const readFocus = () => {
  const card = document.activeElement?.closest<HTMLElement>("[data-question-id], [data-questions-feed-card]")
  return card?.dataset.questionId ?? card?.dataset.questionsFeedCard
}

function subscribeFocus(listener: () => void): () => void {
  let timer = 0
  const read = () => {
    const now = readFocus()
    if (now === focused) return
    focused = now
    listener()
  }
  // Moving between two controls of one card takes the focus off the page for a moment, which is not leaving it.
  const leave = () => {
    clearTimeout(timer)
    timer = window.setTimeout(read)
  }
  focused = readFocus()
  document.addEventListener("focusin", read)
  document.addEventListener("focusout", leave)
  return () => {
    clearTimeout(timer)
    document.removeEventListener("focusin", read)
    document.removeEventListener("focusout", leave)
  }
}

/** The question whose card holds the focus. */
export const useFocusedQuestion = (): string | undefined => useSyncExternalStore(subscribeFocus, () => focused, () => undefined)

// ---- THE SIGN-OFF'S OWN TEXT ----

/** The text's blocks, a fence whole however many blank lines it holds. `id`: the question a block asks. */
function blocksOf(text: string): { text: string; start: number; end: number; id?: string }[] {
  const asks = questionFenceBlocks(text)
  const out: ReturnType<typeof blocksOf> = []
  let from: number | undefined
  let end = 0
  let at = 0
  let fence: string | undefined
  const close = () => {
    if (from === undefined) return
    const ask = asks.find((block) => block.start < end && block.end > from!)
    out.push({ text: text.slice(from, end), start: from, end, ...(ask && ask.read.form !== "invalid" ? { id: ask.read.id.toLowerCase() } : {}) })
    from = undefined
  }
  for (const line of text.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence === undefined && !line.trim()) close()
    else {
      from ??= at
      end = at + line.length
      if (fence === undefined) fence = mark
      else if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = undefined
    }
    at += line.length + 1
  }
  close()
  return out
}

/** The new text with the questions in `ids` that it no longer asks put back where the drawn one asked them: beside the
 *  nearest block that is still there, under it or over it as it was. */
export function keepAskedQuestions(drawn: string, text: string, ids: Iterable<string>): string {
  let out = text
  const was = blocksOf(drawn)
  for (const id of ids) {
    const at = was.findIndex((block) => block.id === id)
    if (at < 0) continue
    const now = blocksOf(out)
    if (now.some((block) => block.id === id)) continue
    const same = (block: (typeof was)[number]) => now.find((b) => (block.id ? b.id === block.id : b.text === block.text))
    const over = was.slice(0, at).reverse().map(same)
    const under = was.slice(at + 1).map(same)
    const [up, down] = [over, under].map((blocks) => blocks.findIndex(Boolean))
    if (down! >= 0 && (up! < 0 || down! < up!)) {
      const put = under[down!]!.start
      out = `${out.slice(0, put)}${was[at]!.text}\n\n${out.slice(put)}`
    } else {
      const put = over[up!]?.end ?? out.length
      out = `${out.slice(0, put).trimEnd()}\n\n${was[at]!.text}${out.slice(put)}`
    }
  }
  return out.replace(/^\n+/, "")
}

/** The surface's messages with the sign-off still asking what is being answered here. Every such question, and not
 *  only one the board says was taken back: the chat's copy of the file can arrive before the board's word on it. */
export function useKeptQuestions<M extends { text: string; parts?: { kind: string }[]; signOffFile?: number }>(messages: M[], questions: readonly RegisteredQuestionView[]): M[] {
  const drawn = useRef<string | undefined>(undefined)
  const kept = useRef<M | undefined>(undefined)
  const holding = useSyncExternalStore(changed.subscribe, () => held)
  const ids = questions.flatMap((q) => (holding.has(q.id) ? questionHandles(q.spec).map((h) => h.toLowerCase()) : [])).join(" ")
  return useMemo(() => {
    const at = messages.findLastIndex((m) => m.signOffFile !== undefined)
    if (at < 0) {
      drawn.current = undefined
      return messages
    }
    const file = messages[at]!
    const text = ids && drawn.current !== undefined ? keepAskedQuestions(drawn.current, file.text, ids.split(" ")) : file.text
    drawn.current = text
    if (text === file.text) return messages
    const made = { ...file, text, ...(file.parts ? { parts: [{ kind: "text", text }] } : {}) }
    if (!sameContent(kept.current, made)) kept.current = made
    const out = [...messages]
    out[at] = kept.current!
    return out
  }, [messages, ids])
}
