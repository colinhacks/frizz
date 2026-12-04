// WHAT CAN BE DONE TO A PROJECT — choose its icon, rename it, see its schedules, remove it — in ONE place,
// for every surface that offers it.
//
// These lived inside the home grid's tile menu (ProjectGrid.tsx) until 2026-11-30, which made the grid the
// only place on any device to rename or remove a project or change its icon: a phone, whose Projects list
// has no menus, could do none of it, and on a desktop they were a page away from every board. Every door
// to them now draws from `useProjectActions`, so none can come to offer different things or to reach the
// server differently:
//   · the project's dropdown in the status row, for the project in view (ProjectCrumb.tsx)
//   · a right-click on a rail square (ProjectRail.tsx RailProjectMenu)
//   · the grid tile's ⋯ menu (ProjectGrid.tsx)
//   · on a phone, a sheet from a long-press on a Projects row or a tap on a project board's title
//     (MobileProjectActionsSheet.tsx)
// Not Settings: the drawer holds machine and browser preferences only, and a project's things are edited
// where the project is (maintainer 2026-09-19, pinned by SettingsDrawer.test.ts).
//
// THE CURRENT PAGE FOLLOWS THE PROJECT. Renaming changes the slug in the URL, and removing takes away the
// board: done from the grid that never mattered, but from the dropdown or the rail it is usually the
// project on screen. So a rename of the project in view moves the address to the new slug, and a removal of it goes
// home (`/`), rather than leaving the page on an address that no longer answers.
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Fragment, useRef, useState, type ReactNode } from "react"
import { CircleMinus, ImagePlus, Loader2, Pencil, type LucideIcon } from "lucide-react"
import { useLocation, useNavigate } from "react-router"
import { slugify, type ProjectCard } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { PROJECT_PREFIX, projectSlug } from "../lib/base-path.ts"
import { useProjectsList } from "../lib/projectsQueries.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { IconChoiceList, NameChoiceList, folderName, useIconChoices } from "./ProjectChoices.tsx"
import { SCHEDULES_ICON, SchedulesDialog, useSchedules } from "./SchedulesDialog.tsx"
import { schedulesStatus } from "../lib/schedules.ts"
import { showToast } from "../store.ts"
import { homeDirOf, shortPath } from "./MobileProjectRows.tsx"
import { useProjectIconChange } from "./ProjectRail.tsx"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { Dialog } from "./ui/Dialog.tsx"
import { MenuItem, MenuSeparator } from "./ui/Menu.tsx"

/**
 * One thing that can be done to a project. Every door draws `ProjectActions.items` in its own shape and
 * writes no list of its own, so no door can offer an action the others do not, or skip a rule the
 * others keep: the rail's and the grid's copies did not ask whether the session may change projects,
 * where the dropdown's and the phone's did.
 */
export interface ProjectAction {
  key: "icon" | "rename" | "schedules" | "remove"
  /** As a desktop menu reads it. The phone's sheet drops the trailing "…" (MobileProjectActionsSheet). */
  label: string
  icon: LucideIcon
  danger?: true
  /**
   * What the action stands at, drawn at the row's end so it is read without opening it: `2 on`, `None`.
   * Absent for an action with nothing to report, and while it loads or cannot be read.
   */
  status?: string
  run: () => void
}

export interface ProjectActions {
  /** In menu order: the icon's, then the project's. Remove is absent for a built-in project (Home). */
  items: readonly ProjectAction[]
  /** The menu's opening: "Choose a file…" is two moves away, so the server builds its picker now. */
  warm: () => void
  /**
   * The browser's own file picker, then `onUploaded` once the icon is saved: the phone sheet stays up
   * through the pick and the upload, and closes on this (MobileProjectActionsSheet.tsx).
   */
  chooseIconFile: (onUploaded: () => void) => void
  /** An icon upload is in flight. */
  uploading: boolean
  /**
   * What follows a removal wherever it was confirmed: the page leaves a project that is no longer there.
   * The phone sheet confirms a removal itself (MobileProjectActionsSheet), and calls this once it is done.
   */
  afterRemove: () => void
  /**
   * What follows a rename wherever it was made: the page in view moves to the new slug. The phone sheet
   * renames in itself (MobileProjectActionsSheet), and calls this once it has closed.
   */
  afterRename: (updated: ProjectCard) => void
  /**
   * The hidden file input and whichever dialog is open. Render it once, OUTSIDE any menu: a menu unmounts
   * its items when it closes, and the click that opens a dialog is the one that closes the menu.
   */
  host: ReactNode
}

/**
 * Whether this session may change projects at all. A read-and-answer session may not: the server refuses
 * every one of these calls to it (remote-gate.ts), so no door offers them there.
 */
export function useMayChangeProjects(): boolean {
  return useReadAndAnswerHost() === null
}

/** The project's actions, or null where this session may not change projects (useMayChangeProjects). */
export function useProjectActions(project: ProjectCard, home: string | undefined): ProjectActions | null {
  const mayChange = useMayChangeProjects()
  const [renaming, setRenaming] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [choosingIcon, setChoosingIcon] = useState(false)
  const [scheduling, setScheduling] = useState(false)
  // How many schedules are on, read for the row (schedulesStatus). Not asked of a session that may not
  // change projects, which is offered no row.
  const schedules = useSchedules(project.slug, { enabled: mayChange })
  const icon = useProjectIconChange(project)
  const location = useLocation()
  const navigate = useNavigate()
  const inView = projectSlug(location.pathname) === project.slug

  // A TASK LATER, not in the dialog's success handler. The handler also raises a toast, which is a store
  // write, and the board under the dialog writes the address from the store (lib/router.ts startRouter) a
  // microtask after any write, for as long as it is mounted. Navigating in the same tick put that write
  // after ours: the board read its own project's address back over `/` and went straight back to the
  // project just removed. A task later, that write has found the address unchanged and done nothing.
  const leave = (to: { pathname: string; search?: string }) => setTimeout(() => navigate(to, { replace: true }), 0)
  const onRenamed = (updated: ProjectCard) => {
    if (!inView || updated.slug === project.slug) return
    const from = `${PROJECT_PREFIX}/${project.slug}`
    leave({ pathname: `${PROJECT_PREFIX}/${updated.slug}${location.pathname.slice(from.length)}`, search: location.search })
  }
  const afterRemove = () => {
    if (inView) leave({ pathname: "/" })
  }

  if (!mayChange) return null
  const items: ProjectAction[] = [
    // ONE ROW EACH for the icon and the name, opening the same kind of list (ProjectChoices.tsx): what
    // Frizz found, the Default among it, and one of your own. The icon had two rows until 2026-12-03,
    // "Choose an icon…" and "Use the detected icon", and the second never said what it had detected.
    { key: "icon", label: "Change icon…", icon: ImagePlus, run: () => setChoosingIcon(true) },
    { key: "rename", label: "Rename…", icon: Pencil, run: () => setRenaming(true) },
    // Prompts that open a new thread on a clock (SchedulesDialog.tsx). A project's, so here and not in
    // Settings. Only for a session that may change projects: the server refuses every schedule write to a
    // read-and-answer one, and a list it could not act on is not worth a row.
    { key: "schedules", label: "Schedules…", icon: SCHEDULES_ICON, status: schedulesStatus(schedules.data?.schedules), run: () => setScheduling(true) },
    // REMOVE, NOT DELETE: what it does by default is take the project off Frizz's list, and its folder and
    // its threads stay where they are, so adding the folder again brings it all back. "Delete" beside a
    // path read as "delete that directory". Deleting is the dialog's opt-in, for the threads alone. A minus,
    // not a bin, for the same reason.
    ...(project.builtin ? [] : [{ key: "remove" as const, label: "Remove project…", icon: CircleMinus, danger: true as const, run: () => setRemoving(true) }]),
  ]
  return {
    items,
    warm: icon.warm,
    chooseIconFile: icon.chooseFile,
    uploading: icon.uploading,
    afterRemove,
    afterRename: onRenamed,
    host: (
      <>
        {icon.fileInput}
        {/* Each in a <SheetPresence>, so it fades out as it faded in (ui/Dialog). */}
        <SheetPresence>{choosingIcon ? <IconDialog project={project} icon={icon} onClose={() => setChoosingIcon(false)} /> : null}</SheetPresence>
        <SheetPresence>{renaming ? <RenameProjectDialog project={project} home={home} onRenamed={onRenamed} onClose={() => setRenaming(false)} /> : null}</SheetPresence>
        <SheetPresence>{scheduling ? <SchedulesDialog project={project} onClose={() => setScheduling(false)} /> : null}</SheetPresence>
        <SheetPresence>{removing ? <RemoveProjectDialog project={project} home={home} onRemoved={afterRemove} onClose={() => setRemoving(false)} /> : null}</SheetPresence>
      </>
    ),
  }
}

/**
 * The project the page shows, for the doors that act on the project in view — or null where there is
 * none to act on: the Console, the projects page, and the launching project's unprefixed board (no slug
 * to find it by).
 */
export function useCurrentProject(): { project: ProjectCard; home: string | undefined } | null {
  const { pathname } = useLocation()
  const slug = projectSlug(pathname)
  const list = useProjectsList()
  if (!slug) return null
  const project = list.data?.find((p) => p.slug === slug)
  return project ? { project, home: homeDirOf(list.data) } : null
}

/** The actions as menu items: the grid tile's ⋯ menu and the rail square's right-click menu. */
export function ProjectMenuItems({ actions }: { actions: ProjectActions }) {
  return (
    <>
      {actions.items.map((item, index) => (
        <Fragment key={item.key}>
          {/* The project's own actions are set apart from its icon's. */}
          {item.key === "rename" && index > 0 ? <MenuSeparator /> : null}
          <MenuItem icon={<item.icon size={13} />} danger={item.danger} onSelect={item.run}>
            {item.status === undefined ? item.label : (
              <>
                <span className="min-w-0 flex-1">{item.label}</span>
                <ActionStatus item={item} />
              </>
            )}
          </MenuItem>
        </Fragment>
      ))}
    </>
  )
}

/** An action's status at its menu row's end (ProjectAction.status), on the desktop's two menus alike. */
export function ActionStatus({ item }: { item: ProjectAction }) {
  return (
    <span data-project-action-status={item.key} className="ml-4 shrink-0 tabular-nums text-muted-60">
      {item.status}
    </span>
  )
}

// ON A PHONE the two dialogs are sized for a finger. They HANG FROM THE TOP: the keyboard shrinks only
// the visual viewport (lib/keyboardInset.ts), so a dialog centered in a 390x844 layout viewport had its
// button under the keyboard the rename field summons. Their text is 14px, their one button a 44px target
// across the footer, and the rename field 16px, because iOS zooms the page into any field set smaller and
// leaves it zoomed after the dialog closes.
const PHONE_DIALOG = "phone:top-[calc(env(safe-area-inset-top)+12px)] phone:translate-y-0"
const PHONE_BODY = "phone:text-[14px]"
// The label sits a pixel above the box's middle: on a whole 20px line, centered, the 15px sans cap band
// read 0.67px low in the 44px button, and text moves in whole pixels (2026-11-30).
const PHONE_BUTTON = "phone:min-h-[44px] phone:flex-1 phone:justify-center phone:pt-[5px] phone:pb-[7px] phone:text-[15px] phone:leading-5"

/**
 * A rename: the field's text, the call, and what follows it, for the desktop's dialog below and the phone
 * sheet's own page (MobileProjectActionsSheet). One hook, so the two cannot come to call the server, update
 * the list or offer the folder differently.
 *
 * ONE FIELD, AND IT RENAMES TWO THINGS: the name on the card and the slug in the URL, because a project
 * whose card says one thing and whose address says another is what renaming exists to fix (a checkout
 * renamed in the terminal keeps its old slug — `deriveSlug` never re-derives, by design — so `porg` was
 * still answering on `/project/hypergres`). The URL it will get is shown before saving.
 *
 * THE FOLDER IS NOT TOUCHED BY DEFAULT. The option appears only when the folder is already named after
 * the project, so the offer reads "keep these in step" and never "move your directory": a folder called
 * something else was named deliberately, and this is not the place to second-guess it.
 */
export function useRenameProject(project: ProjectCard, onRenamed?: (updated: ProjectCard) => void) {
  const [name, setName] = useState(project.name)
  const [renameDirectory, setRenameDirectory] = useState(false)
  const queryClient = useQueryClient()
  const trimmed = name.trim()
  const folder = folderName(project.path)
  const parent = project.path.slice(0, project.path.length - folder.length)
  // Offered only when the folder already tracks the name AND the new name would leave it behind.
  // Built-in Home never offers to rename `$HOME` itself.
  const offerFolder = !project.builtin && folder === project.name && trimmed.length > 0 && trimmed !== folder
  const mutation = useMutation({
    mutationFn: () => rpc.projectRename({ id: project.id, name: trimmed, renameDirectory: offerFolder && renameDirectory }),
    onSuccess: (updated) => {
      // Into the cached list at once, for the reason a removal drops it there: a refetch sent from
      // this project's page goes to its OLD slug's API address, which a rename just retired.
      queryClient.setQueryData<ProjectCard[]>(["projectsList"], (list) => list?.map((p) => (p.id === updated.id ? updated : p)))
      void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
      showToast(`Renamed ${project.name} to ${updated.name}`)
      onRenamed?.(updated)
    },
  })
  return {
    name,
    setName,
    trimmed,
    slug: slugify(trimmed),
    offerFolder,
    renameDirectory: offerFolder && renameDirectory,
    setRenameDirectory,
    /** Where the folder goes with the option on, as the option's hint shows it. */
    nextFolder: parent + trimmed,
    submit: () => {
      if (!mutation.isPending && trimmed.length > 0) mutation.mutate()
    },
    pending: mutation.isPending,
    error: mutation.error instanceof Error ? mutation.error.message : mutation.error ? String(mutation.error) : null,
    /** Back to where a rename starts: the project's name, the folder left alone, and no earlier error. */
    reset: () => {
      setName(project.name)
      setRenameDirectory(false)
      mutation.reset()
    },
  }
}

export type RenameProject = ReturnType<typeof useRenameProject>

/** The act's words, on every door. */
export const renameLabel = (rename: RenameProject) => (rename.renameDirectory ? "Rename project and folder" : "Rename project")

/**
 * The field's behavior, the same on every door. A name typed over a selection: a phone's keyboard must not
 * capitalize its first letter or "correct" it into a word.
 */
export const NAME_FIELD_PROPS = {
  spellCheck: false,
  autoCapitalize: "off",
  autoCorrect: "off",
  autoComplete: "off",
  enterKeyHint: "done",
  "aria-label": "Project name",
} as const

export const RENAME_FOLDER_LABEL = "Also rename the folder"

/** "Its address becomes /project/x", and whether the old address stops answering. */
export function RenameAddress({ project, slug }: { project: ProjectCard; slug: string }) {
  return (
    <>
      Its address becomes{" "}
      <span className="font-mono text-[11.5px] phone:text-[13px] text-fg/80">/project/{slug}</span>
      {slug !== project.slug ? <> — links to <span className="font-mono text-[11.5px] phone:text-[13px]">/project/{project.slug}</span> stop working.</> : "."}
    </>
  )
}

/** Under the folder option, what each answer means. */
export function RenameFolderHint({ project, home, rename }: { project: ProjectCard; home: string | undefined; rename: RenameProject }) {
  return rename.renameDirectory
    ? <><span className="font-mono text-[11px] phone:text-[12.5px]">{shortPath(project.path, home)}</span> becomes <span className="font-mono text-[11px] phone:text-[12.5px]">{shortPath(rename.nextFolder, home)}</span>. Running workers keep going.</>
    : <>Left off, the folder keeps its name and only what Frizz calls it changes.</>
}

/** The desktop's rename: the rail's and the dropdown's "Rename…". */
function RenameProjectDialog({
  project,
  home,
  onRenamed,
  onClose,
}: {
  project: ProjectCard
  home: string | undefined
  /** After the server has renamed it, before the dialog closes. */
  onRenamed?: (updated: ProjectCard) => void
  onClose: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const rename = useRenameProject(project, (updated) => {
    onRenamed?.(updated)
    onClose()
  })
  const { error } = rename

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !rename.pending) onClose() }}
      title={`Rename ${project.name}`}
      className={`w-[440px] max-w-[92vw] ${PHONE_DIALOG}`}
      // The field, selected, so typing replaces the name — the header's Close button is what Radix
      // would focus otherwise, and a rename dialog that opens with nothing to type into is a click short.
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
      }}
      footer={
        <button
          type="submit"
          form="rename-project"
          data-dialog-default
          disabled={rename.pending || rename.trimmed.length === 0}
          className={`flex items-center gap-1.5 rounded-md border border-accent-fill bg-accent-fill px-3 py-1.5 text-[12.5px] font-medium text-on-accent outline-none hover:brightness-110 focus-visible:ring-1 focus-visible:ring-focus-accent-60 disabled:opacity-50 ${PHONE_BUTTON}`}
        >
          {rename.pending && <Loader2 size={12} className="animate-spin" />}
          {renameLabel(rename)}
        </button>
      }
    >
      <form
        id="rename-project"
        onSubmit={(event) => {
          event.preventDefault()
          rename.submit()
        }}
        className={`flex flex-col gap-3 p-4 text-[12.5px] leading-relaxed text-muted ${PHONE_BODY}`}
      >
        <input
          ref={inputRef}
          value={rename.name}
          onChange={(event) => rename.setName(event.target.value)}
          {...NAME_FIELD_PROPS}
          className={`w-full rounded-md border bg-bg px-2.5 py-2 text-[12.5px] text-fg outline-none placeholder:text-muted-50 focus-visible:ring-1 focus-visible:ring-focus-accent-60 phone:min-h-[44px] phone:text-[16px] ${
            error ? "border-danger-fill/60" : "border-border-strong"
          }`}
        />
        <p>
          <RenameAddress project={project} slug={rename.slug} />
        </p>
        <div className="-mx-2">
          <NameChoiceList project={project} name={rename.name} onPick={(value) => { rename.setName(value); inputRef.current?.focus() }} />
        </div>
        {rename.offerFolder ? (
          <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border bg-bg/30 px-2.5 py-2 text-fg/85">
            <input
              type="checkbox"
              checked={rename.renameDirectory}
              onChange={(event) => rename.setRenameDirectory(event.target.checked)}
              // Same cap-band correction as the remove dialog's checkbox — see the readings there.
              className="mt-[3px] accent-[var(--color-accent)]"
            />
            <span className="flex flex-col gap-0.5">
              <span>{RENAME_FOLDER_LABEL}</span>
              <span className="text-[11.5px] text-muted-80 phone:text-[13px]">
                <RenameFolderHint project={project} home={home} rename={rename} />
              </span>
            </span>
          </label>
        ) : null}
        {error ? <p className="text-[11.5px] text-danger phone:text-[13.5px]">{error}</p> : null}
      </form>
    </Dialog>
  )
}

/**
 * The desktop's icon list: the rail's and the dropdown's "Change icon…". A row is worn as it is clicked,
 * and the dialog stays up with the tick moved, so a choice is judged on the project's own square and
 * undone on the same list. "Choose a file…" opens the native picker standing in the project's folder.
 */
function IconDialog({ project, icon, onClose }: {
  project: ProjectCard
  icon: ReturnType<typeof useProjectIconChange>
  onClose: () => void
}) {
  // The card as the list now has it, not as the menu was opened on: the rows tick what the project wears.
  const live = useProjectsList().data?.find((p) => p.id === project.id) ?? project
  const choices = useIconChoices(live)
  // A PHONE GOES STRAIGHT TO ITS OWN FILE PICKER. The native panel is asked of the server, which answers
  // `unavailable` to a phone (it would open on the computer, not in the hand), and the fallback then
  // clicks the file input — after a network round trip, by which time Safari has dropped the tap's user
  // activation and refuses to open a picker at all. Clicked inside the tap, it opens.
  const isMobile = useIsMobile()
  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      title={`Icon for ${live.name}`}
      className={`w-[440px] max-w-[92vw] ${PHONE_DIALOG}`}
    >
      <div className={`p-2 ${PHONE_BODY}`}>
        <IconChoiceList project={live} icon={choices} chooseFile={isMobile ? () => icon.chooseFile() : icon.choose} uploading={icon.uploading} />
      </div>
    </Dialog>
  )
}

// REMOVING A PROJECT, said the same way on every door: the desktop's dialog below and the phone sheet's
// own confirmation (MobileProjectActionsSheet). The default is the act that is undone by adding the folder
// again, and the one thing that cannot be undone, deleting the threads, is an opt-in under it. The folder
// itself is never touched, and the copy says so first: "delete" beside a path read as "delete that
// directory" (2026-12-01: the dialog said "delete" four ways and "forgets" a fifth).

/** What the removal does, before the option. The path is left to the caller: the phone sheet shows it above. */
export const REMOVE_SUMMARY = "Frizz stops showing this project. Its folder isn't touched."
export const DELETE_THREADS_LABEL = "Also delete its threads"
/** Under the option, what each answer means: both are true only of their own state. */
export const deleteThreadsHint = (deleteThreads: boolean) =>
  deleteThreads ? "Running workers are stopped. This can't be undone." : "Adding the folder again brings them back."
export const removeLabel = (deleteThreads: boolean) => (deleteThreads ? "Remove and delete threads" : "Remove project")

/**
 * A removal: the option, the call, and what follows it. One hook, so the two confirmations cannot come to
 * call the server or update the list differently.
 */
export function useRemoveProject(project: ProjectCard, onRemoved?: () => void) {
  const [deleteThreads, setDeleteThreads] = useState(false)
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: () => rpc.projectRemove({ id: project.id, deleteData: deleteThreads }),
    onSuccess: (result) => {
      // OUT OF THE CACHED LIST AT ONCE, before `onRemoved` leaves the page. `/` forwards from this list,
      // and a refetch cannot be relied on to drop it in time: sent from the removed project's own page, it
      // goes to that project's API address (lib/base-path.ts apiBase), which now answers 404, so the list
      // kept the project and `/` forwarded straight back to the board just removed.
      queryClient.setQueryData<ProjectCard[]>(["projectsList"], (list) => list?.filter((p) => p.id !== project.id))
      void queryClient.invalidateQueries({ queryKey: ["projectsList"] })
      // The worker count is the part the operator could not have known they were asking for, so it is
      // reported rather than folded into a generic success.
      const done = result.deletedData ? `Removed ${project.name} and deleted its threads` : `Removed ${project.name}`
      showToast(result.stoppedWorkers > 0 ? `${done} · ${result.stoppedWorkers} ${result.stoppedWorkers === 1 ? "worker" : "workers"} stopped` : done)
      onRemoved?.()
    },
  })
  const error = mutation.error instanceof Error ? mutation.error.message : mutation.error ? String(mutation.error) : null
  return {
    deleteThreads,
    setDeleteThreads,
    remove: () => mutation.mutate(),
    pending: mutation.isPending,
    error,
    /** Back to where a confirmation starts: the threads kept, and no error from an earlier try. */
    reset: () => {
      setDeleteThreads(false)
      mutation.reset()
    },
  }
}

export type RemoveProject = ReturnType<typeof useRemoveProject>

/** The desktop's confirmation: the rail's and the dropdown's "Remove project…". */
function RemoveProjectDialog({
  project,
  home,
  onRemoved,
  onClose,
}: {
  project: ProjectCard
  home: string | undefined
  /** After the server has removed it, before the dialog closes. */
  onRemoved?: () => void
  onClose: () => void
}) {
  const removal = useRemoveProject(project, () => {
    onRemoved?.()
    onClose()
  })

  return (
    <Dialog
      open
      onOpenChange={(open) => { if (!open && !removal.pending) onClose() }}
      title={`Remove ${project.name}?`}
      className={`w-[440px] max-w-[92vw] ${PHONE_DIALOG}`}
      footer={
        <button
          type="button"
          onClick={removal.remove}
          disabled={removal.pending}
          className={`button-outline flex items-center gap-1.5 rounded-md bg-danger-button/90 px-3 py-1.5 text-[12.5px] font-medium text-white outline-none transition-opacity hover:opacity-90 disabled:opacity-60 ${PHONE_BUTTON}`}
        >
          {removal.pending && <Loader2 size={12} className="animate-spin" />}
          {removeLabel(removal.deleteThreads)}
        </button>
      }
    >
      <div className={`flex flex-col gap-3 p-4 text-[12.5px] leading-relaxed text-muted ${PHONE_BODY}`}>
        <p className="m-0">
          Frizz stops showing this project. Its folder,{" "}
          <span className="font-mono text-[11.5px] phone:text-[13px] text-fg/80">{shortPath(project.path, home)}</span>, isn't touched.
        </p>
        <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border bg-bg/30 px-2.5 py-2 text-fg/85">
          <input
            type="checkbox"
            checked={removal.deleteThreads}
            onChange={(event) => removal.setDeleteThreads(event.target.checked)}
            // `mt-[3px]` sets the 13px box on the first line's CAP BAND rather than its line box — the
            // same ink-over-box correction every mark beside text here gets. Measured 2026-08-26
            // against a `1cap` probe on the label's own baseline, with the inline body font cleared so
            // both settings are really exercised: 0.48px low in mono, 0.10px high in sans. Both are
            // inside the instrument's ±0.75px floor, so there is nothing left to correct.
            className="mt-[3px] accent-[var(--color-accent)]"
          />
          <span className="flex flex-col gap-0.5">
            <span>{DELETE_THREADS_LABEL}</span>
            <span className="text-[11.5px] text-muted-80 phone:text-[13px]">{deleteThreadsHint(removal.deleteThreads)}</span>
          </span>
        </label>
        {removal.error ? <p className="m-0 text-[11.5px] text-danger phone:text-[13.5px]">{removal.error}</p> : null}
      </div>
    </Dialog>
  )
}
