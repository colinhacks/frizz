import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { createListeners } from "./listeners.ts"

// A CONTROL WHOSE TARGET CAN CHANGE UNDER THE FINGER ANSWERS ONLY WHAT WAS ON SCREEN WHEN THE PRESS BEGAN.
// The phone's approval bar answers "the oldest waiting request", so what its pills approve changes with
// nobody touching it: an older request answered on the desktop or withdrawn by the worker, the bar stepping
// to the next request after a send, a request replacing the prompt row, a sheet over the bar sliding away.
// A tap already on its way when that happens lands on a control that now approves something nobody read.
// So a guarded press counts only when it BEGAN after its target had been on screen, uncovered, for
// STEADY_SETTLE_MS: long enough to see the change and pull back. The control also draws as disabled for
// that long, so the change reads as a change. (Firefox holds its install and download buttons the same way,
// for the same reason.)
//
// "Began" is the pointerdown that starts the press, which a capture listener on the window sees before any
// handler. A click with no pointer behind it (Enter or Space on a focused button, `detail` 0) began when it
// fires. So did one whose last pointerdown is over a second old: a touch held that long is a long press and
// fires no click, and a mouse released over a control that replaced the one it went down on clicks their
// common ancestor, not the new control.
export const STEADY_SETTLE_MS = 500
const STALE_PRESS_MS = 1_000

let pressedAt = Number.NEGATIVE_INFINITY
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => { pressedAt = performance.now() }, { capture: true, passive: true })
}

// A phone sheet leaving uncovers whatever sat under it, which a finger aimed at the sheet's own footer
// (its Send, its Cancel) now lands on: the bar's pills sit exactly there. MobileBottomSheet reports it.
let layerLeftAt = Number.NEGATIVE_INFINITY
const layerListeners = createListeners()
export function noteLayerLeft(): void {
  layerLeftAt = performance.now()
  layerListeners.notify()
}

/** The rule itself: a press counts once its target has been steady for the settle time when it began. */
export function pressCounts({ pressAt, steadySince, settleMs = STEADY_SETTLE_MS }: { pressAt: number; steadySince: number; settleMs?: number }): boolean {
  return pressAt >= steadySince + settleMs
}

/** When the click now firing began: its pointerdown, or now for a click no recent pointer started. */
export function pressStart(event: { detail: number }, now: number, lastPointerDown: number): number {
  return event.detail === 0 || now - lastPointerDown > STALE_PRESS_MS ? now : lastPointerDown
}

/** Guard a control whose `target` (the id of what it acts on) can change while it is on screen. `armed` is
 *  false while it settles; `counts(event)` is the check every guarded click makes before it acts. */
export function useSteadyPress(target: string): { armed: boolean; counts: (event: { detail: number }) => boolean } {
  const sinceRef = useRef(Number.POSITIVE_INFINITY)
  const [armed, setArmed] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const settle = useCallback(() => {
    sinceRef.current = performance.now()
    setArmed(false)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setArmed(true), STEADY_SETTLE_MS)
  }, [])
  // Layout, not passive: a click can be dispatched between a commit and its passive effects.
  useLayoutEffect(settle, [target, settle])
  useEffect(() => {
    const unsubscribe = layerListeners.subscribe(settle)
    return () => {
      unsubscribe()
      clearTimeout(timerRef.current)
    }
  }, [settle])
  const counts = useCallback((event: { detail: number }) => {
    const now = performance.now()
    return pressCounts({ pressAt: pressStart(event, now, pressedAt), steadySince: Math.max(sinceRef.current, layerLeftAt) })
  }, [])
  return { armed, counts }
}
