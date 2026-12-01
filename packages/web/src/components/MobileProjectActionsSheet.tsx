import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { ExternalLink, Loader2 } from "lucide-react"
import type { ProjectCard } from "@frizz/shared"
import { useBoard } from "../hooks.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"
import { shortPath } from "./MobileProjectRows.tsx"
import { DELETE_THREADS_LABEL, REMOVE_SUMMARY, deleteThreadsHint, removeLabel, useMayChangeProjects, useProjectActions, useRemoveProject, type ProjectActions } from "./ProjectActions.tsx"
import { Switch } from "./ui/Switch.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"

type RemoveProject = ReturnType<typeof useRemoveProject>

// THE PHONE'S PROJECT SHEET — a project's icon, its name, and removing it (ProjectActions.tsx), the items
// the desktop keeps in the project's dropdown and the rail's right-click menu. A phone had none of them
// until 2026-11-30: they were the desktop grid's tile menu, and the phone's Projects list has no menus, so
// a project added from a phone could not be renamed or removed from one.
//
// Two doors, so no gesture is the only way in (the phone design's rule, lib/longPress.ts): a long-press on
// a row of the Projects list (MobileProjectRows), and a tap on a project board's title (MobileBoard), the
// phone's counterpart of clicking the desktop crumb.
//
// THE SHEET CLOSES, THE HOST STAYS. A picked row closes the sheet and opens a dialog, which must outlive
// it, so `useProjectSheet` keeps the project's actions mounted until the next project replaces them, and the
// sheet is only their list.
//
// EXCEPT THE ICON, WHICH KEEPS THE SHEET UP. iOS opens its file picker as a menu over the row that was
// tapped (Photo Library, Take Photo, Choose File), and a sheet that closed under it left that menu
// floating over the board, with nothing to say what it was for. So the sheet stays through the pick and
// the upload, the row saying "Uploading…" once a file is chosen, and closes when the icon is saved. A
// cancelled pick changes nothing: the sheet is where it was, as a cancelled iOS menu leaves its sheet.
//
// AND REMOVING, WHICH IS CONFIRMED IN THE SHEET. "Remove project" turns the sheet into its confirmation —
// what removing does, the option to delete the threads too, and the two buttons at the bottom — rather than
// closing it for the desktop's dialog, which hung from the top of the screen, out of the thumb's reach, over
// a sheet that had just gone. An action sheet that asks before its destructive act is the platform's own
// shape for this (iOS's confirmation dialogs rise from the bottom). Its Back button returns to the
// actions; a phone's own Back closes the sheet.

/**
 * The thread sheet's row (MobileThreadActionsSheet ROW_CLASS), so the phone's two action sheets read alike —
 * less its color, which each row names: `text-fg` and an appended `text-danger` are one property, and the
 * stylesheet's order, not the class list's, decides which wins. It was `text-fg`, and Delete drew white.
 */
const ROW_BASE = "flex min-h-[50px] w-full items-center gap-[14px] px-[18px] text-left text-[15.5px] leading-[21px] outline-none transition-colors active:bg-hover focus-visible:bg-hover disabled:opacity-45"
const ROW_CLASS = `${ROW_BASE} text-fg`

/** A sheet row is the act itself, so it drops a desktop menu item's "…" (the thread sheet's rows read the same). */
const sheetLabel = (label: string) => label.replace(/…$/u, "")

/**
 * The sheet's opener and the element to render for it. A session that may not change projects
 * (useMayChangeProjects) gets no sheet at all, so neither door opens one.
 */
export function useProjectSheet(home: string | undefined): { open: ((project: ProjectCard) => void) | null; element: ReactNode } {
  const mayChange = useMayChangeProjects()
  const [target, setTarget] = useState<{ project: ProjectCard; key: number; shown: boolean } | null>(null)
  if (!mayChange) return { open: null, element: null }
  return {
    open: (project) => setTarget({ project, key: Date.now(), shown: true }),
    element: target ? (
      <ProjectSheetHost
        key={target.key}
        project={target.project}
        home={home}
        shown={target.shown}
        onClose={() => setTarget((t) => (t ? { ...t, shown: false } : t))}
      />
    ) : null,
  }
}

function ProjectSheetHost({ project, home, shown, onClose }: { project: ProjectCard; home: string | undefined; shown: boolean; onClose: () => void }) {
  const actions = useProjectActions(project, home)
  // THE REMOVAL LIVES HERE, NOT IN THE SHEET, because it can outlast the sheet: a phone's Back closes the
  // sheet through its own history entry (lib/backDismiss), whatever the sheet would rather, so a removal
  // still in flight can land after it has gone. The host is still mounted then, and the page still has to
  // leave the project just removed. With the sheet up, it closes first and the page leaves after the pop.
  const closeSheet = useRef<((then: () => void) => void) | null>(null)
  const registerClose = useCallback((close: ((then: () => void) => void) | null) => {
    closeSheet.current = close
  }, [])
  const removal = useRemoveProject(project, () => {
    const leave = () => actions?.afterRemove()
    if (shown && closeSheet.current) closeSheet.current(leave)
    else leave()
  })
  if (!actions) return null
  return (
    <>
      <SheetPresence>{shown ? <ProjectSheet project={project} home={home} actions={actions} removal={removal} registerClose={registerClose} onClose={onClose} /> : null}</SheetPresence>
      {actions.host}
    </>
  )
}

function ProjectSheet({ project, home, actions, removal, registerClose, onClose }: {
  project: ProjectCard
  home: string | undefined
  actions: ProjectActions
  removal: RemoveProject
  registerClose: (close: ((then: () => void) => void) | null) => void
  onClose: () => void
}) {
  // Its own history entry, so a phone's Back closes the sheet before it leaves the page (lib/backDismiss).
  const dismiss = useBackDismiss(onClose)
  useEffect(() => {
    registerClose(dismiss)
    return () => registerClose(null)
  }, [dismiss, registerClose])
  // The way out to the repository, the desktop dropdown's other row (ProjectCrumb), on every project's
  // sheet: the card names its github.com repo (ProjectCard.githubRepo), host-strict as the desktop's.
  // A card names it only once the server has opened the project, and the list this card came from may be
  // older than that: the server announces the opening (projects-changed.ts), but only to the streams open
  // when it goes out, and a tab switching to that project can attach after it. The board in view carries
  // the same repo from the same project, so its sheet reads it there when the card has none.
  const board = useBoard()
  const githubRepo = project.githubRepo ?? (board?.projectSlug === project.slug ? board.githubRepo : undefined) ?? null
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  return (
    <MobileBottomSheet
      title={confirmingRemove ? `Remove ${project.name}?` : `${project.name} actions`}
      // A removal in flight finishes with the sheet up, so its error has somewhere to show.
      onRequestClose={() => {
        if (removal.pending) return false
        dismiss()
      }}
      dataAttr="data-mobile-project-sheet"
      scrollKey={confirmingRemove ? "remove" : "actions"}
    >
      <div className="flex items-center gap-3 px-[18px] pb-2.5 pt-1">
        <ProjectSquare project={project} size={34} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15.5px] font-semibold leading-[20px] text-fg">{project.name}</span>
          {/* The path keeps its END, the folder, as the Projects rows do (MobileProjectRows). */}
          <span className="truncate text-left font-mono-keep text-[12.5px] leading-[17px] text-muted [direction:rtl]" title={project.path}>
            <bdi>{shortPath(project.path, home)}</bdi>
          </span>
        </div>
      </div>
      {confirmingRemove ? <RemoveConfirmation
          removal={removal}
          // The next confirmation starts where every one does: the threads kept, and no earlier error.
          onBack={() => {
            removal.reset()
            setConfirmingRemove(false)
          }}
        /> : (
      <div className="border-t border-border/70 pt-1">
        {githubRepo ? (
          // A link, so the browser opens the repository in a tab of its own. The sheet closes behind it,
          // so coming back to Frizz finds the board rather than the sheet.
          //
          // TWO LINES, so the act is never what gets cut off: "Open on GitHub", and the repo under it as the
          // header names the path, keeping its END, the repo's own name, when it does not fit.
          <a
            href={`https://github.com/${githubRepo}`}
            target="_blank"
            rel="noopener noreferrer"
            data-mobile-project-github=""
            className={`${ROW_CLASS} py-1.5 no-underline`}
            onClick={() => dismiss()}
          >
            <ExternalLink size={19} className="shrink-0 text-muted" aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col">
              <span>Open on GitHub</span>
              <span data-mobile-project-github-repo="" className="truncate text-left font-mono-keep text-[12.5px] leading-[17px] text-muted [direction:rtl]">
                <bdi>{githubRepo}</bdi>
              </span>
            </span>
          </a>
        ) : null}
        {actions.items.map((item) =>
          item.key === "icon" ? (
            // The file picker opens INSIDE the tap: Safari refuses one opened later.
            <button
              key={item.key}
              type="button"
              data-mobile-project-icon
              className={ROW_CLASS}
              // Busy, not disabled: a disabled row is drawn at 45%, and "Uploading…" is what the row has to say.
              aria-disabled={actions.uploading || undefined}
              onClick={() => { if (!actions.uploading) actions.chooseIconFile(() => dismiss()) }}
            >
              {/* ImagePlus paints high in its box: beside the 15.5px label it read 0.5px above the cap band,
                  where the sheet's other glyphs read 0 (dark and light, 2026-11-30), so it alone comes down. */}
              {actions.uploading
                ? <Loader2 size={19} className="shrink-0 animate-spin text-muted" aria-hidden />
                : <item.icon size={19} className="shrink-0 translate-y-[0.5px] text-muted" aria-hidden />}
              {sheetLabel(item.label)}
            </button>
          ) : (
            <button
              key={item.key}
              type="button"
              {...{ [`data-mobile-project-${item.key}`]: "" }}
              className={item.danger ? `${ROW_BASE} text-danger` : ROW_CLASS}
              onClick={item.key === "remove" ? () => setConfirmingRemove(true) : () => dismiss(item.run)}
            >
              <item.icon size={19} className={item.danger ? "shrink-0" : "shrink-0 text-muted"} aria-hidden />
              {sheetLabel(item.label)}
            </button>
          ),
        )}
      </div>
      )}
    </MobileBottomSheet>
  )
}

/**
 * The sheet's second page: what removing does, the option to delete the threads with it, and the act. The
 * project's own header stays above it, so the path the summary refers to is on screen without repeating it.
 */
function RemoveConfirmation({ removal, onBack }: { removal: RemoveProject; onBack: () => void }) {
  return (
    <div data-mobile-project-remove-confirm="" className="border-t border-border/70 px-[18px] pt-3">
      <p className="m-0 text-[14px] leading-[20px] text-muted">{REMOVE_SUMMARY}</p>
      {/* The whole row flips the switch: the label is the switch's, so a tap on its words is a tap on it. */}
      <label className="mt-3 flex cursor-pointer items-baseline gap-3 rounded-[10px] border border-border/70 px-3.5 py-2.5">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[15.5px] leading-[21px] text-fg">{DELETE_THREADS_LABEL}</span>
          <span data-mobile-project-remove-hint="" className="text-[13px] leading-[18px] text-muted">{deleteThreadsHint(removal.deleteThreads)}</span>
        </span>
        <Switch size="md" checked={removal.deleteThreads} onChange={removal.setDeleteThreads} label={DELETE_THREADS_LABEL} testId="delete-threads" />
      </label>
      {removal.error ? <p data-mobile-project-remove-error="" className="m-0 mt-3 text-[13.5px] leading-[19px] text-danger">{removal.error}</p> : null}
      <div className="mt-4 flex flex-col gap-2">
        <button
          type="button"
          data-mobile-project-remove-go=""
          onClick={removal.remove}
          disabled={removal.pending}
          className="flex min-h-[46px] items-center justify-center gap-2 rounded-[10px] bg-danger-button/90 px-4 text-[15.5px] font-medium leading-[21px] text-white outline-none transition-opacity active:opacity-85 focus-visible:ring-2 focus-visible:ring-focus-accent-60 disabled:opacity-60"
        >
          {removal.pending ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
          {removeLabel(removal.deleteThreads)}
        </button>
        <button
          type="button"
          data-mobile-project-remove-back=""
          onClick={onBack}
          disabled={removal.pending}
          className="flex min-h-[46px] items-center justify-center rounded-[10px] bg-elevated px-4 text-[15.5px] font-medium leading-[21px] text-fg outline-none active:bg-hover focus-visible:ring-2 focus-visible:ring-focus-accent-60 disabled:opacity-45"
        >
          Back
        </button>
      </div>
    </div>
  )
}
