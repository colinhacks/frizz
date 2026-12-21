import { useEffect, useState, useSyncExternalStore } from "react"
import { useSnapshot } from "valtio"
import { Loader2 } from "lucide-react"
import { store, openThread, toastLifeMs } from "../store.ts"
import { Z_TOAST } from "../lib/layers.ts"
import { bottomCovered, subscribeBottomCovered } from "../lib/queueDockInset.ts"
import { isConsolePath, projectSlug } from "../lib/base-path.ts"
import { boardThreadHref, isProjectsPage, spaNavigate } from "../lib/router.ts"
import { bareSlug } from "../lib/threadKey.ts"
import { TopLayer } from "./ui/TopLayer.tsx"
import { AppLink, threadLinkHref } from "./AppLink.tsx"

// Minimal toast (no dep): rises in at the BOTTOM RIGHT, holds, then sinks back down and fades.
// Each showToast bumps the id, which re-arms the timer so a repeat message (the same failure twice
// running, say) flashes again. Variants: `spinner` (in-flight feel), `sticky` (no auto-hide — replaced by the
// next toast, e.g. "Starting agent…" → the started confirmation), `link` (a button that opens
// the named thread in the side drawer), and `action` (a button that runs the caller's own verb).
// ON A PHONE A TOAST IS ONE QUIET LINE (maintainer 2026-12-21): the 36px pill "Jump to latest" is, about
// where that pill floats over a thread, with its words muted. The triage loop raises one at every Done and
// Snooze, and the desktop's card, 54 to 60px tall with a bordered 36px button inside it, was the heaviest
// thing on the thread it had just opened.
// `leading-5` seats its words: on the inherited 19.5px line their cap band read 0.6px high in the pill, and the
// spinner 1px low beside them (ink-align, sans at 13px).
//
// A toast's button. On a phone it is the only way back from a Done (its Undo), so it keeps a thumb's 44px
// target there, all of it outside its ink (`after:`): the word alone is what stands out of the muted line.
const TOAST_BUTTON_BASE = "shrink-0 rounded-md border border-border px-2 py-0.5 text-[12px] text-fg/90 transition-colors hover:bg-panel-2 phone:border-0 phone:p-0 phone:text-[13px] phone:text-fg phone:hover:bg-transparent phone:active:text-fg/60 phone:after:absolute phone:after:content-['']"
const TOAST_ACTION_BUTTON = `${TOAST_BUTTON_BASE} phone:relative phone:after:-inset-x-3.5 phone:after:-inset-y-3`
// On a phone a link toast ("Thread started  Open") is tapped as a whole notification pill: `phone:static`
// anchors its `after:` target to the `[data-toast]` pill itself (full width, 44px tall via `-inset-y-1`),
// while keeping the desktop strip click-through outside the bordered button.
const TOAST_LINK_BUTTON = `${TOAST_BUTTON_BASE} phone:static phone:after:inset-x-0 phone:after:-inset-y-1`

export function Toaster() {
  const snap = useSnapshot(store)
  const toast = snap.toast
  const [visible, setVisible] = useState(false)
  // A thread drawer's prompt box also anchors bottom-right — its send button — one layer BELOW this
  // toast (inside a drawer, whose layers all sit below the toast layer — lib/layers.ts). The drawer's lifecycle footer sat there until 2026-10-05
  // (its Snooze and Mark as done are in the header now), and at the resting bottom-4 the toast sat
  // directly on top of those buttons: a `link` toast — whose pill used to be pointer-events-auto —
  // swallowed every click meant for them for its full (5s) life. So: keep the strip click-through and
  // only let the explicit action button intercept (below), AND lift the whole toast above the drawer's
  // bottom controls whenever a drawer is open so it does not cover them in the first place. With no
  // drawer, the queue's docked prompt boxes hold that corner instead — send, paperclip and Goal — so the
  // toast rides above the band they cover (`--queue-dock-inset`, lib/queueDockInset.ts; 0 off the queue).
  // With nothing docked it stands clear of a phone's home indicator instead (the safe area; 0 on a desktop).
  // The phone's Settings sheet covers a drawer's prompt box as it covers the board's bar, so over a drawer it
  // drops the lift too (lib/queueDockInset.ts `coverBottomFloats`).
  const covered = useSyncExternalStore(subscribeBottomCovered, bottomCovered)
  const drawerOpen = !covered && snap.drawers.some((drawer) => !drawer.closing)

  useEffect(() => {
    if (!toast) return
    setVisible(true)
    if (toast.sticky) return
    const t = setTimeout(() => setVisible(false), toastLifeMs(toast))
    return () => clearTimeout(t)
  }, [toast?.id])

  if (!toast) return null
  const link = toast.link
  const onProjects = isProjectsPage()
  // Navigate to the thread's project board whenever the toast was tapped from the Projects page (where
  // no board or drawer stack is mounted, even if store.board still holds a warm board from before ‹) or
  // from a different project's board.
  const otherProject = Boolean(link?.project && (onProjects || (!isConsolePath() && projectSlug() !== link.project && store.board?.projectSlug !== link.project)))
  const linkTarget = link ? (link.project && (onProjects || !isConsolePath()) ? bareSlug(link.slug) : link.slug) : ""
  const linkHref = link ? (otherProject ? boardThreadHref(linkTarget, link.project) : threadLinkHref(linkTarget)) : ""
  return (
    // Drawn outside the page (ui/TopLayer), so a toast raised under the phone's Settings sheet, which
    // scales `#root`, is not held beneath it. Its type is its own, so it reads the same out there.
    <TopLayer>
      <div className={`pointer-events-none fixed right-4 ${Z_TOAST} flex justify-end ${drawerOpen ? "bottom-20" : "bottom-[calc(max(var(--queue-dock-inset,0px),env(safe-area-inset-bottom))+1rem)]"}`}>
        <div
          data-toast
          role="status"
          aria-live="polite"
          aria-atomic="true"
          // Capped, because a toast is a STRIP and nothing may turn it into a panel. An unbounded one
          // stretched edge to edge across a 1440px viewport and four lines deep the first time a caller
          // passed it a supervisor's raw build log — the text has to wrap inside a strip-sized box
          // instead. `break-words` covers the other half of that failure: a long unbroken token (an
          // absolute path, a URL) would otherwise push straight past the cap.
          className={`relative flex max-w-[min(30rem,calc(100vw-2rem))] items-center gap-2.5 break-words rounded-lg border border-border-strong bg-elevated px-4 py-2 text-[13px] font-medium text-fg shadow-xl shadow-shadow-ink/40 transition-all duration-200 ease-out phone:min-h-9 phone:gap-3 phone:rounded-[18px] phone:border-border phone:px-3.5 phone:py-1.5 phone:leading-5 phone:text-muted phone:shadow-md phone:shadow-shadow-ink/20 phone:has-[[data-toast-link]:active]:bg-panel-2 ${
            visible ? "translate-y-0 opacity-100" : "translate-y-8 opacity-0 phone:translate-y-2"
          }`}
        >
          {toast.spinner && <Loader2 size={13} className="animate-spin text-muted" />}
          {toast.text}
          {link && (
            <AppLink
              data-toast-link
              href={linkHref}
              onNavigate={() => {
                store.toast = null
                if (otherProject) spaNavigate(linkHref)
                else openThread(linkTarget)
              }}
              // A link is inline, where a button centres its own label: the phone's taller pill needs it said.
              // Clickable only while visible: a faded-out toast must not intercept taps over the board.
              className={`${visible ? "pointer-events-auto" : ""} inline-flex items-center ${TOAST_LINK_BUTTON}`}
            >
              {link.label}
            </AppLink>
          )}
          {/* The toast's own verb (the phone's "Undo" after Done). Same pill as the link above, and the
              same rule: only this button takes pointer events, never the strip. */}
          {toast.action && (
            <button
              data-toast-action
              onClick={() => {
                const action = toast.action!
                store.toast = null
                action.run()
              }}
              // Clickable only while the toast shows: a faded-out Undo must not still undo.
              className={`${visible ? "pointer-events-auto" : ""} ${TOAST_ACTION_BUTTON}`}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      </div>
    </TopLayer>
  )
}
