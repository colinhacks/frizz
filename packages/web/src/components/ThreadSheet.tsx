import * as RadixDialog from "@radix-ui/react-dialog"
import { useCallback, useEffect, useRef, useState } from "react"
import { useSnapshot } from "valtio"
import { overlayOverDrawersCloser, store } from "../store.ts"
import { useBoard, useThreadSnapshot } from "../hooks.ts"
import { rpc } from "../api/rpc.ts"
import { displayTitle } from "../groups.ts"
import { registerDrawerFocus } from "../lib/overlays.ts"
import { useHoldsScrollLock, useIsTopDrawer, useNarrowDrawer, useSheetLayer } from "./ui/Sheet.tsx"
import { SHEET_PANEL_CLASS, SHEET_SCRIM_CLASS, sheetWidth } from "../lib/sheet.ts"
import { resolveThreadRoute } from "../lib/threadRouteState.ts"
import { useThreadLookup } from "../lib/doneHistory.ts"
import { handleDialogEscape } from "../lib/selectOverlay.ts"
import { DrawerInitialScrollCoordinator } from "../lib/drawerInitialScroll.ts"
import { opensAtRest } from "../lib/openLanding.ts"
import { SheetHeader } from "./ui/SheetHeader.tsx"
import { ThreadView } from "./lazySurfaces.tsx"
import { ThreadLoader } from "./FrizzLoader.tsx"
import { drawerZ } from "../lib/layers.ts"

// One THREAD layer of the side-drawer stack: a right sheet (same slide/backdrop family as settings)
// showing a thread's FULL view as an OVERLAY — the queue (and any layers below) keep their scroll and
// state; closing just reveals what's underneath. Chat/Terminal is LOCAL to the layer. `depth` insets
// each successive layer a step further from the right edge so the stack reads as a stack.

export function ThreadSheet({ id, slug, depth, widthDepth, initiallyOpen }: { id: number; slug: string; depth: number; widthDepth: number; initiallyOpen?: boolean }) {
  // URL-created sheets exist before the first React paint. They must begin visible (initiallyOpen):
  // waiting for a post-mount animation frame left a full-screen opacity-0 backdrop mounted indefinitely
  // on a cold page, so the first apparent sidebar click actually closed that invisible sheet.
  // useSheetLayer owns the slide-in/close/re-arm/Esc-registration exactly as the plain sheets do.
  const { shown, close, closingRef } = useSheetLayer(id, initiallyOpen === true)
  // INSTANT OPEN: the sheet frame + spinner paint immediately; the heavy body (ChatView — a 100KB+
  // transcript, markdown, diff highlighting) is deferred until AFTER the first paint so click→visible
  // isn't gated on rendering it. The spinner covers the one-frame gap.
  const [bodyReady, setBodyReady] = useState(initiallyOpen === true)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const initialScrollRef = useRef<DrawerInitialScrollCoordinator | null>(null)
  const drawerSnap = useSnapshot(store)
  const isTopDrawer = useIsTopDrawer(id)
  const holdsScrollLock = useHoldsScrollLock(id)
  const narrow = useNarrowDrawer()
  // Sheets are store/route-mounted rather than opened by RadixDialog.Trigger. Preserve the focused
  // row/button (or the control in the layer below) so closing this stack layer restores it exactly.
  const openerRef = useRef<HTMLElement | null>(
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  )
  const restoreOpener = useCallback(() => {
    const opener = openerRef.current
    // ONLY when the sheet took focus WITH it. Both restore paths fire ~0ms after the layer unmounts,
    // which is the far end of a ~210ms slide-out — and the click that STARTED that slide-out very often
    // put focus somewhere deliberate on the way past (the sidebar's prompt box is the case that
    // reported it: you click in, you type, and a fifth of a second later the sheet you dismissed yanks
    // the caret back to the row you opened it from). Focus resting on <body> means nothing else claimed
    // it — the sheet really did leave a hole, and restoring the opener fills it. Anything else is the
    // reader's own choice and outranks us.
    const active = document.activeElement
    if (active && active !== document.body) return
    if (opener?.isConnected) opener.focus({ preventScroll: true })
  }, [])
  useEffect(() => () => { window.setTimeout(restoreOpener, 0) }, [restoreOpener])

  // Opening a thread IS reading it: record seen/read telemetry without acknowledging its lifecycle
  // handoff (resting queue cards stay present until follow-up, Snooze, or Archive). Re-fire only when
  // new activity reaches rest while the drawer is open so last_read_at reflects what was actually on
  // screen; mid-turn tailer churn is excluded. Idempotent and fire-and-forget.
  const board = useBoard()
  // The thread through its own subscription, never through the tracked board's threads array: a tracked
  // read of that array costs proxy-compare a walk of every slot each time a delta replaces it (hooks.ts
  // useThreadSnapshot), which on a board with 5,000 Done threads was ~0.5ms of every delta while a drawer
  // was open. `board` is read only for whether it has arrived and its one field below.
  const thread = useThreadSnapshot(slug)
  // A thread the board read left out (an older Done one) is read by its slug before it is called missing.
  const lookup = useThreadLookup(slug, thread !== undefined)
  const route = resolveThreadRoute(board, slug, () => thread, lookup)
  const t = route.kind === "found" ? route.thread : undefined
  const projectDir = board?.projectDir
  const atRestNow = t ? t.runtime === "turn-idle" || t.runtime === "exited" || t.runtime === "none" : false
  const activityAt = atRestNow ? t?.lastActivityAt : undefined
  useEffect(() => {
    if (!t || !atRestNow) return
    rpc.threadSeen({ slug }).catch(() => {})
  }, [slug, atRestNow, activityAt])

  // A THREAD AT REST LANDS ON THE HUMAN'S LATEST MESSAGE AND THE SIGN-OFF UNDER IT, NOT ITS TAIL
  // (lib/openLanding). The transcript does that itself (VirtualizedThreadTranscript's `openAtRest`, which
  // ChatView sets for exactly this case), so the tail-settling below must stand down or it would haul the
  // reader back to the bottom on every layout change for the first few hundred milliseconds. Decided once,
  // at open, like the landing is. The phone's alone until 2026-11-18, when a desktop drawer still opened
  // on its tail.
  const opensAtRestRef = useRef<boolean | null>(null)
  if (opensAtRestRef.current === null && t) {
    opensAtRestRef.current = opensAtRest(t)
  }

  // Initial tail focus is a one-shot settling phase. The sheet's direct flex child stays viewport-
  // height even while its scrollHeight grows, so observing that child misses async transcript render.
  // Observe the transcript surface itself plus subtree commits, and yield permanently on user intent.
  useEffect(() => {
    const el = scrollerRef.current
    if (!el || !bodyReady) return
    const content = () => el.querySelector<HTMLElement>("[data-drawer-scroll-ready]")
    const transcriptScroller = () => el.querySelector<HTMLElement>("[data-drawer-transcript-scroll]")
    const coordinator = new DrawerInitialScrollCoordinator({
      isActive: () => [...store.drawers].reverse().find((drawer) => !drawer.closing)?.id === id,
      isContentReady: () => content()?.dataset.drawerScrollReady === "true",
      scrollToBottom: () => {
        const scroller = transcriptScroller()
        if (!scroller) return false
        scroller.scrollTop = scroller.scrollHeight
        return true
      },
      preserveAnchor: () => location.hash.length > 1 || opensAtRestRef.current === true,
    })
    initialScrollRef.current = coordinator

    let observedContent: HTMLElement | null = null
    const ro = new ResizeObserver(() => coordinator.layoutChanged())
    const observeContent = () => {
      const next = content()
      if (next !== observedContent) {
        if (observedContent) ro.unobserve(observedContent)
        observedContent = next
        if (next) ro.observe(next)
      }
      coordinator.layoutChanged()
    }
    const mo = new MutationObserver(observeContent)
    mo.observe(el, { attributes: true, attributeFilter: ["data-drawer-scroll-ready"], childList: true, subtree: true })

    const userIntent = () => coordinator.userIntent()
    const keyIntent = (event: KeyboardEvent) => {
      if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) userIntent()
    }
    el.addEventListener("wheel", userIntent, { capture: true, passive: true })
    el.addEventListener("touchstart", userIntent, { capture: true, passive: true })
    el.addEventListener("pointerdown", userIntent, true)
    el.addEventListener("keydown", keyIntent, true)
    observeContent()

    return () => {
      coordinator.dispose()
      if (initialScrollRef.current === coordinator) initialScrollRef.current = null
      el.removeEventListener("wheel", userIntent, true)
      el.removeEventListener("touchstart", userIntent, true)
      el.removeEventListener("pointerdown", userIntent, true)
      el.removeEventListener("keydown", keyIntent, true)
      ro.disconnect()
      mo.disconnect()
    }
  }, [bodyReady, id])

  useEffect(() => {
    initialScrollRef.current?.activationChanged()
  }, [isTopDrawer])

  // Defer the heavy body (ChatView) one frame past the shell's own slide-in (useSheetLayer flips
  // `shown` on the first frame) so click→visible isn't gated on rendering a 100KB+ transcript. Same
  // 120ms RAF-starvation backstop as the shell: a background/occluded tab can report visibilityState
  // "visible" while starving requestAnimationFrame, and the body must still reveal.
  useEffect(() => {
    if (initiallyOpen) return
    let done = false
    const reveal = () => {
      if (done || closingRef.current) return
      done = true
      setBodyReady(true)
    }
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(reveal)
    })
    const fallback = window.setTimeout(reveal, 120)
    return () => {
      window.clearTimeout(fallback)
      cancelAnimationFrame(raf1)
      if (raf2) cancelAnimationFrame(raf2)
    }
  }, [initiallyOpen])

  // The SHEET takes focus — on open and whenever the stack hands focus back to this layer — never its
  // close button. A programmatically focused button matches :focus-visible, so focusing the X lit a
  // ring around it whenever a drawer opened from the keyboard or a link (see SheetClose).
  useEffect(() => {
    registerDrawerFocus(id, () => scrollerRef.current?.focus({ preventScroll: true }))
    return () => registerDrawerFocus(id, null)
  }, [id])

  return (
    <RadixDialog.Root modal={narrow} open onOpenChange={(open) => { if (!open) close() }}>
      <RadixDialog.Portal>
        {/* The modal Overlay is what carries Radix's scroll lock, so a thread covered by another layer
            renders the same scrim WITHOUT it and lets the layer on top hold the lock (useHoldsScrollLock).
            The Content stays modal either way: toggling `modal` would remount the whole transcript. */}
        {narrow && !holdsScrollLock ? (
          <div className={`${SHEET_SCRIM_CLASS} ${shown ? "opacity-100" : "opacity-0"}`} style={{ zIndex: drawerZ(depth).scrim, pointerEvents: "auto" }} />
        ) : (
          <RadixDialog.Overlay
            className={`${SHEET_SCRIM_CLASS} ${shown ? "opacity-100" : "opacity-0"}`}
            style={{ zIndex: drawerZ(depth).scrim }}
          />
        )}
        <RadixDialog.Content
          ref={scrollerRef}
          aria-modal={narrow || undefined}
          aria-describedby={undefined}
          tabIndex={-1}
          onEscapeKeyDown={(event) => {
            // An Escape typed INTO a field that claims the key — the composer's climb-out blur, the
            // title editor's cancel — is that field's, never this sheet's dismiss. Radix observes
            // the key at document CAPTURE, ahead of the field's own handler, so the field's
            // stopPropagation arrives too late: refusing the dismiss here is the only way the
            // composer's promise ("must not also pop a drawer") ever held. Measured 2026-09-13:
            // Escape in a drawer's composer blurred it AND closed the drawer.
            if (event.target instanceof Element && event.target.closest("[data-claims-escape]")) {
              event.preventDefault()
              return
            }
            // Plain sheets are invisible to Radix's layer stack. Defer to DrawerStack when one
            // sits above this dialog, including its exit animation, or one Escape closes BOTH.
            // So is an app overlay over the drawers (⌘K, Settings, New thread) for the frame or two
            // before its layer registers with Radix, and an Escape then closed this drawer and left
            // the overlay up: defer while the store has one open too (overlayOverDrawersCloser).
            // Do not stop propagation here: the top plain sheet still needs this key.
            if (store.drawers.at(-1)?.id !== id || overlayOverDrawersCloser()) {
              event.preventDefault()
              return
            }
            handleDialogEscape(event)
          }}
          // A non-modal Radix layer also dismisses on any pointer-down OUTSIDE its content. Two
          // cases must not self-dismiss: (1) this sheet is BURIED under another drawer layer (a
          // sub-agent/doc sheet stacked over it, or a lateral swap in flight) — only the TOPMOST
          // live layer owns outside-pointer dismissal, otherwise a click inside the child sheet
          // silently closes the parent underneath it; (2) the pointer landed on one of THIS
          // thread's own sub-agent rows (sidebar child rows / queue card lines carry
          // data-subagent-parent) — that click is a drill-IN, and the drawer policy in
          // openOrRaiseDrawer stacks the child over this sheet instead of dismissing it. Every
          // other outside pointer (backdrop, blank sidebar, sibling rows) dismisses as before —
          // sibling opens also route through the store policy, which closes this layer anyway.
          onPointerDownOutside={(event) => {
            // CLOSING layers still count as "above": Radix dispatches this event AFTER the
            // backdrop's own onMouseDown has already marked the top sheet closing (verified in the
            // real event order), so a live-only check would see this buried sheet as topmost during
            // exactly the backdrop-click unwind it must survive.
            const idx = store.drawers.findIndex((drawer) => drawer.id === id)
            if (idx !== -1 && idx < store.drawers.length - 1) {
              event.preventDefault()
              return
            }
            const target = event.target instanceof Element ? event.target.closest("[data-subagent-parent]") : null
            if (target?.getAttribute("data-subagent-parent") === slug) event.preventDefault()
          }}
          // A non-modal Radix layer dismisses on focus-OUTSIDE by default. That fired the self-close
          // bug: opening a second thread from the sidebar dismisses THIS layer via pointer-down-outside
          // (expected), and ~210ms later its close restores focus to its opener row — a focusin OUTSIDE
          // the newly-opened layer, which Radix read as focus-outside and dismissed the new drawer too,
          // leaving nothing open. Focus movement must never close a drawer (modal layers preventDefault
          // this for the same reason); only the backdrop/outside POINTER and Esc do.
          onFocusOutside={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            restoreOpener()
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            scrollerRef.current?.focus({ preventScroll: true })
          }}
          // data-vt-chat: the fullscreen door tags this panel as the view transition's shared element
          // on the way to /full (see ExpandThreadLink) — the panel is what visibly becomes the page's
          // thread column. On the way BACK the tag is declarative: while this slug is the primed
          // return target (store.primeFullscreenReturn), the panel wears the name in its first
          // commit, so the /full column has somewhere to morph back into.
          data-vt-chat
          className={`fixed right-0 top-0 overflow-hidden outline-none ${SHEET_PANEL_CLASS} ${shown ? "translate-x-0" : "translate-x-full"}`}
          style={{ zIndex: drawerZ(depth).panel, width: sheetWidth(widthDepth), viewTransitionName: drawerSnap.vtReturnTarget === slug ? "thread-chat" : undefined }}
        >
          <RadixDialog.Title className="sr-only">
            {route.kind === "found" ? `Thread: ${displayTitle(route.thread)}` : `Thread: ${slug}`}
          </RadixDialog.Title>
          {bodyReady && route.kind === "found" ? (
            // Mark-as CONFIRMED (any status) → the drawer closes: the thread just left the state the
            // human was looking at it for (maintainer directive).
            <ThreadView slug={slug} onStatusApplied={close} onClose={close} />
          ) : bodyReady && route.kind === "missing" ? (
            <MissingThread slug={slug} onClose={close} />
          ) : (
            <div className="flex-1 flex items-center justify-center"><ThreadLoader /></div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

function MissingThread({ slug, onClose }: { slug: string; onClose: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SheetHeader title="Thread unavailable" onClose={onClose} />
      <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted" role="status">
        Thread “{slug}” was not found in this project.
      </div>
    </div>
  )
}
