import { memo, useState, type ComponentType } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ChevronsDownUp, ChevronsUpDown, FileText, GitFork, Loader2, RotateCcw } from "lucide-react"
import type { ThreadView } from "@frizz/shared"
import { Tooltip } from "./Tooltip.tsx"
import { MarkAsButton } from "./MarkAsButton.tsx"
import { offersRetry } from "../groups.ts"
import { retrySession } from "../lib/retrySession.ts"
import { HEADER_ICON_CLASS } from "../lib/headerIcon.ts"
import { RestartWorkerButton } from "./RestartWorkerButton.tsx"
import { ExpandThreadLink } from "./ExpandThreadLink.tsx"
import { CollapseThreadLink } from "./CollapseThreadLink.tsx"
import { PaneFullScreenLink } from "./PaneFullScreenLink.tsx"
import { offersFork } from "../lib/forkDividers.ts"
import { forkFromBox } from "../lib/forkBox.ts"
import { LabelPickerButton } from "./ThreadLabels.tsx"
import { sameFields, sameProps } from "../lib/sameWhileEqual.ts"

// The retry message + follow-up now live in lib/retrySession so the sidebar's hover-revealed Retry
// shares this exact recovery path. Re-exported for existing importers.
export { STALLED_RETRY_MESSAGE } from "../lib/retrySession.ts"

// THE shared whole-thread action icons, rendered IDENTICALLY by the queue card header and the thread
// header so the two can never drift. Order left→right runs least→most important, so the primary verb
// sits at the far RIGHT. The verbs SPLIT on kind:
//   • SESSION (non-foreign): doc/open navigation, plus Retry on exactly the threads `offersRetry`
//     picks — the STALLED ones (the rail's yellow [!]) and the ones KILLED by a usage limit frizz will
//     auto-resume (the same yellow [!], offered the same one-click continue). Every surface that renders this
//     component reads that same derivation, so the verb can never disagree between the card, the header
//     and the rail. It also carries the live-process MAINTENANCE verb, Restart worker, which sat in the
//     lifecycle footer until 2026-08-26 (maintainer). It gates itself (dev build, Claude, live
//     process), so it renders nothing on most rows.
//     The two lifecycle verbs (snooze, mark as done) close the same strip after this component, from
//     ThreadLifecycleActions; the AI rename refresh is revealed by the title's own hover, in both this
//     component's surfaces.
//   • SESSION (foreign): read-only. Only the doc/open NAVIGATION affordances — no kill/archive.
//   • LEGACY (kind !== "session"): the vestigial Mark-as split button, exactly as before.
//
// THE STRIP RENDERS ONLY WHEN WHAT IT DRAWS CHANGES (2026-12-18). Its header re-renders on every board delta
// to the thread, several a second while it runs, and the strip took each one: a tooltip per icon and the
// label picker's popover, every time. Of the thread, the strip and the controls in it read the fields in
// HEADER_ACTIONS_FIELDS (its labels for the label picker, its runtime and backend for Restart worker and
// Fork). A control here that starts to read another field adds it to the list. The header holds the
// callbacks it hands the strip (lib/heldCallback.ts useHeldCallback).
//
// WHETHER IT OFFERS RETRY (groups.ts offersRetry) reads much of the thread and the CLOCK as well: a snooze over
// is a park no longer, so a session the snooze hid offers Retry again the moment its deadline passes. Worked out
// inside the comparison, both snapshots read the same clock after the deadline and agreed, and Retry stayed
// hidden until some field the strip draws happened to change (2026-12-18). So HeaderActions works it out at
// every render of its header and hands the answer to the memoized strip (HeaderActionStrip) as `retry`, which
// the memo compares. It stays this component's own reading and never its caller's, so no surface can hand the
// strip a Retry of its own (HeaderActions.retry.test.ts, 2026-07-23). Anything the strip draws from the clock
// comes in this way.
const HEADER_ACTIONS_FIELDS = ["id", "kind", "foreign", "backend", "runtime", "labels"] as const
const sameDrawnThread = sameFields<ThreadView>(HEADER_ACTIONS_FIELDS)
type HeaderActionsProps = {
  thread: ThreadView
  // THE FULLSCREEN SLOT, one of three, by the surface the header is on: the drawer opens (ExpandThreadLink),
  // the phone's full-screen page closes (CollapseThreadLink), and the pane, which is one page either way,
  // toggles (PaneFullScreenLink).
  fullScreen?: "open" | "close" | "toggle"
  onDoc?: () => void // present only on the thread header → shows the frizz-document icon
  onDone: () => void // legacy Mark-as "done" path (parent-owned mutation)
  onCollapse?: () => void // queue cards → collapse/expand the card body to just its header
  collapsed?: boolean
  doneBusy?: boolean
  // Mutation pass-through for the LEGACY MarkAsButton choreography. Archive/Snooze callbacks belong
  // to ThreadLifecycleActions.
  onStatusMutate?: () => void
  onStatusApplied?: () => void
  onStatusFailed?: () => void
}
export function HeaderActions(props: HeaderActionsProps) {
  return <HeaderActionStrip {...props} retry={offersRetry(props.thread)} />
}
type HeaderActionStripProps = HeaderActionsProps & { retry: boolean }
const HeaderActionStrip = memo(function HeaderActionStrip({
  thread,
  retry,
  fullScreen,
  onDoc,
  onDone,
  onCollapse,
  collapsed,
  doneBusy,
  onStatusMutate,
  onStatusApplied,
  onStatusFailed,
}: HeaderActionStripProps) {
  const isSession = thread.kind === "session"

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {onCollapse && (
        <IconBtn
          label={collapsed ? "Expand" : "Collapse"}
          icon={collapsed ? ChevronsUpDown : ChevronsDownUp}
          size={13}
          onClick={onCollapse}
        />
      )}
      {/* Maintenance FIRST, because the strip runs least→most important left→right and this is the
          verb you reach for about the worker rather than about the thread. */}
      <RestartWorkerButton thread={thread} />
      {onDoc && <IconBtn label="Frizz document" icon={FileText} size={14} onClick={onDoc} />}
      {/* LABELS (ThreadLabels.tsx): filing, like the pin, so it sits with the navigation rather than the
          lifecycle verbs. Every thread Frizz runs has one, whatever its state; a foreign session has no row
          to file a label on. */}
      {isSession && thread.foreign !== true && <LabelPickerButton thread={thread} />}
      {/* THE FULLSCREEN DOOR, one slot, both directions — a real anchor that navigates IN PLACE on a
          plain click and leaves ⌘/middle/right-click to the browser. It replaced the ↗ "Open in new
          tab" arrow on 2026-08-28. Putting the closing half here is what makes the two share a position
          instead of the reader hunting an ArrowLeft at the far end of the header (maintainer 2026-09-02). */}
      {fullScreen === "open" && <ExpandThreadLink slug={thread.id} />}
      {fullScreen === "close" && <CollapseThreadLink slug={thread.id} />}
      {fullScreen === "toggle" && <PaneFullScreenLink slug={thread.id} />}
      {/* FORK (2026-12-04, colinhacks/frizz#216), beside the lifecycle verbs that follow this strip, as the
          maintainer placed it: a new thread from this conversation (`/fork`, lib/threadCommands). What is in
          the prompt box goes as its first message, and an empty box starts `/fork ` for it (lib/forkBox). A
          Claude session Frizz runs only (offersFork). */}
      {offersFork(thread) && <IconBtn data-fork-thread label="Fork thread" icon={GitFork} size={14} onClick={() => forkFromBox(thread.id)} />}
      {isSession ? (
        // A STALLED session (process gone, work unfinished) or one KILLED by an auto-resume usage limit
        // leads with recovery — Retry is the only exit/wait-state verb here; clearing a finished row is
        // the lifecycle verbs' job (snooze, mark as done — ThreadLifecycleActions, after this). offersRetry already excludes foreign (read-only)
        // sessions, and — the point of the 2026-07-23 fix — archived and done-fenced ones, which are at
        // rest on purpose and must not advertise a recovery verb their rail row does not also mark.
        retry ? <RetryButton slug={thread.id} /> : null
      ) : (
        <div className="ml-1">
          <MarkAsButton
            slug={thread.id}
            onDone={onDone}
            doneBusy={doneBusy}
            onMutateStart={onStatusMutate}
            onApplied={onStatusApplied}
            onFailed={onStatusFailed}
          />
        </div>
      )}
    </div>
  )
}, sameProps<HeaderActionStripProps>({
  thread: sameDrawnThread,
  retry: Object.is,
  fullScreen: Object.is,
  onDoc: Object.is,
  onDone: Object.is,
  onCollapse: Object.is,
  collapsed: Object.is,
  doneBusy: Object.is,
  onStatusMutate: Object.is,
  onStatusApplied: Object.is,
  onStatusFailed: Object.is,
}))

// Retry uses the same authoritative recovery path as any other follow-up (see lib/retrySession).
function RetryButton({ slug }: { slug: string }) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const apply = () => {
    setBusy(true)
    // retrySession is now an ordinary eager send: the thread paints as working and its retry message
    // appears as a queued bubble the instant this is clicked, so this local `busy` is only about THIS
    // button's own icon — the thread's feedback no longer waits on the round-trip.
    retrySession(queryClient, slug).finally(() => setBusy(false))
  }
  return (
    <Tooltip label="Retry — resume this session where it left off">
      <button
        onClick={apply}
        disabled={busy}
        aria-label="Retry exited session"
        // A bordered pill paints its whole box, so the lifecycle rule after it takes a wider margin
        // (styles.css, `[data-header-pill]`) to keep the same ink distance a bare icon gets.
        data-header-pill
        onMouseDown={(e) => e.preventDefault()}
        className="ml-1 flex items-center gap-1.5 rounded-md border border-accent/45 bg-accent/10 px-2.5 py-1 text-[12px] font-medium text-accent outline-none transition-colors hover:bg-accent/15 disabled:opacity-50"
      >
        {busy ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
        Retry
      </button>
    </Tooltip>
  )
}

// A quiet icon button with an immediate dark tooltip. onMouseDown-preventDefault keeps DOM focus off the
// button so a click never steals the keyboard from a card's composer. `busy` swaps in a spinner.
function IconBtn({
  label,
  icon: Icon,
  size,
  busy,
  ...rest
}: { label: string; icon: ComponentType<{ size?: number; strokeWidth?: number }>; size: number; busy?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Tooltip label={label}>
      <button
        {...rest}
        aria-label={label}
        onMouseDown={(e) => e.preventDefault()}
        className={HEADER_ICON_CLASS}
      >
        {busy ? <Loader2 size={size} strokeWidth={2} className="animate-spin" /> : <Icon size={size} strokeWidth={2} />}
      </button>
    </Tooltip>
  )
}

