import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react"
import { flushSync } from "react-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useSnapshot } from "valtio"
import { AlarmClock, Bot, ChevronRight, Clock, Copy, ExternalLink, FileText, GitFork, Github, ListTodo, ListTree, Loader2, Pencil, Pin, PinOff, Radio, RefreshCw, RotateCcw, RotateCw, Tag, TerminalSquare, type LucideIcon } from "lucide-react"
import { isChildThread, SNOOZE_PROMPT_MAX, standingSnooze, type ThreadLinkView, type ThreadView } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { showToast, store, threadBySlug } from "../store.ts"
import type { BoardSnapshot } from "@frizz/shared"
import { isPinned, offersRetry } from "../groups.ts"
import { renameThread, useShownTitle } from "../lib/pendingRename.ts"
import { setPinned } from "../lib/optimisticPin.ts"
import {
  DEFAULT_SNOOZE_PRESET,
  SNOOZE_PRESETS,
  activitySnoozeRow,
  formatSnoozeWake,
  localDateTimeInputValue,
  parseLocalSnooze,
  snoozeLength,
  snoozePresetInstant,
  snoozeState,
  type SnoozePreset,
} from "../lib/snooze.ts"
import { undoSnoozeAction } from "../lib/mobileTriage.ts"
import { threadLifecycleAvailability } from "../lib/threadLifecycle.ts"
import { aiRenameAvailability, manualThreadTitleSeed, THREAD_TITLE_MAX_LENGTH, threadTitleToCommit } from "../lib/threadTitle.ts"
import { copyTextToClipboard } from "../lib/clipboard.ts"
import { standaloneThreadHref } from "../lib/standaloneThreadRoute.ts"
import { openLocalPath } from "../lib/local-file-links.ts"
import { retrySession } from "../lib/retrySession.ts"
import { offersFork } from "../lib/forkDividers.ts"
import { forkFocusesBox, forkFromBox } from "../lib/forkBox.ts"
import { restartWorker } from "../lib/restartWorker.ts"
import { useDevFrizzBuild } from "../lib/devBuild.ts"
import { offersRestartWorker } from "../lib/threadMaintenance.ts"
import { profileGridDisplayParts } from "../lib/profileGrid.ts"
import { antigravityProfileGroup, antigravitySelection } from "../lib/antigravityProfile.ts"
import { keyProject } from "../lib/threadKey.ts"
import { useAntigravityModels } from "../hooks/useAntigravityModels.ts"
import { contextLine, displayUrl, isLoopbackUrl } from "../lib/mobileThread.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { focusInTap } from "../lib/focusInTap.ts"
import { MobileBottomSheet, SHEET_BUTTON, SHEET_BUTTON_SOLID, SheetKeyboardFooter, SheetPageTitle } from "./MobileBottomSheet.tsx"
import { PhoneWaitRowsContext } from "./AwaitingBackgroundCard.tsx"
import { HumanTodoList } from "./AwaitingSteps.tsx"
import { GoalMark, PromptPanel } from "./RecurringPromptControl.tsx"
import { StateButton } from "./ThreadLifecycle.tsx"
import { ThreadLabelDots, ThreadLabelsPage } from "./MobileLabels.tsx"
import { useShownLabels } from "./ThreadLabels.tsx"
import { useLabelsEnabled } from "../lib/threadLabels.ts"
import { phoneRestVerb } from "./PhoneDoneButton.tsx"
import { useThreadWorkGroups, type WorkGroup, type WorkKind } from "./threadWorkGroups.tsx"
import { useMissingChildThreads, type ChatMessage } from "../hooks.ts"
import { useRestingChildren } from "../lib/doneHistory.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { NO_AUTOFILL, useNoAutofill } from "../lib/autofill.ts"

// THE PHONE'S ⋯ SHEET — everything a thread can do that is not on its bottom bar.
//
// ON THE THREAD PAGE THE BAR HAS WHAT MOVES THE THREAD ON (Snooze and Mark done, in its caret's menu:
// PhoneBarMenu, 2026-12-22), and this has what describes it: its goal, labels, what it has running, files, pin, name and link, with
// Fork and the recovery verbs. The board's long-press has no bar under it, so there it lists them all.
//
// What the desktop keeps in two places — the header (its icon strip, the context reading, snooze and mark
// as done) and the prompt box's rail (the Goal) — is ONE list here (mockup v2 §4): Snooze, Goal, a row per
// kind of running work (WORK_VIEWS), Files and links, a rule, then Pin, Rename, Copy link and the conditional
// recovery verbs. Pin joined it on 2026-11-29, when the board's bottom bar gave the Pinned shelf a tab of
// its own (colinhacks/frizz#91): a tab the phone could not fill would have been a dead end. A row that does not apply to this thread is not drawn, rather than drawn disabled: a
// phone list has no room for things you cannot do.
//
// It is opened from TWO places, which is why it takes a slug rather than a thread and owns its whole
// lifecycle: the thread page's ⋯ (MobileThreadHeader), and a long-press on a board row (MobileBoard).
// Neither caller needs a drawer underneath it. From the thread page the sheet opens `underHeader`, and the
// header stays in view above it, naming the thread, its model and its effort: so the list drops its title,
// and its footer drops the model when the header's line shows it whole, rather than draw either twice on
// one screen. The long-press keeps both, since nothing else on the board says which row was pressed or
// what runs it (colinhacks/frizz#207).
//
//   <ThreadActionsSheet slug={t.id} onClose={() => setOpen(false)} />
//
// MOUNTED MEANS OPEN. The caller renders it while it wants the sheet and drops it in `onClose`. That is
// the shape the app's other phone sheets have, and it is what lets the sheet take its own history entry
// on mount (lib/backDismiss) — so a phone's Back closes the sheet before it closes anything else.
//
// Sub-views (the snooze presets, the Goal editor, the file list, rename) swap in place inside the one
// sheet, each with a ‹ back to the list. They are not separate history entries: Back from anywhere in
// the sheet closes the sheet.
export type ThreadActionsView = "actions" | "snooze" | "snooze-custom" | "goal" | "labels" | "todos" | WorkView | "files" | "rename"

export interface ThreadActionsSheetProps {
  /** The thread the sheet acts on. */
  slug: string
  /** The sheet has closed — by Back, a scrim tap, Escape, or an action that finishes it. Unmount it. */
  onClose: () => void
  /** The thread is off the reader's plate: marked done, or snoozed, from any row of the sheet. The thread
   *  page moves on here (lib/mobileTriage `leaveFiledThread`); the board has nothing to leave and leaves it
   *  out. Runs after `onClose` and after the sheet's history entry is gone, so a navigation it starts
   *  replaces the right entry. */
  onFiled?: () => void
  /** Where the sheet opens. The board's long-press opens the list; a caller that wants one sub-view
   *  straight away (a "files" affordance, say) can name it. */
  initialView?: ThreadActionsView
  /** Opened under the thread page's header, which already shows the title, and the model and effort unless
   *  its line was cut off before them (`modelInView: false`). `barActs`: the page's bottom bar carries Snooze
   *  and Mark done (PhoneBarMenu), so the list leaves both out. */
  underHeader?: { modelInView: boolean; barActs: boolean }
  /** The thread page's transcript, for the Codex shells only it reports (lib/transcriptShells). The board's
   *  long-press leaves it out rather than read a whole transcript over a phone's connection to list them. */
  messages?: readonly ChatMessage[]
}

export function ThreadActionsSheet({ slug, onClose, onFiled, initialView = "actions", underHeader, messages }: ThreadActionsSheetProps) {
  const snap = useSnapshot(store)
  const thread = threadBySlug(snap.board as BoardSnapshot | null, slug)
  const [view, setView] = useState<ThreadActionsView>(initialView)
  const dismiss = useBackDismiss(onClose)
  // Rename's field is drawn and focused inside the tap on its row, so a phone raises the keyboard for it
  // (lib/focusInTap.ts). A frame later, it took a second tap on the field.
  const renameField = useRef<HTMLInputElement>(null)
  const startRename = () => focusInTap(() => renameField.current, { commit: () => setView("rename"), select: true })
  // A thread that leaves the board while its sheet is up (archived elsewhere, another tab) has nothing
  // left to act on.
  useEffect(() => {
    if (snap.board && !thread) dismiss()
  }, [snap.board, thread, dismiss])
  const title = useShownTitle(thread)
  const seenWork = useRef(new Set<WorkView>())
  if (!thread) return null
  return (
    <MobileBottomSheet
      title={`Thread actions: ${title}`}
      onRequestClose={() => dismiss()}
      dataAttr="data-thread-actions-sheet"
      scrollKey={view}
      footer={view === "rename" ? <RenameSave /> : undefined}
    >
      {view === "actions" ? (
        <ActionsList thread={thread} title={title} underHeader={underHeader} messages={messages} seenWork={seenWork.current} setView={setView} startRename={startRename} dismiss={dismiss} closeNow={() => flushSync(onClose)} onFiled={onFiled} />
      ) : view === "snooze" ? (
        <SnoozeView thread={thread} back={() => setView("actions")} custom={() => setView("snooze-custom")} dismiss={dismiss} onFiled={onFiled} />
      ) : view === "snooze-custom" ? (
        <CustomSnoozeView thread={thread} back={() => setView("snooze")} dismiss={dismiss} onFiled={onFiled} />
      ) : view === "goal" ? (
        <GoalView thread={thread} back={() => setView("actions")} />
      ) : view === "labels" ? (
        <ThreadLabelsPage thread={thread} back={() => setView("actions")} />
      ) : view === "todos" ? (
        <TodosSheetView thread={thread} back={() => setView("actions")} />
      ) : isWorkView(view) ? (
        <WorkListView view={view} thread={thread} messages={messages} back={() => setView("actions")} dismiss={dismiss} />
      ) : view === "files" ? (
        <FilesView thread={thread} back={initialView === "files" ? undefined : () => setView("actions")} dismiss={dismiss} />
      ) : (
        <RenameView thread={thread} field={renameField} back={() => setView("actions")} dismiss={dismiss} />
      )}
    </MobileBottomSheet>
  )
}

// ── the list ──────────────────────────────────────────────────────────────────────────────────────

function ActionsList({ thread, title, underHeader, messages, seenWork, setView, startRename, dismiss, closeNow, onFiled }: {
  thread: ThreadView
  title: string
  underHeader: ThreadActionsSheetProps["underHeader"]
  messages: ThreadActionsSheetProps["messages"]
  /** The kinds of work the sheet has listed since it opened. */
  seenWork: Set<WorkView>
  setView: (view: ThreadActionsView) => void
  startRename: () => void
  dismiss: (then?: () => void) => void
  /** Unmount the sheet in this tap, for a row that then focuses a field outside it (QueuedMessageSheet). */
  closeNow: () => void
  onFiled: (() => void) | undefined
}) {
  const queryClient = useQueryClient()
  const devBuild = useDevFrizzBuild()
  const lifecycle = threadLifecycleAvailability(thread)
  const owned = thread.kind === "session" && thread.foreign !== true
  const pinned = isPinned(thread)
  // A child thread drawn under its parent is a row of no band, so the shelf could never show it.
  const pinnable = owned && !isChildThread(thread)
  const snooze = standingSnooze(thread)
  const goalOn = thread.recurringPrompt?.stopHook === true || thread.recurringPrompt?.heartbeat === true || thread.recurringPrompt?.postCompaction === true
  const links = thread.links ?? []
  const todos = thread.humanTodos ?? []
  const work = useThreadWorkGroups(thread, messages, { descendants: true })
  for (const { kind } of work) seenWork.add(WORK_VIEW_OF[kind])
  const running = thread.runtime === "running" || thread.runtime === "spawning"
  const retry = owned && offersRetry(thread)
  const restart = offersRestartWorker(thread, devBuild)
  const modelEffort = useModelEffortLabel(thread)
  const labels = useShownLabels(thread)
  const labelsOn = useLabelsEnabled()
  const context = contextLine(thread.context)
  const barActs = underHeader?.barActs === true
  const foot = [context, underHeader?.modelInView ? null : modelEffort].filter(Boolean).join(" · ")

  const copyLink = () => {
    // The thread's own address, its full-screen page — the one that shows this thread wherever it is
    // opened, rather than a board that happens to have it open.
    const href = new URL(standaloneThreadHref(thread.id), location.origin).href
    dismiss(() => {
      copyTextToClipboard(href)
        .then(() => showToast("Link copied"))
        .catch((error) => showToast(`Couldn’t copy: ${(error as Error).message.slice(0, 80)}`))
    })
  }

  return (
    <div data-thread-actions-list>
      {!underHeader && <SheetTitle>{title}</SheetTitle>}
      {lifecycle.snooze && !barActs && (
        <ActionRow
          data="snooze"
          icon={<AlarmClock size={19} />}
          label="Snooze"
          // Only a snooze the thread HAS. The phone's default length (Settings → Snooze length) stood here
          // until 2026-12-03, and "1d" beside Goal's "off" read as a state: snoozed for a day.
          value={snooze && snoozeLength(snooze)}
          chevron
          onClick={() => setView("snooze")}
        />
      )}
      {owned && (
        <ActionRow
          data="goal"
          icon={<GoalMark size={19} className={goalOn ? "text-attention-90" : undefined} />}
          label="Goal"
          value={goalOn ? "on" : "off"}
          chevron
          onClick={() => setView("goal")}
        />
      )}
      {/* The header's tag on a desktop (HeaderActions, ThreadLabels.tsx): the thread's labels as their dots.
          Labels are an experiment (lib/threadLabels.ts useLabelsEnabled). */}
      {owned && labelsOn && (
        <ActionRow data="labels" icon={<Tag size={19} />} label="Labels" mark={<ThreadLabelDots names={labels} />} chevron onClick={() => setView("labels")} />
      )}
      {todos.length > 0 && (
        <ActionRow data="todos" icon={<ListTodo size={19} />} label="To-do" value={String(todos.filter((todo) => !todo.done).length)} chevron onClick={() => setView("todos")} />
      )}
      {/* ONE ROW PER KIND of running work, for the kinds the thread has. A row whose work ends while the sheet is
          open stays, grayed: one that left would put its neighbor under the finger. */}
      {(Object.keys(WORK_VIEWS) as WorkView[]).filter((view) => seenWork.has(view)).map((view) => {
        const { label, icon: Icon } = WORK_VIEWS[view]
        const n = rowCount(work.filter(({ kind }) => WORK_VIEW_OF[kind] === view))
        return <ActionRow key={view} data={view} disabled={n === 0} icon={<Icon size={19} />} label={label} value={String(n)} chevron onClick={() => setView(view)} />
      })}
      {links.length > 0 && (
        <ActionRow data="files" icon={<FileText size={19} />} label="Files and links" value={String(links.length)} chevron onClick={() => setView("files")} />
      )}
      {/* Finishing a turn in flight is a decision with a dialog behind it (mockup v2, "Working"). Same button,
          same confirmation path as the desktop header's check — only the chrome is a row. So is the Done of a
          rest whose own verb is Snooze (phoneRestVerb, 2026-12-02). A finished thread is filed from the board
          with a swipe, or from its own page. */}
      {lifecycle.archive && !barActs && (running || phoneRestVerb(thread) === "snooze") && (
        <StateButton
          thread={thread}
          iconSize={19}
          iconClassName="shrink-0 text-muted"
          onArchived={() => dismiss(onFiled)}
          onSnoozed={() => dismiss(onFiled)}
          className={`${ROW_CLASS} !gap-[14px] !font-normal`}
        />
      )}
      <div className="my-1 h-px bg-border" />
      {/* One pin per thread, shared across project boards, All projects and the phone. The row moves at once
          (lib/optimisticPin), so the sheet closes onto the list it went to. */}
      {pinnable && (
        <ActionRow
          data={pinned ? "unpin" : "pin"}
          icon={pinned ? <PinOff size={19} /> : <Pin size={19} />}
          label={pinned ? "Unpin" : "Pin"}
          onClick={() => dismiss(() => {
            setPinned(thread, !pinned)
              .then(() => showToast(pinned ? "Unpinned" : "Pinned"))
              .catch((error: unknown) => showToast(`${pinned ? "Unpin" : "Pin"} failed: ${String(error instanceof Error ? error.message : error).slice(0, 80)}`))
          })}
        />
      )}
      {owned && <ActionRow data="rename" icon={<Pencil size={19} />} label="Rename" onClick={startRename} />}
      <ActionRow data="copy-link" icon={<Copy size={19} />} label="Copy link" onClick={copyLink} />
      {/* The header's Fork on a desktop (HeaderActions): what is in the prompt box starts a fork, and an empty
          box starts `/fork ` for its first message. That box takes the caret, and iOS raises the keyboard only
          for a focus made in the tap (lib/focusInTap.ts), so then the sheet closes at once rather than through
          Back, as Take back to edit does. Words in the box fork and open the fork, a navigation that waits for
          the sheet's history entry to come off. */}
      {offersFork(thread) && (
        <ActionRow
          data="fork"
          icon={<GitFork size={19} />}
          label="Fork thread"
          onClick={() => {
            if (!forkFocusesBox(thread.id)) return dismiss(() => forkFromBox(thread.id))
            closeNow()
            forkFromBox(thread.id)
          }}
        />
      )}
      {retry && (
        <ActionRow data="retry" icon={<RotateCcw size={19} />} label="Retry" onClick={() => dismiss(() => void retrySession(queryClient, thread.id))} />
      )}
      {restart && (
        <ActionRow data="restart-worker" icon={<RefreshCw size={19} />} label="Restart worker" onClick={() => dismiss(() => void restartWorker(queryClient, thread.id))} />
      )}
      {foot && <div data-thread-actions-foot className="px-[18px] pt-2.5 text-[12.5px] leading-[17px] text-muted">{foot}</div>}
    </div>
  )
}

// ── snooze ────────────────────────────────────────────────────────────────────────────────────────

// The desktop header's snooze menu, as a list: the same presets, the same `setThreadSnooze` and the same
// toasts. Like that menu, every tap picks a span directly with no remembered default (the board's swipe
// scrubs hourly through 1w by distance, lib/swipeSnooze.ts).
interface SnoozePageProps {
  thread: ThreadView
  back: () => void
  dismiss: (then?: () => void) => void
  /** Required, so a snooze page cannot be mounted without saying whether its thread page moves on. */
  onFiled: (() => void) | undefined
}

/** Close the sheet on a snooze that landed. Over the thread page the triage loop moves on, as at the bar's
 *  Snooze, and the toast carries the way back; over the board the row leaves the list and that is all. */
function snoozeLanded({ thread, dismiss, onFiled }: Omit<SnoozePageProps, "back">, message: string): void {
  dismiss(() => {
    onFiled?.()
    showToast(message, onFiled ? { action: undoSnoozeAction(thread) } : undefined)
  })
}

function useSnoozeApply(page: Omit<SnoozePageProps, "back">) {
  const { thread, dismiss } = page
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function apply(until: string | null, prompt: string | null = null): Promise<void> {
    setBusy(true)
    setError("")
    try {
      await rpc.setThreadSnooze({ slug: thread.id, sessionId: thread.sessionId ?? "", until, prompt: until ? prompt : null })
      if (until) snoozeLanded(page, `${prompt ? "Bump scheduled" : "Snoozed"} · ${formatSnoozeWake(until)}`)
      else dismiss(() => showToast("Snooze cleared"))
    } catch (err) {
      const message = err instanceof Error ? err.message : "Snooze failed"
      showToast(message.slice(0, 100))
      setError(message)
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, apply }
}

export function SnoozeView({ thread, back, custom, dismiss, onFiled }: Omit<SnoozePageProps, "back"> & {
  /** Absent where this page is the first one: the bar's caret on a finished thread (PhoneBarMenu). */
  back: (() => void) | undefined
  custom: () => void
}) {
  const snooze = standingSnooze(thread)
  const { busy, apply } = useSnoozeApply({ thread, dismiss, onFiled })
  const pick = (preset: SnoozePreset) => {
    void apply(snoozePresetInstant(preset))
  }
  // "UNTIL ACTIVITY", under the clock times as the desktop's alarm-clock menu has it (SnoozeMenu, lib/snooze
  // activitySnoozeRow). While a turn runs the desktop grays the row and gives the reason on hover; a phone has no
  // hover, and a grayed row with its reason spelled out under it is a caption for a control that does nothing,
  // so here the row is simply absent.
  const activity = activitySnoozeRow(thread)
  // Whichever snooze the thread is in — set here, by the bar's Snooze or the card's — is stated above the
  // rows, with the Wake now that clears it (setThreadSnooze's `until: null` clears any), as the desktop's
  // menu does.
  const [parkBusy, setParkBusy] = useState(false)
  const park = async (call: (at: { slug: string; sessionId: string }) => Promise<void>, message: string) => {
    setParkBusy(true)
    try {
      await call({ slug: thread.id, sessionId: thread.sessionId ?? "" })
      snoozeLanded({ thread, dismiss, onFiled }, message)
    } catch (error) {
      showToast((error instanceof Error ? error.message : "Snooze failed").slice(0, 100))
      setParkBusy(false)
    }
  }
  return (
    <div data-thread-actions-snooze>
      {back ? <SheetPageTitle back={back}>Snooze</SheetPageTitle> : <SheetTitle>Snooze</SheetTitle>}
      {snooze && <p data-thread-actions-snoozed={snooze.kind} className="px-[18px] pb-2 text-[13px] text-muted">{snoozeState(snooze)}</p>}
      {SNOOZE_PRESETS.map((preset) => (
        <ActionRow
          key={preset.value}
          data={`snooze-${preset.value}`}
          disabled={busy}
          icon={<AlarmClock size={19} />}
          label={preset.label}
          value={preset.detail}
          onClick={() => pick(preset.value)}
        />
      ))}
      {activity.enabled && (
        <ActionRow
          data="snooze-activity"
          disabled={busy || parkBusy}
          icon={<AlarmClock size={19} />}
          label="Until activity"
          onClick={() => void park(rpc.snoozeAwaitingBackground, "Snoozed until activity")}
        />
      )}
      <div className="my-1 h-px bg-border" />
      <ActionRow data="snooze-custom" disabled={busy} icon={<Pencil size={19} />} label="Custom time & prompt…" chevron onClick={custom} />
      {snooze && <ActionRow data="snooze-wake" disabled={busy} icon={<RotateCcw size={19} />} label="Wake now" onClick={() => void apply(null)} />}
    </div>
  )
}

export function CustomSnoozeView({ thread, back, dismiss, onFiled }: SnoozePageProps) {
  const { busy, error, setError, apply } = useSnoozeApply({ thread, dismiss, onFiled })
  // Opens on the clock already set, else a day out — the desktop dialog's seed.
  const [clock] = useState(() => { const snooze = standingSnooze(thread); return snooze?.kind === "until" ? snooze : undefined })
  const [value, setValue] = useState(() => localDateTimeInputValue(new Date(clock?.until ?? snoozePresetInstant(DEFAULT_SNOOZE_PRESET))))
  const [prompt, setPrompt] = useState(clock?.prompt ?? "")
  const min = useMemo(() => localDateTimeInputValue(new Date(Date.now() + 60_000)), [])
  const timeId = useId()
  const promptId = useId()
  const submit = () => {
    const parsed = parseLocalSnooze(value)
    if (!parsed.ok) return setError(parsed.message)
    const text = prompt.trim()
    if (text.length > SNOOZE_PROMPT_MAX) return setError(`Prompt is too long (${text.length}/${SNOOZE_PROMPT_MAX})`)
    void apply(parsed.until, text || null)
  }
  return (
    <form data-thread-actions-snooze-custom className="flex flex-col" onSubmit={(event) => { event.preventDefault(); submit() }}>
      <SheetPageTitle back={back}>Custom snooze</SheetPageTitle>
      <div className="flex flex-col gap-2 px-[18px]">
        <label htmlFor={timeId} className="text-[13px] font-medium text-muted">Wake at this local time</label>
        {/* 16px: iOS zooms the page into any field set smaller. */}
        <input
          id={timeId}
          type="datetime-local"
          required
          min={min}
          value={value}
          onChange={(event) => { setValue(event.target.value); setError("") }}
          className="h-11 w-full rounded-lg border border-border bg-bg px-3 text-[16px] text-fg outline-none focus:border-border-strong"
        />
        <label htmlFor={promptId} className="mt-2 text-[13px] font-medium text-muted">
          Then send this prompt <span className="font-normal text-muted-70">(optional)</span>
        </label>
        <textarea
          id={promptId}
          {...NO_AUTOFILL}
          rows={3}
          maxLength={SNOOZE_PROMPT_MAX}
          placeholder="e.g. Check whether CI went green and land it if so."
          value={prompt}
          onChange={(event) => { setPrompt(event.target.value); setError("") }}
          className="w-full resize-none rounded-lg border border-border bg-bg px-3 py-2 text-[16px] leading-[22px] text-fg outline-none placeholder:text-muted-50 focus:border-border-strong"
        />
        <p className="text-[12.5px] text-muted">
          {prompt.trim() ? "Frizz will resume this thread with the prompt at the wake time." : "Leave it empty to just bring the thread back to your queue."}
        </p>
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
        <button
          type="submit"
          disabled={busy}
          className="mt-1 flex h-[46px] items-center justify-center gap-2 rounded-xl bg-fg text-[15.5px] font-semibold text-bg outline-none disabled:opacity-45"
        >
          {busy && <Loader2 size={16} className="animate-spin" />}
          {prompt.trim() ? "Snooze and bump" : "Snooze"}
        </button>
      </div>
    </form>
  )
}

// ── goal ──────────────────────────────────────────────────────────────────────────────────────────

// The desktop's Goal panel, full width. Leaving this view — ‹, the scrim, Back — unmounts the panel,
// and the unmount is its save, exactly as dismissing the desktop popover is.
function GoalView({ thread, back }: { thread: ThreadView; back: () => void }) {
  return (
    <div data-thread-actions-goal>
      <SheetPageTitle back={back}>Goal</SheetPageTitle>
      {/* The panel is drawn at the desktop popover's 11–12px scale; the phone reads at 13–16. The fields go
          to 16px because iOS zooms the whole page into any field set smaller. */}
      <div className="px-[18px] text-[13.5px] leading-relaxed text-fg [&_input]:!text-[16px] [&_textarea]:!min-h-[6rem] [&_textarea]:!text-[16px] [&_textarea]:!leading-[22px]">
        <PromptPanel thread={thread} armed={thread.recurringPrompt} close={back} heading={false} />
      </div>
    </div>
  )
}

// ── running work ──────────────────────────────────────────────────────────────────────────────────

/** The lists of running work, in the order of the counts over a desktop prompt box (lib/queueOpsCounts). */
const WORK_VIEWS = {
  agents: { label: "Sub-agents", icon: Bot },
  children: { label: "Child threads", icon: ListTree },
  shells: { label: "Shells", icon: TerminalSquare },
  github: { label: "GitHub", icon: Github },
  monitors: { label: "Monitors", icon: Radio },
  timers: { label: "Timers", icon: Clock },
} satisfies Record<string, { label: string; icon: LucideIcon }>
type WorkView = keyof typeof WORK_VIEWS
const isWorkView = (view: ThreadActionsView): view is WorkView => view in WORK_VIEWS

/** Which list each kind is on. The watched pull requests, issues and workflow runs share GitHub's. */
const WORK_VIEW_OF: Record<WorkKind, WorkView> = {
  agents: "agents",
  children: "children",
  shells: "shells",
  prs: "github",
  issues: "github",
  runs: "github",
  commands: "monitors",
  timers: "timers",
}

const rowCount = (groups: readonly WorkGroup[]) => groups.reduce((n, group) => n + group.rows.length, 0)

// One kind of running work, in the full-screen rail's own rows (threadWorkGroups) at this sheet's size. A tap
// opens what the rail's row opens. GitHub's list names its parts, as the rail does; the rest are their title.
function WorkListView({ view, thread, messages, back, dismiss }: { view: WorkView; thread: ThreadView; messages: ThreadActionsSheetProps["messages"]; back: () => void; dismiss: (then?: () => void) => void }) {
  // A long-press on the board opens this over no thread surface, which is what reads them elsewhere.
  useRestingChildren(thread.id, useMissingChildThreads(thread.id))
  const groups = useThreadWorkGroups(thread, messages, { descendants: true }).filter(({ kind }) => WORK_VIEW_OF[kind] === view)
  const rows = useMemo(() => ({ open: dismiss }), [dismiss])
  return (
    <div data-thread-actions-work={view}>
      <SheetPageTitle back={back} count={rowCount(groups)}>{WORK_VIEWS[view].label}</SheetPageTitle>
      {groups.length === 0 && <p className="px-[18px] pb-2 text-[14px] text-muted">None any more.</p>}
      <PhoneWaitRowsContext value={rows}>
        {groups.map((group) => (
          <section key={group.kind} aria-label={group.head}>
            {view === "github" && <div className="px-[18px] pb-0.5 pt-3 text-[12.5px] font-medium leading-4 text-muted">{group.head}</div>}
            {group.rows}
          </section>
        ))}
      </PhoneWaitRowsContext>
    </div>
  )
}

// ── files and links ───────────────────────────────────────────────────────────────────────────────

// Everything the worker registered for this thread (the rows ThreadLinks draws in the desktop's
// Files and Links panels, over the composer), newest first. A file opens in the reader; a link opens in a new tab — except a link to
// the machine Frizz runs on, which from a phone is the phone itself: it says so and opens nothing.
// The phone's way to the list when the thread is not resting on it. The bar's Send is not this list's,
// so it keeps its own, as the card does.
function TodosSheetView({ thread, back }: { thread: ThreadView; back: () => void }) {
  return (
    <div data-thread-actions-todos>
      <SheetPageTitle back={back} count={(thread.humanTodos ?? []).filter((todo) => !todo.done).length}>To-do</SheetPageTitle>
      <div className="px-[18px] pb-3 text-[14px] leading-[21px]"><HumanTodoList thread={thread} sends /></div>
    </div>
  )
}

function FilesView({ thread, back, dismiss }: { thread: ThreadView; back?: () => void; dismiss: (then?: () => void) => void }) {
  const links = [...(thread.links ?? [])].reverse()
  return (
    <div data-thread-actions-files>
      {back ? (
        <SheetPageTitle back={back} count={links.length}>Files and links</SheetPageTitle>
      ) : (
        <SheetTitle count={links.length}>Files and links</SheetTitle>
      )}
      {links.length === 0 && <p className="px-[18px] pb-2 text-[14px] text-muted">Nothing registered yet.</p>}
      {links.map((link) => <LinkRow key={link.id} link={link} dismiss={dismiss} />)}
    </div>
  )
}

function LinkRow({ link, dismiss }: { link: ThreadLinkView; dismiss: (then?: () => void) => void }) {
  const isUrl = link.kind === "link"
  const loopback = isUrl && isLoopbackUrl(link.target)
  const projectDir = useSnapshot(store).board?.projectDir
  const second = isUrl ? (loopback ? `${displayUrl(link.target)} — not reachable from this phone` : displayUrl(link.target)) : displayPath(link.target, projectDir)
  const body = (
    <>
      <span className="flex h-[21px] w-[19px] shrink-0 items-center justify-center text-muted">
        {isUrl ? <ExternalLink size={19} /> : <FileText size={19} />}
      </span>
      <span className="min-w-0 flex-1">
        <span data-link-label className="block truncate text-[15.5px] leading-[21px] text-fg">{link.label}</span>
        <span data-link-destination className="block truncate text-[12.5px] leading-[17px] text-muted">{second}</span>
      </span>
      {!loopback && <ChevronRight size={15} className="shrink-0 self-center text-muted-70" />}
    </>
  )
  const cls = "flex min-h-[56px] w-full items-start gap-[14px] px-[18px] py-[9px] text-left outline-none focus-visible:bg-hover"
  if (loopback) return <div data-thread-link={link.id} data-link-unreachable title={link.target} className={cls}>{body}</div>
  if (isUrl) {
    return (
      <a data-thread-link={link.id} title={link.target} href={link.target} target="_blank" rel="noopener noreferrer" className={`${cls} active:bg-hover`} onClick={() => dismiss()}>
        {body}
      </a>
    )
  }
  return (
    <button type="button" data-thread-link={link.id} title={link.target} className={`${cls} active:bg-hover`} onClick={() => dismiss(() => openLocalPath(link.target))}>
      {body}
    </button>
  )
}

/** A registered file's second line: relative to the project when it is inside it (`plans/x.md`), else the
 *  last two segments (`…/scratch/notes.md`) — an absolute path truncated at the end loses exactly the
 *  file name, which is the part a reader identifies it by. The full path is the row's title. */
function displayPath(path: string, projectDir: string | undefined): string {
  if (projectDir && path.startsWith(`${projectDir.replace(/\/+$/, "")}/`)) return path.slice(projectDir.replace(/\/+$/, "").length + 1)
  const parts = path.split("/").filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : path
}

// ── rename ────────────────────────────────────────────────────────────────────────────────────────

// The header's click-to-type rename (ThreadTitle), as a field: the same seed, the same no-op rules for
// an empty or unchanged name, the same RPC and toasts. Claude's rename rides along where the header
// offers it on hover — a phone has no hover, so here it is a row.
//
// Save closes the sheet at once, onto a row and header already wearing the new name (lib/pendingRename),
// as Enter closes the header's editor: the old name put back is how a refusal shows, with its toast. The
// field opens focused, keyboard up (startRename above), so Save rides the keyboard in the sheet's footer.
const RENAME_FORM = "thread-actions-rename"

function RenameSave() {
  return (
    <SheetKeyboardFooter>
      <button
        type="submit"
        form={RENAME_FORM}
        // A press that blurred the field first would drop the keyboard, and the button with it, from
        // under the finger before the tap lands.
        onPointerDown={(event) => event.preventDefault()}
        className={`${SHEET_BUTTON} ${SHEET_BUTTON_SOLID} flex-1`}
      >
        Save
      </button>
    </SheetKeyboardFooter>
  )
}

function RenameView({ thread, field, back, dismiss }: {
  thread: ThreadView
  field: RefObject<HTMLInputElement | null>
  back: () => void
  dismiss: (then?: () => void) => void
}) {
  const noAutofill = useNoAutofill()
  const shown = useShownTitle(thread)
  const [draft, setDraft] = useState(() => manualThreadTitleSeed(shown, thread.id))
  const aiRename = useMutation({ mutationFn: () => rpc.aiRenameThread({ slug: thread.id }) })
  const ai = aiRenameAvailability(thread)
  const commit = () => {
    const title = threadTitleToCommit(draft, shown)
    if (!title) return back()
    // Not a useMutation: the sheet unmounts before the server answers, and a mutation's own callbacks
    // die with the component that made it.
    const renamed = renameThread(thread.id, title)
    dismiss()
    renamed.then(
      () => showToast("Thread renamed"),
      (error: unknown) => showToast(error instanceof Error ? error.message : "Could not rename thread"),
    )
  }
  return (
    <form id={RENAME_FORM} data-thread-actions-rename onSubmit={(event) => { event.preventDefault(); commit() }}>
      <SheetPageTitle back={back}>Rename</SheetPageTitle>
      <div className="px-[18px]">
        <input
          ref={field}
          aria-label="Thread title"
          {...noAutofill}
          value={draft}
          maxLength={THREAD_TITLE_MAX_LENGTH}
          onChange={(event) => setDraft(event.target.value)}
          // The sheet, not the drawer under it, owns this Escape (see ThreadSheet's data-claims-escape).
          data-claims-escape
          className="h-11 w-full rounded-lg border border-border bg-bg px-3 text-[16px] text-fg outline-none focus:border-border-strong"
        />
      </div>
      {ai.show && (
        <>
          <div className="mt-3 mb-1 h-px bg-border" />
          <ActionRow
            data="ai-rename"
            disabled={aiRename.isPending}
            icon={aiRename.isPending ? <Loader2 size={19} className="animate-spin" /> : <RotateCw size={19} />}
            label={aiRename.isPending ? "Claude is naming it…" : "Rename with Claude"}
            onClick={() => {
              if (!ai.enabled) return showToast(ai.label)
              aiRename.mutate(undefined, {
                onSuccess: ({ title }) => dismiss(() => showToast(`Renamed to “${title}”`)),
                onError: (error) => showToast(error instanceof Error ? error.message : "Could not rename with Claude", { duration: 7000 }),
              })
            }}
          />
        </>
      )}
    </form>
  )
}

// ── shared pieces ─────────────────────────────────────────────────────────────────────────────────

/** `Opus 5 · High` — the composer chip's reading, in running text. Reads the composer's own cached
 *  profile query, so it names the same edition the chip does (a running thread's actual model, via
 *  `runningModelLabel`, not whatever its family resolves to now). */
export function useModelEffortLabel(thread: ThreadView | undefined): string | null {
  const owned = Boolean(thread && !thread.foreign && thread.kind === "session")
  const readAndAnswerHost = useReadAndAnswerHost()
  const profiles = useQuery({
    queryKey: ["threadProfileOptions", thread?.id ?? ""],
    queryFn: () => rpc.threadProfileOptions({ slug: thread!.id }),
    enabled: owned && !readAndAnswerHost,
    staleTime: 5_000,
  })
  // An Antigravity thread's row holds a slug (`antigravity:gemini-3.8-flash`), and its names are the
  // account's own list: the one the composer's chip already reads, so this is one observer more on that
  // query. Until it arrives the line names the model by its id.
  const antigravity = thread?.backend === "antigravity"
  const antigravityModels = useAntigravityModels(thread ? keyProject(thread.id) : undefined, owned && antigravity && !readAndAnswerHost)
  if (!thread) return null
  const model = thread.model?.trim()
  const effort = thread.effort?.trim()
  if (!model && !effort && !thread.runningModelLabel) return null
  const groups = antigravity
    ? [antigravityProfileGroup({ models: antigravityModels.models, loading: antigravityModels.loading, saved: { model, effort } })]
    : [{ id: thread.backend ?? "claude", label: "", options: profiles.data?.options ?? [] }]
  const parts = profileGridDisplayParts(groups, antigravity ? antigravitySelection(model, effort) : { model, effort }, "", thread.runningModelLabel)
  const name = [parts.name, parts.edition].filter(Boolean).join(" ")
  // `parts.effort` is already the effort's label ("High"), the word the model chip prints.
  return [name || null, parts.effort].filter(Boolean).join(" · ") || null
}

// Rows are the mockup's `.act`: 50px tall (a 44px target with air), an 18px inset, a 19px muted icon in
// a fixed column so every label starts on one line, the label at 15.5px, the value muted at the far end.
const ROW_CLASS = "flex min-h-[50px] w-full items-center gap-[14px] px-[18px] text-left text-[15.5px] leading-[21px] text-fg outline-none transition-colors active:bg-hover focus-visible:bg-hover disabled:opacity-45"

export function ActionRow({ icon, label, mark, value, chevron, trailing, onClick, disabled, data }: {
  icon: ReactNode
  label: string
  /** Drawn before the value, centered on the row: the Labels row's dots. */
  mark?: ReactNode
  value?: string
  chevron?: boolean
  trailing?: ReactNode
  onClick: () => void
  disabled?: boolean
  data: string
}) {
  return (
    <button type="button" data-thread-action={data} disabled={disabled} onClick={onClick} className={ROW_CLASS}>
      <span aria-hidden className="flex w-[19px] shrink-0 items-center justify-center text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {/* A value and its chevron sit on the value's cap band by the browser's arithmetic, as the phone board's
          Done row does (MobileBoard): `self-baseline` puts the 15px glyph's box bottom on the baseline and
          `7.5px − 0.5cap` centres it on the band, so it stays level wherever the row lands as the text snaps
          to whole pixels. Box-centred, it read ±0.5px as the row moved (2026-11-30). A trailing mark beside a
          value sits on the same band (the snooze presets' check is `CheckMark beside`). A chevron alone has no
          text to sit on and stays centred. */}
      {(value || chevron || trailing || mark) && (
        <span className={`ml-auto flex shrink-0 text-[14px] text-muted ${value ? "items-baseline gap-1" : "items-center gap-1.5"}`}>
          {mark}
          {value}
          {chevron && <ChevronRight size={15} className={value ? "shrink-0 self-baseline translate-y-[calc(7.5px_-_0.5cap)] text-muted-70" : "shrink-0 translate-y-[0.5px] text-muted-70"} />}
          {trailing}
        </span>
      )}
    </button>
  )
}

function SheetTitle({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <div className="flex items-baseline gap-2 px-[18px] pb-2.5 pt-1">
      <span data-thread-actions-title className="min-w-0 flex-1 truncate text-[16px] font-semibold leading-[22px]">{children}</span>
      {count !== undefined && <span className="shrink-0 text-[12.5px] text-muted">{count}</span>}
    </div>
  )
}

