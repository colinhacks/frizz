import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { createListeners } from "./listeners.ts"

// ONE SEND PER SURFACE (maintainer 2026-10-11).
//
// A surface — a queue card, or a thread's drawer / full page — draws question cards in several places
// and one prompt box under them. The answers staged on those cards and the words in the box now leave
// together, as one turn, through the prompt box's Send. Two things have to cross the tree for that:
//
//   · DOWN to the prompt box: what is staged. Registered questions already share their state through
//     RegisteredAnsweringContext; the fenced ones (```question blocks in a message) are held by the
//     surface's useLiveAnswering, and reach the box through `fenced` here.
//   · UP from the prompt box: the send itself. Enter inside a card's own text box, and the queue card's
//     card-level Enter, must be the SAME send as the button — so the box registers its send on the
//     surface's `composer` handle, and every one of those calls it.
//
// A surface with no prompt box registered (a phone thread page, whose bar has its own answer sheet; a
// stack mounted with no scope above it) has no handle to call, and its cards keep their own send and
// their own "Send answers" button. That fallback is what makes this safe to adopt surface by surface.

/** The fenced answers staged on a surface, ready to ride a send. */
export interface FencedTake {
  /** The answers in their wire form (lib/answering composeAnswerWire). */
  wire: string
  /** Clear the staged picks and drafts — the send has committed locally. */
  onOptimistic: () => void
  /** The send was refused: put them back. */
  onRollback: () => void
}

export interface ComposerSendOptions {
  /** The words are a reply and nothing else: a leading `/fork`, `/btw`, `/login` or `/logout` is sent as
   *  text rather than run. For the phone answer sheet's note, which is written as a note on the answers
   *  (RegisteredAnswerSheet), so a slash there must not turn the Send into a command that leaves them
   *  unsent. */
  literal?: boolean
}

/** The surface's prompt box, once mounted: the one send. A tiny external store rather than a ref, so a
 *  card can also ASK whether there is one (it decides whether the card still draws its own button). */
export class ComposerSendHandle {
  private send: ((options?: ComposerSendOptions) => void) | null = null
  private listeners = createListeners()
  /** Called by the prompt box on mount with its send, and with null on unmount. */
  set(send: ((options?: ComposerSendOptions) => void) | null): void {
    if (this.send === send) return
    const had = this.send !== null
    this.send = send
    if (had !== (send !== null)) this.listeners.notify()
  }
  /** Send through the prompt box. False when there is none — the caller sends its own way. */
  run(options?: ComposerSendOptions): boolean {
    if (!this.send) return false
    this.send(options)
    return true
  }
  present = (): boolean => this.send !== null
  subscribe = (listener: () => void): (() => void) => this.listeners.subscribe(listener)
}

// THE REST'S RECOMMENDED VERB, which Enter in an EMPTY prompt box presses (maintainer 2026-12-04). The button the card draws registers its own click here while it is drawn, so Enter
// can only ever press a button the reader can see, through that button's own path: the pin question, the
// session confirmation and the queue's exit all come with it. Whoever claimed last holds it, and a release
// clears it only for its own claim, so a card unmounting after its successor mounted takes nothing away.
//
// ENTER PRESSES IT FROM ANYWHERE IN THE THREAD, not only from the box (2026-12-18): a click into the
// transcript takes the focus there, and Enter did nothing until the box was clicked again. The surface's own
// key handler presses it (lib/sendNowKey), and asks the box first (`gate`), since what stops it is the box's
// to know: words, staged answers or comments waiting to be sent, and a question still open.
export class RecommendedActionHandle {
  private action: (() => void) | null = null
  private free: (() => boolean) | null = null
  private listeners = createListeners()
  claim(action: () => void): () => void {
    this.action = action
    this.listeners.notify()
    return () => {
      if (this.action !== action) return
      this.action = null
      this.listeners.notify()
    }
  }
  /** Called by the prompt box on mount: is a plain Enter free to press it right now? */
  gate(free: () => boolean): () => void {
    this.free = free
    return () => { if (this.free === free) this.free = null }
  }
  /** Press it. False when no card draws one. */
  run(): boolean {
    if (!this.action) return false
    this.action()
    return true
  }
  /** Press it for an Enter that landed outside the prompt box. False when the box has something of its own
   *  to send, or there is no box to ask (a phone's bar, a read-and-answer session). */
  runFromSurface(): boolean {
    return this.free?.() === true && this.run()
  }
  present = (): boolean => this.action !== null
  subscribe = (listener: () => void): (() => void) => this.listeners.subscribe(listener)
}

/** Register `action` as this surface's recommended verb while `active`. Through a ref, so the claim holds
 *  across renders and always presses the newest closure. */
export function useRecommendedAction(action: () => void, active: boolean): void {
  const handle = useContext(SendScopeContext)?.recommended
  const ref = useRef(action)
  ref.current = action
  useEffect(() => {
    if (!handle || !active) return
    return handle.claim(() => ref.current())
  }, [handle, active])
}

/** Is a recommended verb drawn on this surface? */
export function useRecommendedPresent(handle: RecommendedActionHandle | undefined): boolean {
  return useSyncExternalStore(handle?.subscribe ?? never, handle?.present ?? absent, absent)
}

export interface SendScope {
  composer: ComposerSendHandle
  /** The rest's recommended verb (Mark as done, Snooze), which Enter presses while the prompt box is empty. */
  recommended: RecommendedActionHandle
  /** The prompt box's send for the to-do list (AwaitingSteps) and the phone's answer sheet
   *  (RegisteredAnswerSheet), registered on EVERY surface, the phone bar's included. On the desktop it is
   *  the same send as `composer`; the phone bar registers it alone, since its cards are read-only and
   *  answer in the sheet. So a tick report, the staged answers and the words in the box always leave as
   *  one reply, through the one function that builds it (ThreadComposerBox `send`): until 2026-12-02 the
   *  list's Send on a phone built a reply of its own and left the bar's words and attachment behind, and
   *  until 2026-12-09 the sheet's did the same with the answers. */
  reply: ComposerSendHandle
  /** How many fenced question blocks carry an answer. */
  fencedCount: number
  takeFenced: () => FencedTake | null
}

export const SendScopeContext = createContext<SendScope | null>(null)

// THE HANDLE ALONE, for a reader that asks only whether the prompt box sends. Every transcript message
// asks that (usePromptBoxSends), and the scope above is a new object whenever the staged answers or the
// transcript move, so a message that read the scope rendered again on every push, through its memo:
// over one scripted turn the memo let 18 renders through and the message body rendered 57 times
// (2026-11-10; lib/sameWhileEqual.ts has the whole measurement). The handle is one object for the
// surface's life, so this context's value never changes.
export const ComposerSendContext = createContext<ComposerSendHandle | null>(null)

/** One handle for the life of the surface. Created BEFORE useLiveAnswering, which sends through it. */
export function useComposerSendHandle(): ComposerSendHandle {
  return useState(() => new ComposerSendHandle())[0]
}

export function useSendScope(composer: ComposerSendHandle, fenced: { stagedCount: number; takeAnswers: () => FencedTake | null }): SendScope {
  const { stagedCount, takeAnswers } = fenced
  const reply = useComposerSendHandle()
  const recommended = useState(() => new RecommendedActionHandle())[0]
  // The newest `takeAnswers`, behind one function for the surface's life: it is rebuilt on every change to
  // the transcript, and the scope is a context the whole transcript reads, so handing it over as it is
  // re-rendered every reader several times a second on a running thread (2026-12-18). It is only ever
  // called by a send, after the render that drew the answers it takes.
  const take = useRef(takeAnswers)
  useLayoutEffect(() => { take.current = takeAnswers }, [takeAnswers])
  const takeFenced = useCallback(() => take.current(), [])
  return useMemo(() => ({ composer, reply, recommended, fencedCount: stagedCount, takeFenced }), [composer, reply, recommended, stagedCount, takeFenced])
}

/** Is a prompt box registered on this handle? For the component that OWNS the scope, which sits above
 *  its own provider and so cannot read the context. */
export function useComposerSendPresent(composer: ComposerSendHandle): boolean {
  return useSyncExternalStore(composer.subscribe, composer.present, absent)
}

const never = () => () => {}
const absent = () => false

/** Does this surface's prompt box send the staged answers? When it does, no card draws a Send of its own. */
export function usePromptBoxSends(): boolean {
  const composer = useContext(ComposerSendContext)
  return useSyncExternalStore(composer?.subscribe ?? never, composer?.present ?? absent, absent)
}

/** The surface's prompt box send, the phone bar's included (`reply`), or null where no prompt box is
 *  mounted. The phone's answer sheet sends through it, and draws its note box (that box's draft) only
 *  when there is one. */
export function usePromptBoxReply(): ComposerSendHandle | null {
  const reply = useContext(SendScopeContext)?.reply ?? null
  const present = useSyncExternalStore(reply?.subscribe ?? never, reply?.present ?? absent, absent)
  return present ? reply : null
}
