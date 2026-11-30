import { useState, type ReactNode } from "react"
import { ImagePlus, Loader2, Pencil, RotateCcw, Trash2 } from "lucide-react"
import type { ProjectCard } from "@frizz/shared"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { MobileBottomSheet } from "./MobileBottomSheet.tsx"
import { shortPath } from "./MobileProjectRows.tsx"
import { useProjectActions, type ProjectActions } from "./ProjectActions.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"

// THE PHONE'S PROJECT SHEET — a project's icon, its name, and deleting it (ProjectActions.tsx), the items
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

/**
 * The thread sheet's row (MobileThreadActionsSheet ROW_CLASS), so the phone's two action sheets read alike —
 * less its color, which each row names: `text-fg` and an appended `text-danger` are one property, and the
 * stylesheet's order, not the class list's, decides which wins. It was `text-fg`, and Delete drew white.
 */
const ROW_BASE = "flex min-h-[50px] w-full items-center gap-[14px] px-[18px] text-left text-[15.5px] leading-[21px] outline-none transition-colors active:bg-hover focus-visible:bg-hover disabled:opacity-45"
const ROW_CLASS = `${ROW_BASE} text-fg`

/**
 * The sheet's opener and the element to render for it. Read-and-answer sessions get no sheet at all: the
 * server refuses every one of these calls to them (remote-gate.ts).
 */
export function useProjectSheet(home: string | undefined): { open: ((project: ProjectCard) => void) | null; element: ReactNode } {
  const readAndAnswerHost = useReadAndAnswerHost()
  const [target, setTarget] = useState<{ project: ProjectCard; key: number; shown: boolean } | null>(null)
  if (readAndAnswerHost) return { open: null, element: null }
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
  return (
    <>
      {shown ? <ProjectSheet project={project} home={home} actions={actions} onClose={onClose} /> : null}
      {actions.host}
    </>
  )
}

function ProjectSheet({ project, home, actions, onClose }: { project: ProjectCard; home: string | undefined; actions: ProjectActions; onClose: () => void }) {
  // Its own history entry, so a phone's Back closes the sheet before it leaves the page (lib/backDismiss).
  const dismiss = useBackDismiss(onClose)
  return (
    <MobileBottomSheet title={`${project.name} actions`} onRequestClose={() => dismiss()} dataAttr="data-mobile-project-sheet">
      <div className="flex items-center gap-3 px-[18px] pb-2.5 pt-1">
        <ProjectSquare project={project} size={34} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15.5px] font-semibold leading-[20px] text-fg">{project.name}</span>
          <span className="truncate font-mono-keep text-[12.5px] leading-[17px] text-muted">{shortPath(project.path, home)}</span>
        </div>
      </div>
      <div className="border-t border-border/70 pt-1">
        {/* The file picker opens INSIDE the tap: Safari refuses one opened later. */}
        <button
          type="button"
          data-mobile-project-icon
          className={ROW_CLASS}
          // Busy, not disabled: a disabled row is drawn at 45%, and "Uploading…" is what the row has to say.
          aria-disabled={actions.uploading || undefined}
          onClick={() => { if (!actions.uploading) actions.chooseIconFile(() => dismiss()) }}
        >
          {actions.uploading
            ? <Loader2 size={19} className="shrink-0 animate-spin text-muted" aria-hidden />
            : <ImagePlus size={19} className="shrink-0 text-muted" aria-hidden />}
          {actions.uploading ? "Uploading…" : "Choose an icon"}
        </button>
        {actions.canResetIcon ? (
          <button type="button" data-mobile-project-reset-icon className={ROW_CLASS} onClick={() => dismiss(actions.resetIcon)}>
            <RotateCcw size={19} className="shrink-0 text-muted" aria-hidden />
            {actions.resetIconLabel}
          </button>
        ) : null}
        <button type="button" data-mobile-project-rename className={ROW_CLASS} onClick={() => dismiss(actions.rename)}>
          <Pencil size={19} className="shrink-0 text-muted" aria-hidden />
          Rename
        </button>
        {actions.remove ? (
          <button type="button" data-mobile-project-delete className={`${ROW_BASE} text-danger`} onClick={() => dismiss(actions.remove!)}>
            <Trash2 size={19} className="shrink-0" aria-hidden />
            Delete project
          </button>
        ) : null}
      </div>
    </MobileBottomSheet>
  )
}
