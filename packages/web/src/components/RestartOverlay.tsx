import { useEffect, useRef, useState } from "react"
import { AlertTriangle, X } from "lucide-react"
import type { BootView } from "@frizz/shared"
import { Z_RESTART } from "../lib/layers.ts"
import { isAppWindow } from "../lib/displayMode.ts"
import { pressesShortcut } from "../lib/shortcuts.ts"
import { requestFrizzOpenNow } from "../api/restart.ts"
import { restartCardView } from "../lib/restartCardView.ts"
import { BootProgressCard } from "./BootProgress.tsx"
import { ModalSurface } from "./ui/ModalSurface.tsx"
import { TopLayer } from "./ui/TopLayer.tsx"

// The copy once the hold has run past its deadline (finding 1, audit 2026-09-11): the old process is
// gone, nothing answers on the port, and the only remedy is the terminal. `silentFor` is the house
// duration reading (`3m`, never "3 minutes"), measured by PageFrame from the first unanswered poll.
export const STALLED_HEADING = "Frizz did not come back"
export function stalledRestartCopy(silentFor: string | undefined): string {
  const silence = silentFor ? `Nothing has answered for ${silentFor}.` : "Nothing is answering."
  return `${silence} Restart Frizz from the terminal with npx frizz (or frizz, if it is installed globally). This page reconnects on its own once the board is back.`
}

// Keys swallowed while the overlay is up, so no background control can be reached or activated:
//  • Tab / Shift+Tab — the crux. Focus is parked on the overlay card and Tab is killed, so keyboard
//    focus can NEVER land on a control behind the scrim (a native <button> fires its click on the
//    Space keyup, which no keydown guard sees — the only durable seal is to keep it unfocusable).
//    This covers portaled surfaces (Radix dialogs/menus) that live outside the inert app subtree too.
//  • Enter — a composer submit, belt-and-suspenders with the blur/focus move.
//  • every chord Frizz answers in this window — the palette, the doc drawer, the "?" sheet, the pane's
//    steps and fold, ⌘1–⌘9 and ⌘, in an app window — which would otherwise open, step or navigate
//    something behind the scrim. They are lib/shortcuts.ts's list (pressesShortcut), so a chord added
//    there is swallowed here too; this guard kept its own copy, ⌘K and ⌘I, until 2026-11-30, and the
//    "?" sheet and the app window's chords got past it. A chord the browser keeps in a tab (⌘1–⌘9, ⌘,)
//    is not Frizz's there, so it is not swallowed there either. NOT ⌘N: the browser's new window.
//  • Escape is not in this list: it unwinds the page's drawers and leaves full screen from listeners
//    outside the page, and PageFrame swallows it for as long as this overlay blocks (PageFrame.tsx).
// The rpc-layer mutation gate remains as a final backstop; between these, the "Frizz is restarting"
// red error is unreachable through ordinary interaction.
//
// The progress card is the one exception, because it carries a button of its own ("Open Frizz now"):
// Tab cycles among the card's own buttons instead of leaving it, and Enter reaches whichever of them has
// focus. Focus still can never leave the card.
export function swallowsInteractionKey(event: KeyboardEvent, appWindow = isAppWindow()): boolean {
  if (event.key === "Tab" || event.key === "Enter") return true
  return pressesShortcut(event, { appWindow })
}

/**
 * Full-viewport blocking modal shown for the entire rebuild+reload window. Unlike the frosted
 * dialogs, this is a HARD block: it grays out the whole app, intercepts every pointer path through
 * its scrim, parks focus on itself and neutralizes the focus/activation keys — the user simply
 * cannot act until Frizz is ready, at which point PageFrame reloads this exact route. Sits at z-[300], above
 * ALL app chrome and every modal (the tallest of which — the shared Radix Dialog — is z-[200]).
 *
 * `stalled` is the one way out that is not "Frizz came back": past the hold's deadline the block is
 * lifted — no scrim, no focus trap, no key guard, PageFrame drops `inert` in step — and the card becomes a
 * dismissible notice pinned to the top, because the board underneath is dead and the operator needs
 * to read what to do, not be walled off from a page that can no longer do anything. Polling continues
 * behind it, so a board that does come back still reloads the page on its own.
 */
export function RestartOverlay({
  open,
  message,
  stalled = false,
  silentFor,
  progress,
  ready = false,
  versions,
}: {
  open: boolean
  message?: string | null
  /** The hold ran past its deadline with nothing answering — lift the block and say so. */
  stalled?: boolean
  /** How long nothing has answered, already spelled in the house grammar (`3m`). */
  silentFor?: string
  /**
   * What the restart is doing, drawn as a checklist: the launcher's view, or the first frame PageFrame
   * builds before the launcher says anything (lib/restartCardView.ts).
   */
  progress?: BootView
  /** The restart is over and the card holds its last frame for a beat (PageFrame READY_BEAT_MS). */
  ready?: boolean
  /** The version being left and the one coming, for the card's footer. */
  versions?: { from?: string; to?: string }
}) {
  const cardRef = useRef<HTMLDivElement>(null)
  // Dismissal is per stall: a board that answers again and then goes silent again earns a fresh notice.
  const [dismissed, setDismissed] = useState(false)
  // "Open Frizz now", from the click until the boot reports `opening` (or the launcher refuses).
  const [openNow, setOpenNow] = useState<{ sent: boolean; error?: string }>({ sent: false })
  const blocking = open && !stalled

  useEffect(() => {
    if (!stalled) setDismissed(false)
  }, [stalled])

  useEffect(() => {
    if (!open) setOpenNow({ sent: false })
  }, [open])

  useEffect(() => {
    if (!blocking) return
    // Move focus off any composer/textarea onto the overlay itself, so a stray Enter/Space can't
    // reach a background control before the key guard sees it, and screen readers land in-dialog.
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
    cardRef.current?.focus({ preventScroll: true })
    const guard = (event: KeyboardEvent) => {
      const card = cardRef.current
      const buttons = card ? Array.from(card.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")) : []
      if (event.key === "Tab" && buttons.length > 0) {
        // Cycle within the card: from the card itself or the last button to the first, and back.
        event.preventDefault()
        event.stopImmediatePropagation()
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.shiftKey ? (at <= 0 ? buttons.length - 1 : at - 1) : (at + 1) % buttons.length
        buttons[next]?.focus()
        return
      }
      if (event.key === "Enter" && buttons.includes(document.activeElement as HTMLButtonElement)) return
      if (!swallowsInteractionKey(event)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener("keydown", guard, { capture: true })
    return () => window.removeEventListener("keydown", guard, { capture: true })
  }, [blocking])

  if (!open) return null

  if (stalled) {
    if (dismissed) return null
    return (
      // No scrim and no pointer capture on the wrapper: only the card itself is interactive, so the
      // page behind it stays reachable (for whatever it is still worth without a server).
      <TopLayer>
        <div className={`pointer-events-none fixed inset-x-0 top-6 ${Z_RESTART} flex justify-center px-4`}>
          <div
            role="alert"
            className="pointer-events-auto w-[min(26rem,calc(100vw-2rem))] rounded-2xl border border-danger-fill/45 bg-elevated p-5 text-left shadow-2xl shadow-shadow-ink/60"
          >
            {/* The same header row as RestartFailureNotice (RestartFrizzButton.tsx) — mark, title,
                dismiss — so the two failure surfaces read as one design and share its measured rhythm. */}
            <div className="flex items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-danger-fill/15 text-danger-soft">
                <AlertTriangle aria-hidden="true" size={14} strokeWidth={2.25} />
              </span>
              <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-fg pointer-coarse:text-[16px]">{STALLED_HEADING}</h2>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => setDismissed(true)}
                // On a touch screen the 24px square keeps its place in the row and takes a 44px hit area around it.
                className="icon-focus-outline relative -mr-1 ml-auto flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted outline-none transition-colors hover:bg-hover-strong hover:text-fg focus-visible:ring-1 focus-visible:ring-border-strong pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5"
              >
                <X aria-hidden="true" size={14} strokeWidth={2.25} />
              </button>
            </div>
            <p aria-live="polite" className="mt-2.5 text-[12px] leading-relaxed text-muted pointer-coarse:text-[14.5px]">{stalledRestartCopy(silentFor)}</p>
          </div>
        </div>
      </TopLayer>
    )
  }

  // ONE CARD FOR THE WHOLE RESTART (2026-12-02): there is no plain spinner card any more. PageFrame hands
  // over a view from the first frame, and a caller that has none (a fixture, a page cold-loaded mid-restart
  // with nothing recorded) gets the same first frame with nothing known.
  const view = progress ?? restartCardView({ startedAt: Date.now(), kind: "restart" }, undefined, Date.now())
  // A supervisor's status line, when it sends one, reads under the card's sentence; blank ones are dropped.
  const detail = message?.trim() ? message.trim() : null
  const requestOpenNow = () => {
    setOpenNow({ sent: true })
    void requestFrizzOpenNow().then((answer) => {
      if (!answer.ok) setOpenNow({ sent: false, error: answer.message })
    })
  }
  const card = (
    <BootProgressCard
      view={view}
      cardRef={cardRef}
      ready={ready}
      detail={detail}
      versions={versions}
      onOpenNow={requestOpenNow}
      openNowSent={openNow.sent}
      openNowError={openNow.error}
    />
  )
  const scrim = {
    role: "alertdialog",
    "aria-modal": "true" as const,
    "data-restart-overlay": "",
    // z-[300] beats the shared Radix Dialog (z-[200]) so a dialog already open when a
    // supervisor-initiated restart begins is covered, not tied. A heavier black wash than the
    // frosted dialogs (black/55 vs /30) reads as a genuine block; the scrim captures pointer events —
    // `pointer-events-auto` said outright, because a modal Radix layer underneath (a phone drawer,
    // Settings, ⌘K) makes <body> click-through, and an inherited `none` let clicks through the block.
    // `restart-overlay-in` fades the scrim in and lifts the card (styles.css): it used to cut in mid-tap.
    className: `restart-overlay-in pointer-events-auto fixed inset-0 ${Z_RESTART} flex items-center justify-center bg-scrim-55 px-4 backdrop-blur-md backdrop-saturate-150`,
  }
  // A server render (RestartOverlay.test.ts reads the markup) has no <body> to portal to: the scrim in place.
  if (typeof document === "undefined") return <div {...scrim} aria-label={view.title}>{card}</div>
  return (
    // A full-screen block, so a member of Radix's layer stack (lib/layers.ts rule 4), portaled out of the
    // page: the phone's Settings sheet scales `#root`, which held this card under the sheet while an update
    // started there ran, and the sheet's controls stayed reachable to a screen reader behind it (2026-12-03).
    // Over Settings, ⌘K or a drawer, it is now the top layer: theirs go inert and hidden beneath it.
    <ModalSurface label={view.title} {...scrim}>
      {card}
    </ModalSurface>
  )
}
