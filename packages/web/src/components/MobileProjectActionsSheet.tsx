import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { flushSync } from "react-dom"
import { ExternalLink, Loader2 } from "lucide-react"
import type { ProjectCard } from "@frizz/shared"
import { useBoard } from "../hooks.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { MobileBottomSheet, SheetKeyboardFooter } from "./MobileBottomSheet.tsx"
import { shortPath } from "./MobileProjectRows.tsx"
import { DELETE_THREADS_LABEL, NAME_FIELD_PROPS, REMOVE_SUMMARY, RENAME_FOLDER_LABEL, RenameAddress, RenameFolderHint, deleteThreadsHint, removeLabel, useMayChangeProjects, useProjectActions, useRemoveProject, useRenameProject, type ProjectActions } from "./ProjectActions.tsx"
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
//
// AND RENAMING, WHICH HAPPENS IN THE SHEET. iOS raises the keyboard only for a focus made inside the tap,
// and the desktop's dialog mounted after the sheet had closed, a history pop later: its field took the
// focus with no keyboard, and the operator had to tap the field again (2026-12-02, on a real iPhone).
// So "Rename" turns the sheet into its rename page, mounted synchronously (flushSync) and focused before
// the tap's handler returns. The sheet then rises onto the keyboard (SheetKeyboardFooter), its
// field and buttons in the thumb's reach, where the dialog hung from the top of the screen.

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
      {shown ? <ProjectSheet project={project} home={home} actions={actions} removal={removal} registerClose={registerClose} onClose={onClose} /> : null}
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
  // The sheet's pages: its actions, the rename, and the removal's confirmation.
  const [page, setPage] = useState<"actions" | "rename" | "remove">("actions")
  const renamePending = useRef(false)
  const nameField = useRef<HTMLInputElement>(null)
  // INSIDE THE TAP: the page is committed by the time flushSync returns, so the focus below is the tap's
  // own, the one iOS raises the keyboard for. Selected, so typing replaces the name, as on the desktop.
  const startRename = () => {
    flushSync(() => setPage("rename"))
    const field = nameField.current
    field?.focus()
    field?.setSelectionRange(0, field.value.length)
  }
  return (
    <MobileBottomSheet
      title={page === "remove" ? `Remove ${project.name}?` : page === "rename" ? `Rename ${project.name}` : `${project.name} actions`}
      // A removal or a rename in flight finishes with the sheet up, so its error has somewhere to show.
      onRequestClose={() => { if (!removal.pending && !renamePending.current) dismiss() }}
      dataAttr="data-mobile-project-sheet"
      scrollKey={page}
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
      {page === "remove" ? <RemoveConfirmation
          removal={removal}
          // The next confirmation starts where every one does: the threads kept, and no earlier error.
          onBack={() => {
            removal.reset()
            setPage("actions")
          }}
        /> : page === "rename" ? (
        <RenamePage
          project={project}
          fieldRef={nameField}
          pendingRef={renamePending}
          // The sheet closes first, and the page follows the new slug after its history pop.
          onRenamed={(updated) => dismiss(() => actions.afterRename(updated))}
          onBack={() => setPage("actions")}
          home={home}
        />
      ) : (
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
              onClick={item.key === "remove" ? () => setPage("remove") : item.key === "rename" ? startRename : () => dismiss(item.run)}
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

/**
 * The sheet's rename page: the field, the address it will get, the way back to the project's own name,
 * the folder option where the desktop offers it, and the act. The project's header stays above it.
 *
 * ITS BUTTONS RIDE THE KEYBOARD (SheetKeyboardFooter, the comment and answer sheets' footer): the field has
 * the focus from the tap on, so the keyboard is up for as long as the page is. Back and Rename share a row,
 * where the remove page stacks them: with the keyboard up, a 375x667 phone has about 400px above it, and
 * the page has to fit there with the header.
 */
function RenamePage({ project, home, fieldRef, pendingRef, onRenamed, onBack }: {
  project: ProjectCard
  home: string | undefined
  fieldRef: RefObject<HTMLInputElement | null>
  /** Read by the sheet: a rename in flight finishes with the sheet up, so its error has somewhere to show. */
  pendingRef: RefObject<boolean>
  onRenamed: (updated: ProjectCard) => void
  onBack: () => void
}) {
  const rename = useRenameProject(project, onRenamed)
  pendingRef.current = rename.pending
  return (
    <form
      data-mobile-project-rename=""
      onSubmit={(event) => {
        event.preventDefault()
        rename.submit()
      }}
      className="border-t border-border/70"
    >
      <div className="flex flex-col gap-2.5 px-[18px] pt-3">
        <input
          ref={fieldRef}
          value={rename.name}
          onChange={(event) => rename.setName(event.target.value)}
          // Read-only while saving, never disabled: a disabled field loses the focus, and the keyboard with it,
          // so an error would come back with nothing to type into.
          readOnly={rename.pending}
          {...NAME_FIELD_PROPS}
          // 16px, or iOS zooms the page into the field and leaves it zoomed after the sheet closes.
          className={`min-h-[46px] w-full rounded-[10px] border bg-bg px-3 text-[16px] text-fg outline-none focus-visible:ring-1 focus-visible:ring-focus-accent-60 ${
            rename.error ? "border-danger-fill/60" : "border-border-strong"
          }`}
        />
        <p className="m-0 text-[13px] leading-[18px] text-muted">
          <RenameAddress project={project} slug={rename.slug} />
        </p>
        {rename.resetTo ? (
          // A tap on it keeps the field's focus, so the keyboard stays up: the press would otherwise take it.
          <button
            type="button"
            data-rename-reset=""
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => rename.setName(rename.resetTo ?? "")}
            className="-my-1 self-start py-1 text-left text-[14px] leading-[20px] text-accent outline-none"
          >
            Reset to {rename.resetTo}
          </button>
        ) : null}
        {rename.offerFolder ? (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-[10px] border border-border/70 px-3 py-2.5">
            <input
              type="checkbox"
              checked={rename.renameDirectory}
              onChange={(event) => rename.setRenameDirectory(event.target.checked)}
              className="mt-[4px] accent-[var(--color-accent)]"
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[14.5px] leading-[20px] text-fg">{RENAME_FOLDER_LABEL}</span>
              <span className="text-[13px] leading-[18px] text-muted"><RenameFolderHint project={project} home={home} rename={rename} /></span>
            </span>
          </label>
        ) : null}
        {rename.error ? <p data-mobile-project-rename-error="" className="m-0 text-[13.5px] leading-[19px] text-danger">{rename.error}</p> : null}
      </div>
      <SheetKeyboardFooter dataAttr="data-mobile-project-rename-footer">
        <button
          type="button"
          data-mobile-project-rename-back=""
          onClick={onBack}
          disabled={rename.pending}
          className="flex min-h-[46px] flex-1 items-center justify-center rounded-[10px] bg-elevated px-4 text-[15.5px] font-medium leading-[21px] text-fg outline-none active:bg-hover focus-visible:ring-2 focus-visible:ring-focus-accent-60 disabled:opacity-45"
        >
          Back
        </button>
        <button
          type="submit"
          data-mobile-project-rename-go=""
          disabled={rename.pending || rename.trimmed.length === 0}
          className="flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-[10px] bg-accent-fill px-4 text-[15.5px] font-medium leading-[21px] text-on-accent outline-none transition-opacity active:opacity-85 focus-visible:ring-2 focus-visible:ring-focus-accent-60 disabled:opacity-50"
        >
          {rename.pending ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
          {/* Short, to share the row with Back: the folder option above says what "both" is. */}
          {rename.renameDirectory ? "Rename both" : "Rename"}
        </button>
      </SheetKeyboardFooter>
    </form>
  )
}
