import { useEffect, useRef, useState } from "react"
import { AlertTriangle, RefreshCw, X } from "lucide-react"
import type { BootView } from "@frizz/shared"
import { Z_RESTART } from "../lib/layers.ts"
import { isAppWindow } from "../lib/displayMode.ts"
import { pressesShortcut } from "../lib/shortcuts.ts"
import { requestFrizzOpenNow } from "../api/restart.ts"
import { BootProgressCard } from "./BootProgress.tsx"

// The default copy shown while the supervisor rebuilds and promotes a fresh Frizz artifact. The
// supervisor may hand us a more specific `message`; when it does we show that as the sub-line.
const RESTART_HEADING = "Updating and restarting Frizz"
const RESTART_BODY =
  "This may take a moment while the new build is being prepared. All of your threads will continue running normally."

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
}: {
  open: boolean
  message?: string | null
  /** The hold ran past its deadline with nothing answering — lift the block and say so. */
  stalled?: boolean
  /** How long nothing has answered, already spelled in the house grammar (`3m`). */
  silentFor?: string
  /** What the restart is doing, when the launcher reports it (api/restart.ts `progress`): drawn as a checklist. */
  progress?: BootView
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
    )
  }

  if (progress) {
    const requestOpenNow = () => {
      setOpenNow({ sent: true })
      void requestFrizzOpenNow().then((answer) => {
        if (!answer.ok) setOpenNow({ sent: false, error: answer.message })
      })
    }
    return (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={progress.title}
        // The same blocking scrim as the card below: see its comment.
        className={`pointer-events-auto fixed inset-0 ${Z_RESTART} flex items-center justify-center bg-scrim-55 px-4 backdrop-blur-md backdrop-saturate-150`}
      >
        <BootProgressCard view={progress} cardRef={cardRef} onOpenNow={requestOpenNow} openNowSent={openNow.sent} openNowError={openNow.error} />
      </div>
    )
  }

  // A cleaned-up supervisor message reads as a status sub-line under the default body; drop anything
  // that is empty or just repeats the heading noise.
  const detail = message?.trim() ? message.trim() : null

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={RESTART_HEADING}
      // z-[300] beats the shared Radix Dialog (z-[200]) so a dialog already open when a
      // supervisor-initiated restart begins is covered, not tied. A heavier black wash than the
      // frosted dialogs (black/55 vs /30) reads as a genuine block; the scrim captures pointer events —
      // `pointer-events-auto` said outright, because a modal Radix layer underneath (a phone drawer,
      // Settings, ⌘K) makes <body> click-through, and an inherited `none` let clicks through the block.
      className={`pointer-events-auto fixed inset-0 ${Z_RESTART} flex items-center justify-center bg-scrim-55 px-4 backdrop-blur-md backdrop-saturate-150`}
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        className="w-[min(26rem,calc(100vw-2rem))] rounded-2xl border border-border-strong bg-elevated p-6 text-center shadow-2xl shadow-shadow-ink/60 outline-none"
      >
        <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-fg/10 text-fg">
          <RefreshCw size={20} strokeWidth={2.25} className="animate-spin" aria-hidden="true" />
        </span>
        <h2 className="mt-4 text-[15px] font-semibold tracking-[-0.01em] text-fg pointer-coarse:text-[17px]">{RESTART_HEADING}</h2>
        <p className="mt-2 text-[12.5px] leading-relaxed text-muted pointer-coarse:text-[15px]">{RESTART_BODY}</p>
        {/* Only the supervisor's changing status line is a live region, so a screen reader isn't
            re-read the whole dialog each poll; alertdialog already announces the rest once on open. */}
        {detail && <p aria-live="polite" className="mt-2 text-[11.5px] leading-relaxed text-muted-80 pointer-coarse:text-[13px]">{detail}</p>}
      </div>
    </div>
  )
}
