import type { KeyboardEvent as ReactKeyboardEvent } from "react"
import { backendFollowUps } from "@frizz/shared"
import { isTouchPrimary } from "./touch.ts"

export type ComposerKeyboardEvent = {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  // React's synthetic KeyboardEvent omits this DOM field from its type, though its native event
  // exposes it. Undefined is safely treated as not composing.
  isComposing?: boolean
  // Deprecated DOM field, but it is the only reliable IME signal on WebKit: Safari can deliver the
  // Enter that CONFIRMS an IME candidate with isComposing=false and keyCode=229, which would submit
  // the message mid-composition without this guard. Chromium/Firefox set isComposing correctly.
  keyCode?: number
}

// THREE ENTER KEYS, the same in every box (maintainer 2026-08-26: "an option for a new line, an
// option for a regular enqueued message, an option for a forced sent message"):
//
//   Enter               → the ordinary send (queued behind the worker's current turn if it has one)
//   Shift-Enter         → a newline (Option-Enter too — the browser default, repaired on macOS Chrome)
//   ⌘/Ctrl-Enter        → the FORCED send: interrupt-and-send where a worker is mid-turn, otherwise
//                         just a send. With the box EMPTY it presses Send now under the queued
//                         messages instead (maintainer 2026-10-19; lib/sendNowKey)
//
// Ctrl is ⌘'s Windows/Linux twin throughout the app (⌘K / Ctrl-K, ⌘I / Ctrl-I), so it is the forced
// chord there and never a newline. The staged-answer box and the typed interaction form send on both
// Enter and the forced chord — a question card exists while the worker waits, so there is nothing to
// interrupt and "send now" and "send" are the same act.
//
// ON A TOUCH SCREEN, RETURN IS A NEWLINE IN EVERY MULTI-LINE BOX (#94): the prompt boxes, a question's
// answer, the Goal, a transcript comment, a snooze's prompt, a permission form's long field. A phone's
// keyboard has no Shift-Enter a thumb can reach, so an Enter that sends left a phone no way to start a
// second line, and a Return pressed out of habit sent a half-written message. The box's own button sends.
// A one-line input, a ticked checkbox and a picked option have no newline to give, so Enter stays the send
// there. What decides is the element the key was typed in, read here (`boxKey`), so no box can be given a
// different Enter by its caller.
//
// The forced chord still sends on a touch screen, so an iPad with a keyboard keeps ⌘-Enter. It is the
// FORCED send there as everywhere: on a running Claude turn it interrupts, and the Send button queues.
//
// Two Enters are not this file's, on a touch screen or off it: the open `/` menu takes a plain Enter as
// "accept" ahead of the box (SlashTypeahead), and a thread title is one line, whose Enter commits it though
// its editor is a textarea (hooks/useThreadRename).

/** A key typed in some box, with whether that box has a newline to give. `boxKey` is the only maker. */
export type BoxKeyboardEvent = ComposerKeyboardEvent & { multiline: boolean }

/** The key as the predicates below read it, off the DOM or the React event. */
export function boxKey(event: KeyboardEvent | ReactKeyboardEvent): BoxKeyboardEvent {
  const native = "nativeEvent" in event ? event.nativeEvent : event
  return {
    key: native.key,
    altKey: native.altKey,
    ctrlKey: native.ctrlKey,
    metaKey: native.metaKey,
    shiftKey: native.shiftKey,
    isComposing: native.isComposing,
    keyCode: native.keyCode,
    multiline: (native.target as Element | null)?.tagName === "TEXTAREA",
  }
}

function returnIsNewline(event: BoxKeyboardEvent, touch: boolean): boolean {
  return touch && event.multiline && !event.metaKey && !event.ctrlKey
}

function isEnter(event: ComposerKeyboardEvent): boolean {
  return event.key === "Enter"
    && !event.altKey
    && !event.shiftKey
    && !event.isComposing
    && event.keyCode !== 229
}

/**
 * Submit only an unmodified, non-IME Enter when the composer can actually send. Shift-Enter and
 * Option-Enter fall through to the textarea's browser default and insert a newline; ⌘/Ctrl-Enter is
 * the forced send (see shouldInterruptSubmitComposerEnter). On a touch screen Enter is a newline.
 */
export function shouldSubmitComposerEnter(event: BoxKeyboardEvent, canSubmit: boolean, touch = isTouchPrimary()): boolean {
  return canSubmit && isEnter(event) && !returnIsNewline(event, touch) && !event.metaKey && !event.ctrlKey
}

/**
 * FORCED SEND — ⌘/Ctrl-Enter in a thread composer. The caller decides what "forced" means: with a
 * worker mid-turn it is interrupt-and-send (the message is read now instead of when the current
 * command finishes); with nothing to interrupt it is an ordinary send, so the chord never goes dead.
 * `canSubmit` is the same gate as the ordinary send.
 */
export function shouldInterruptSubmitComposerEnter(event: ComposerKeyboardEvent, canSubmit: boolean): boolean {
  return canSubmit && isForcedSendChord(event)
}

/**
 * The forced chord itself — ⌘/Ctrl-Enter, not Shift or Option, not an IME confirmation — whatever
 * answers it. A prompt box with something in it answers it with its forced send; with nothing in it the
 * chord is Send now's under the queued messages (lib/sendNowKey).
 */
export function isForcedSendChord(event: ComposerKeyboardEvent): boolean {
  return isEnter(event) && (event.metaKey || event.ctrlKey)
}

/**
 * Whether the forced chord may INTERRUPT at all on this thread — the policy behind the keystroke.
 * Only a running broker-backed Claude turn can be preempted: the SDK interrupt aborts the turn and
 * (since the query declares `perTaskStopAffordance`, 2026-09-24) spares its sub-agents. Codex is
 * excluded because its app-server owns the steer-vs-start decision and a follow-up STEERS the running
 * turn — Frizz never sends `turn/interrupt` for a message, and a `spawn_agent` child would die with
 * an interrupted turn. An ACP agent has no steer, so a follow-up queues behind the running turn, and
 * `session/cancel` is reserved for ending the thread. On both, ⌘-Enter is a plain send.
 */
export function canInterruptAndSend(thread: { runtime?: string; backend?: string } | undefined): boolean {
  return thread?.runtime === "running" && backendFollowUps(thread.backend).interrupt
}

/**
 * The staged-answer counterpart, for the free-text box inside a ```question card, the card around
 * it, and the typed interaction form. Enter AND ⌘/Ctrl-Enter send (nothing there can be
 * interrupted, so the two are one act); Shift/Option-Enter stay newlines, and so does Enter in a
 * textarea on a touch screen. The caller owns the "anything staged to send" gate.
 */
export function shouldSubmitStagedEnter(event: BoxKeyboardEvent, touch = isTouchPrimary()): boolean {
  return isEnter(event) && !returnIsNewline(event, touch)
}

/** The same two keys where no text box has the focus: a dialog's default button (lib/dialogDefault) and
 *  the send a pick arms (lib/pickEnter). Both stand down for a focused textarea before they ask. */
export function isSubmitEnter(event: ComposerKeyboardEvent): boolean {
  return isEnter(event)
}

/**
 * Chromium on macOS can report Option-Enter without applying textarea's usual line break. Let the
 * keydown default run first, then restore the newline only if the DOM value stayed unchanged.
 */
export function shouldRestoreOptionEnterNewline(event: ComposerKeyboardEvent): boolean {
  return event.key === "Enter"
    && event.altKey
    && !event.ctrlKey
    && !event.metaKey
    && !event.isComposing
}
