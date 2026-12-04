import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { ExternalLink, Loader2 } from "lucide-react"
import type { ProjectCard } from "@frizz/shared"
import { useBoard } from "../hooks.ts"
import { useBackDismiss } from "../lib/backDismiss.ts"
import { focusInTap } from "../lib/focusInTap.ts"
import { MobileBottomSheet, SHEET_BUTTON, SHEET_BUTTON_SOLID, SheetKeyboardFooter, SheetPageTitle } from "./MobileBottomSheet.tsx"
import { shortPath } from "./MobileProjectRows.tsx"
import {
  DELETE_THREADS_LABEL,
  NAME_FIELD_PROPS,
  REMOVE_SUMMARY,
  RENAME_FOLDER_LABEL,
  RenameAddress,
  RenameFolderHint,
  deleteThreadsHint,
  removeLabel,
  renameLabel,
  useMayChangeProjects,
  useProjectActions,
  useRemoveProject,
  useRenameProject,
  type ProjectActions,
  type RemoveProject,
  type RenameProject,
} from "./ProjectActions.tsx"
import { Switch } from "./ui/Switch.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"
import { IconChoiceList, NameChoiceList, useIconChoices } from "./ProjectChoices.tsx"
import { useProjectsList } from "../lib/projectsQueries.ts"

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
// EXCEPT THE ICON, THE NAME AND REMOVING, WHICH HAPPEN IN THE SHEET, each on a page of its own rather than in the
// desktop's dialog: that hung from the top of the screen, out of the thumb's reach, over a sheet that had
// just gone. An action sheet that asks before its act is the platform's own shape for this (iOS's
// confirmation dialogs rise from the bottom). The pages are headed as the thread sheet's are
// (MobileBottomSheet SheetPageTitle): ‹ goes back to the actions, and Escape, the scrim and a phone's own
// Back close the sheet. The act sits under the page (SheetKeyboardFooter).
//
// THE ICON PAGE IS THE SCAN'S LIST (ProjectChoices.tsx), worn on a tap, with the header's square showing
// it at once, so the page stays up until ‹ or a close. Its "Choose a file…" row opens the file picker
// INSIDE the tap, as Safari requires, and the page stays through the pick and the upload: iOS draws its
// picker as a menu over the tapped row, and a sheet that closed under it left that menu floating over the
// board with nothing to say what it was for.
//
// THE RENAME FIELD IS FOCUSED INSIDE THE TAP. iOS raises the keyboard only for a focus made inside the
// tap, and the desktop's dialog mounted after the sheet had closed, a history pop later: its field took the
// focus with no keyboard, and the operator had to tap it again. So "Rename" commits its page synchronously
// (lib/focusInTap.ts) and focuses the field before the tap's handler returns; the act rides the keyboard up.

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
export function useProjectSheet(home: string | undefined): {
  open: ((project: ProjectCard) => void) | null
  /** Close the sheet if it is up, as its scrim would: the Projects list's drag, which the sheet gives way to. */
  close: () => void
  element: ReactNode
} {
  const mayChange = useMayChangeProjects()
  const [target, setTarget] = useState<{ project: ProjectCard; key: number; shown: boolean } | null>(null)
  const closeSheet = useRef<((then: () => void) => void) | null>(null)
  const close = useCallback(() => closeSheet.current?.(() => {}), [])
  if (!mayChange) return { open: null, close, element: null }
  return {
    open: (project) => setTarget({ project, key: Date.now(), shown: true }),
    close,
    element: target ? (
      <ProjectSheetHost
        key={target.key}
        project={target.project}
        home={home}
        shown={target.shown}
        closeRef={closeSheet}
        onClose={() => setTarget((t) => (t ? { ...t, shown: false } : t))}
      />
    ) : null,
  }
}

function ProjectSheetHost({ project, home, shown, closeRef, onClose }: {
  project: ProjectCard
  home: string | undefined
  shown: boolean
  /** Where the sheet's close is published while it is up, for `useProjectSheet`'s `close`. */
  closeRef: RefObject<((then: () => void) => void) | null>
  onClose: () => void
}) {
  // THE CARD AS THE LIST HAS IT NOW, not as the row was pressed: the icon page wears a choice in place,
  // and its square and its ticks must follow. A removed project drops out of the list, and keeps its card.
  const live = useProjectsList().data?.find((p) => p.id === project.id) ?? project
  project = live
  const actions = useProjectActions(project, home)
  // THE REMOVAL AND THE RENAME LIVE HERE, NOT IN THE SHEET, because either can outlast the sheet: a phone's
  // Back closes the sheet through its own history entry (lib/backDismiss), whatever the sheet would rather,
  // so an act still in flight can land after it has gone. The host is still mounted then, and the page
  // still has to leave the project just removed, or follow the one just renamed to its new address. With
  // the sheet up, it closes first and the page moves after the pop.
  const closeSheet = useRef<((then: () => void) => void) | null>(null)
  const registerClose = useCallback((close: ((then: () => void) => void) | null) => {
    closeSheet.current = close
    closeRef.current = close
  }, [closeRef])
  const afterSheet = (then: () => void) => {
    if (shown && closeSheet.current) closeSheet.current(then)
    else then()
  }
  const removal = useRemoveProject(project, () => afterSheet(() => actions?.afterRemove()))
  const rename = useRenameProject(project, (updated) => afterSheet(() => actions?.afterRename(updated)))
  if (!actions) return null
  return (
    <>
      <SheetPresence>{shown ? <ProjectSheet project={project} home={home} actions={actions} removal={removal} rename={rename} registerClose={registerClose} onClose={onClose} /> : null}</SheetPresence>
      {actions.host}
    </>
  )
}

/** The sheet's pages: its actions, then each act that asks something first. */
type ProjectSheetPage = "actions" | "icon" | "rename" | "remove"

function ProjectSheet({ project, home, actions, removal, rename, registerClose, onClose }: {
  project: ProjectCard
  home: string | undefined
  actions: ProjectActions
  removal: RemoveProject
  rename: RenameProject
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
  const [page, setPage] = useState<ProjectSheetPage>("actions")
  const nameField = useRef<HTMLInputElement>(null)
  // Not mid-act: coming back in resets the page (startRename, startRemove), and a reset would drop the call
  // in flight, freeing its button for a second one.
  const back = () => { if (!removal.pending && !rename.pending) setPage("actions") }
  // INSIDE THE TAP (lib/focusInTap.ts), the focus iOS raises the keyboard for. Each visit starts from the
  // project's name, selected, so typing replaces it, as on the desktop.
  const startRename = () =>
    focusInTap(() => nameField.current, {
      commit: () => {
        rename.reset()
        setPage("rename")
      },
      select: true,
    })
  const startRemove = () => {
    // Every confirmation starts where the first did: the threads kept, and no earlier error.
    removal.reset()
    setPage("remove")
  }
  return (
    <MobileBottomSheet
      title={page === "icon" ? `Icon for ${project.name}` : page === "rename" ? `Rename ${project.name}` : page === "remove" ? `Remove ${project.name}?` : `${project.name} actions`}
      // An act in flight finishes with the sheet up, so its error has somewhere to show.
      onRequestClose={() => {
        if (removal.pending || rename.pending) return false
        dismiss()
      }}
      dataAttr="data-mobile-project-sheet"
      scrollKey={page}
      // The act sits under the page, on the keyboard when the page has a field (SheetKeyboardFooter).
      footer={page === "rename" ? <RenameAct rename={rename} /> : page === "remove" ? <RemoveAct removal={removal} /> : undefined}
    >
      {page === "icon" ? (
        <IconPage project={project} home={home} actions={actions} back={back} />
      ) : page === "rename" ? (
        <RenamePage project={project} home={home} rename={rename} fieldRef={nameField} back={back} />
      ) : page === "remove" ? (
        <RemovePage project={project} home={home} removal={removal} back={back} />
      ) : (
        <>
          <div className="px-[18px] pb-2.5 pt-1">
            <ProjectHeader project={project} home={home} />
          </div>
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
                // A page, like the name's: the scan's images, and a file of your own (ProjectChoices.tsx).
                <button key={item.key} type="button" data-mobile-project-icon className={ROW_CLASS} onClick={() => setPage("icon")}>
                  {/* ImagePlus paints high in its box: beside the 15.5px label it read 0.5px above the cap band,
                      where the sheet's other glyphs read 0 (dark and light, 2026-11-30), so it alone comes down. */}
                  <item.icon size={19} className="shrink-0 translate-y-[0.5px] text-muted" aria-hidden />
                  {sheetLabel(item.label)}
                </button>
              ) : (
                <button
                  key={item.key}
                  type="button"
                  {...{ [`data-mobile-project-${item.key}`]: "" }}
                  className={item.danger ? `${ROW_BASE} text-danger` : ROW_CLASS}
                  onClick={item.key === "rename" ? startRename : item.key === "remove" ? startRemove : () => dismiss(item.run)}
                >
                  <item.icon size={19} className={item.danger ? "shrink-0" : "shrink-0 text-muted"} aria-hidden />
                  {item.status === undefined ? sheetLabel(item.label) : (
                    // What it stands at, at the row's end as a phone's own settings rows carry a value.
                    <>
                      <span className="min-w-0 flex-1 text-left">{sheetLabel(item.label)}</span>
                      <span data-mobile-project-status={item.key} className="shrink-0 tabular-nums text-muted">{item.status}</span>
                    </>
                  )}
                </button>
              ),
            )}
          </div>
        </>
      )}
    </MobileBottomSheet>
  )
}

/**
 * The project the sheet acts on: its square, its name, and its folder. Above the actions, and beside the
 * ‹ of each later page, so the folder the page acts on stays in view.
 */
function ProjectHeader({ project, home }: { project: ProjectCard; home: string | undefined }) {
  return (
    <div className="flex items-center gap-3">
      <ProjectSquare project={project} size={34} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[15.5px] font-semibold leading-[20px] text-fg">{project.name}</span>
        {/* The path keeps its END, the folder, as the Projects rows do (MobileProjectRows). */}
        <span className="truncate text-left font-mono-keep text-[12.5px] font-normal leading-[17px] text-muted [direction:rtl]" title={project.path}>
          <bdi>{shortPath(project.path, home)}</bdi>
        </span>
      </div>
    </div>
  )
}

/** The rename page: the field, the address it will get, and the folder option where the desktop offers it. */
function RenamePage({ project, home, rename, fieldRef, back }: {
  project: ProjectCard
  home: string | undefined
  rename: RenameProject
  fieldRef: RefObject<HTMLInputElement | null>
  back: () => void
}) {
  return (
    <form
      id="mobile-project-rename"
      data-mobile-project-rename-page=""
      onSubmit={(event) => {
        event.preventDefault()
        rename.submit()
      }}
    >
      <SheetPageTitle back={back}><ProjectHeader project={project} home={home} /></SheetPageTitle>
      <div className="flex flex-col gap-2.5 border-t border-border/70 px-[18px] pt-3">
        <input
          ref={fieldRef}
          value={rename.name}
          onChange={(event) => rename.setName(event.target.value)}
          // Read-only while saving, never disabled: a disabled field loses the focus, and the keyboard with it,
          // so an error would come back with nothing to type into.
          readOnly={rename.pending}
          {...NAME_FIELD_PROPS}
          // The sheet, not the page under it, owns this Escape (see ThreadSheet's data-claims-escape).
          data-claims-escape
          // 16px, or iOS zooms the page into the field and leaves it zoomed after the sheet closes.
          className={`h-11 w-full rounded-lg border bg-bg px-3 text-[16px] text-fg outline-none focus:border-border-strong ${
            rename.error ? "border-danger-fill/60" : "border-border"
          }`}
        />
        <p className="m-0 text-[13px] leading-[18px] text-muted">
          <RenameAddress project={project} slug={rename.slug} />
        </p>
        <div className="-mx-[18px]">
          <NameChoiceList project={project} name={rename.name} onPick={(value) => { rename.setName(value); fieldRef.current?.focus() }} />
        </div>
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
        {rename.error ? <p className="m-0 text-[13.5px] leading-[19px] text-danger">{rename.error}</p> : null}
      </div>
    </form>
  )
}

/** The icon page: the scan's images and a file of your own, each worn on a tap (ProjectChoices.tsx). */
function IconPage({ project, home, actions, back }: { project: ProjectCard; home: string | undefined; actions: ProjectActions; back: () => void }) {
  const icon = useIconChoices(project)
  return (
    <div data-mobile-project-icon-page="">
      <SheetPageTitle back={back}><ProjectHeader project={project} home={home} /></SheetPageTitle>
      <div className="border-t border-border/70 pt-1">
        <IconChoiceList project={project} icon={icon} chooseFile={() => { if (!actions.uploading) actions.chooseIconFile(() => {}) }} uploading={actions.uploading} />
      </div>
    </div>
  )
}

/** The rename page's act, riding the keyboard the field raised. A submit of the page's form, from outside it. */
function RenameAct({ rename }: { rename: RenameProject }) {
  return (
    <SheetKeyboardFooter dataAttr="data-mobile-project-rename-act">
      <button
        type="submit"
        form="mobile-project-rename"
        data-mobile-project-rename-go=""
        // A press keeps the field's focus, so the keyboard stays up while the rename is in flight.
        onPointerDown={(event) => event.preventDefault()}
        disabled={rename.pending || rename.trimmed.length === 0}
        className={`${SHEET_BUTTON} ${SHEET_BUTTON_SOLID} flex-1 gap-2 disabled:opacity-35`}
      >
        {rename.pending ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
        {renameLabel(rename)}
      </button>
    </SheetKeyboardFooter>
  )
}

/** The remove page: what removing does, and the option to delete the threads with it. */
function RemovePage({ project, home, removal, back }: { project: ProjectCard; home: string | undefined; removal: RemoveProject; back: () => void }) {
  return (
    <div data-mobile-project-remove-confirm="">
      <SheetPageTitle back={back}><ProjectHeader project={project} home={home} /></SheetPageTitle>
      <div className="border-t border-border/70 px-[18px] pt-3">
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
      </div>
    </div>
  )
}

function RemoveAct({ removal }: { removal: RemoveProject }) {
  return (
    <SheetKeyboardFooter dataAttr="data-mobile-project-remove-act">
      <button
        type="button"
        data-mobile-project-remove-go=""
        onClick={removal.remove}
        disabled={removal.pending}
        className={`${SHEET_BUTTON} flex-1 gap-2 bg-danger-button/90 text-white transition-opacity active:opacity-85 disabled:opacity-60`}
      >
        {removal.pending ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
        {removeLabel(removal.deleteThreads)}
      </button>
    </SheetKeyboardFooter>
  )
}
