import { useCallback, useEffect, useRef, useState } from "react"

// BACK CLOSES THE SHEET FIRST — a phone's back gesture (Android's edge swipe, the browser's own button)
// must dismiss whatever is floating over the page before it leaves the page. The thread under a phone
// sheet is already a history entry of its own (lib/router pushes one per opened thread layer), so a
// sheet that took no entry of its own would let Back skip straight past it and close the thread, with
// the sheet still up for the 200ms the drawer takes to slide away.
//
// So a sheet PUSHES ONE SAME-URL ENTRY while it is mounted, tagged with a token, and closes when the
// history moves off that entry. Three rules keep it from leaking entries or stepping on the router:
//
//   · SAME URL, router state copied. react-router keeps `{usr, key, idx}` in history.state; the entry
//     carries the router's current values plus our tag, so when Back lands on the router's entry the
//     router sees the location it already has and changes nothing (routes.tsx re-applies the URL only
//     when the PATHNAME changes). Written behind the router's back on purpose: its own navigate()
//     REPLACES on a same-path push, which is exactly the entry this needs.
//   · EVERY OTHER CLOSE GOES THROUGH BACK TOO. A scrim tap, Escape or an action row pops our own entry
//     (`dismiss`), and the popstate is what closes the sheet — so there is one close path, and the entry
//     is gone by the time the caller unmounts. `dismiss(then)` runs `then` only after the pop has
//     landed: an action that itself navigates (Mark as done closes the thread, which REPLACES the
//     current entry) must replace the thread's entry, not the sheet's, or Back would reopen the thread.
//     By then the tap is over, so `then` never brings up a field: iOS raises its keyboard only for a focus
//     made inside the tap (lib/focusInTap.ts). An act that needs typing is a page of the sheet instead.
//   · NEVER POP AN ENTRY THAT IS NOT OURS. Every `back()` is guarded on the tag still being on top, so a
//     navigation that already replaced it (the thread closing under the sheet) is not answered with a
//     second, wrong step back.
//
// The drawer layers that stack over a phone thread (the file reader, the frizz doc, a sub-agent, a
// background shell) take an entry the same way — `useBackClosesLayer` below — so Back peels them one at
// a time too. They share this file's tag and counter, so every entry either kind pushes is ordered
// against every other.
//
// The counter starts at the clock rather than at 0 because history.state OUTLIVES a reload: an entry
// tagged 5 by the previous document is still in the stack, and a fresh count from 1 would read it as
// pushed ABOVE this document's layers.
let seq = Date.now()
// The tokens whose layer is on screen. An entry tagged with any other token is STALE: its layer is gone,
// and nothing but `stepOffStaleLayerEntries` will ever come off it. A previous document's tokens are never
// in here, since no layer survives a document load.
const liveTokens = new Set<number>()

type LayerHistoryState = { frizzLayer?: number } | null

function currentToken(): number | undefined {
  return (history.state as LayerHistoryState)?.frizzLayer
}

function onStaleLayerEntry(): boolean {
  const token = currentToken()
  return token !== undefined && !liveTokens.has(token)
}

// The Navigation API, as far as this file needs it (TypeScript's DOM types have none of it yet).
type NavigationLike = EventTarget & { canGoForward: boolean; currentEntry: { index: number } | null }
type EntryChange = Event & { navigationType: string | null; from: { index: number } }

function navigationApi(): NavigationLike | undefined {
  return (window as { navigation?: NavigationLike }).navigation
}

/**
 * BACK NEVER STOPS ON A STALE LAYER ENTRY. It has the page's own URL and nothing to close, so a Back that
 * lands on it, or leaves it, does nothing visible. Entries go stale in the middle of the history, where
 * nothing can remove them:
 *
 *   · a link inside a layer, or a toast or notification over it, opens another thread, and that thread's
 *     own entry is pushed on top before the layer can take its entry off;
 *   · a reload with a layer up restores its entry with no layer to own it;
 *   · Back closes a layer, and Forward returns to its entry.
 *
 * So the rule is asked where every one of them shows, the POP: one that lands on a stale entry goes on the
 * way it was going. That covers the browser's own Back, an edge swipe, Android's button, the phone thread
 * header's ← and every `history.back()` in the app, because all of them arrive here. The router ignores
 * the extra pop (routes.tsx re-applies the URL only when it changes), and the entry below a stale one is
 * always the page it was pushed over, so going on can never leave Frizz.
 *
 * FORWARD goes on to what lies past the entry, and returns to the page when nothing does. Telling it from
 * Back takes the Navigation API; a browser without one (iOS before 26.2) returns to the page either way,
 * so there Forward does not get past a stale entry, and Back always does.
 *
 * main.tsx calls this once, at boot, before anything can push: the document may have loaded ON one.
 */
export function stepOffStaleLayerEntries(): void {
  let forward = false
  const navigation = navigationApi()
  navigation?.addEventListener("currententrychange", (event) => {
    const { navigationType, from } = event as EntryChange
    forward = navigationType === "traverse" && from.index < (navigation.currentEntry?.index ?? -1)
  })
  window.addEventListener("popstate", () => {
    if (!onStaleLayerEntry()) return
    if (forward && navigation?.canGoForward) history.forward()
    else history.back()
  })
  if (onStaleLayerEntry()) history.back()
}

/**
 * Run `then` when the Back the caller is about to ask for has landed. Not on the first popstate: a pop
 * onto a stale entry is stepped on from, and a push in between would be what the next step pops.
 */
export function afterBack(then: () => void): void {
  const onPop = () => {
    if (onStaleLayerEntry()) return
    window.removeEventListener("popstate", onPop)
    then()
  }
  window.addEventListener("popstate", onPop)
}

// One same-URL entry carrying the router's state (so react-router sees the location it already has)
// plus a fresh tag. Returns the tag.
function pushLayerEntry(): number {
  const token = ++seq
  const base = history.state && typeof history.state === "object" ? history.state : {}
  history.pushState({ ...base, frizzLayer: token }, "")
  liveTokens.add(token)
  return token
}

// A LAYER OPENED WHILE ANOTHER'S BACK IS ON ITS WAY WAITS FOR IT TO LAND before it takes its entry. The
// Back is a task away, and an entry pushed in between was the one it popped: the comment sheet's Ask aside
// is accepted, the answer's sheet comes up and pushes, then the comment sheet's own Back lands on the
// answer's entry and closes it, and the comment's entry is left for the next Back, which closed the thread
// (review on colinhacks/frizz#265). Only `useBackDismiss` layers count: theirs is the Back a dismissal asks
// for, and it always lands (or its fallback finishes it).
let backsInFlight = 0
const whenBacksLand: (() => void)[] = []
function backLanded(): void {
  backsInFlight = Math.max(0, backsInFlight - 1)
  if (backsInFlight === 0) for (const push of whenBacksLand.splice(0)) push()
}

export function useBackDismiss(onDismissed: () => void): (then?: () => void) => void {
  const dismissedRef = useRef(onDismissed)
  dismissedRef.current = onDismissed
  const tokenRef = useRef(0)
  const doneRef = useRef(false)
  const thenRef = useRef<(() => void) | null>(null)
  // A pop that never arrives (a browser that ignores back() on an entry it considers its own) must not
  // leave the sheet stuck open; the fallback finishes it by hand.
  const fallbackRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // This layer's own Back is counted in `backsInFlight` until it lands, once.
  const inFlightRef = useRef(false)
  const landed = useCallback(() => {
    if (!inFlightRef.current) return
    inFlightRef.current = false
    // Landed on an entry a closed layer left behind, the Back is still going: stepOffStaleLayerEntries
    // steps on past it, and an entry pushed now is the one that step pops. Wait for where it stops.
    if (onStaleLayerEntry()) afterBack(backLanded)
    else backLanded()
  }, [])

  const finish = useCallback(() => {
    if (doneRef.current) return
    doneRef.current = true
    clearTimeout(fallbackRef.current)
    landed()
    dismissedRef.current()
    const then = thenRef.current
    thenRef.current = null
    then?.()
  }, [])

  // ONE BACK PER LAYER. A second dismissal before the first Back has landed (a sheet whose send was
  // accepted and whose request then left the list, in one breath) asked for a second Back, which popped
  // the entry UNDER this layer: on a phone that closed the thread, and on a page with nothing under it,
  // left the app (2026-12-02, the phone's approval sheet). The pending one finishes them both. An owner
  // that unmounts the layer while that Back is still on its way is the same second Back, so the unmount
  // asks for none either.
  const backingRef = useRef(false)

  useEffect(() => {
    let token = 0
    let gone = false
    const onPop = () => {
      if (currentToken() !== token) finish()
    }
    const push = () => {
      if (gone) return
      token = pushLayerEntry()
      tokenRef.current = token
      window.addEventListener("popstate", onPop)
    }
    if (backsInFlight > 0) whenBacksLand.push(push)
    else push()
    return () => {
      gone = true
      window.removeEventListener("popstate", onPop)
      clearTimeout(fallbackRef.current)
      landed()
      if (!token) return
      // Unmounted by its owner without a Back (the page under it went away): take our entry off if it
      // is still the current one, so it does not sit in the history as a dead step.
      if (currentToken() === token && !backingRef.current) history.back()
      liveTokens.delete(token)
    }
  }, [finish, landed])

  return useCallback((then?: () => void) => {
    if (doneRef.current) return
    if (then) thenRef.current = then
    if (backingRef.current) return
    // No entry yet (still waiting on another layer's Back), or one a navigation already replaced.
    if (!tokenRef.current || currentToken() !== tokenRef.current) {
      finish()
      return
    }
    backingRef.current = true
    inFlightRef.current = true
    backsInFlight++
    history.back()
    fallbackRef.current = setTimeout(finish, 400)
  }, [finish])
}

/**
 * BACK CLOSES THE DRAWER FIRST — the same rule for a drawer-stack layer on the phone.
 *
 * A thread layer has a history entry of its own because it has a URL (lib/router pushes one per opened
 * thread). The layers that stack over it do not: a reader opened from the Files and links sheet, the
 * frizz doc, a sub-agent's transcript, a background shell. With no entry of their own, Back popped the
 * THREAD's entry and closed the thread and the reader over it in one step. So each of those layers
 * pushes one tagged same-URL entry while it is open (the `useBackDismiss` entry above, the same tag),
 * and closes when the history moves below it.
 *
 * Unlike the bottom sheet, a drawer is also closed by paths that never see this hook — its ×, Escape,
 * the store unwinding the stack for a lateral open — so it does not route every close through Back.
 * It watches its own `closing` flag instead, and when the layer starts to close with its entry still on
 * top, it takes the entry off. That step is DEFERRED a task and re-checked: a close that is part of a
 * navigation (another thread opening pushes its own URL in the same turn) has put a newer entry on top
 * by then, and a `back()` would pop THAT one. The entry is left behind in that case, and the pop that
 * next reaches it steps over it (`stepOffStaleLayerEntries`).
 *
 * "Below it" is a token comparison, not an equality: a reader stacked over another reader pushed a
 * newer entry, and Back from the top one must close it and leave the one under it alone.
 *
 * `enabled` is read once, at open: the phone is where this belongs (a desktop drawer never had an
 * entry, and the desktop's history must not change); a window resized across the breakpoint while a
 * drawer is up keeps the behaviour it opened with.
 */
export function useBackClosesLayer(enabled: boolean, closing: boolean, close: () => void): void {
  const [active] = useState(enabled)
  const closeRef = useRef(close)
  closeRef.current = close
  const closingRef = useRef(closing)
  closingRef.current = closing
  const tokenRef = useRef(0)
  // Set once this layer has asked for its entry to be popped, so the close path and the unmount path
  // (which arrive one task apart when reduced motion removes the layer at once) never pop twice.
  const poppedRef = useRef(false)

  const popLater = useCallback((onlyWhileClosing: boolean) => {
    const token = tokenRef.current
    window.setTimeout(() => {
      if (poppedRef.current || (onlyWhileClosing && !closingRef.current)) return
      if (currentToken() !== token) return
      poppedRef.current = true
      history.back()
    }, 0)
  }, [])

  useEffect(() => {
    if (!active) return
    tokenRef.current = pushLayerEntry()
    const onPop = () => {
      const current = currentToken()
      if (current === undefined || current < tokenRef.current) closeRef.current()
    }
    window.addEventListener("popstate", onPop)
    return () => {
      window.removeEventListener("popstate", onPop)
      liveTokens.delete(tokenRef.current)
      popLater(false)
    }
  }, [active, popLater])

  useEffect(() => {
    if (!active || !tokenRef.current) return
    if (closing) {
      popLater(true)
      return
    }
    // A rapid re-open cancelled the close after the entry had already gone: take a fresh one.
    const current = currentToken()
    if (poppedRef.current || current === undefined || current < tokenRef.current) {
      poppedRef.current = false
      liveTokens.delete(tokenRef.current)
      tokenRef.current = pushLayerEntry()
    }
  }, [active, closing, popLater])
}

/**
 * A PAGE INSIDE A LAYER TAKES A STEP OF ITS OWN (2026-12-03). The phone's Settings sheet pushes the
 * changelog as a page over its list, and the changelog pushes one release's page over its own list. Each
 * has a ‹ that steps back one level, so Back must too: with no entry of their own, a swipe in from the
 * left edge on the changelog went Back past Settings and the page that opened it.
 *
 * Mounted while the page is showing: it pushes the entry, and `onBack` runs when the history moves below
 * it. Unmounted by the page's own ‹, it takes the entry off (useBackClosesLayer's unmount). `enabled` is
 * read once, as there: the desktop's history never changes.
 */
export function BackStep({ enabled = true, onBack }: { enabled?: boolean; onBack: () => void }): null {
  useBackClosesLayer(enabled, false, onBack)
  return null
}
