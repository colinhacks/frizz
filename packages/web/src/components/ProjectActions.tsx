// WHAT CAN BE DONE TO A PROJECT — open it on GitHub, see its schedules, and open its settings: its icon, its
// name, removing it — in ONE place, for every surface that offers it.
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
// THE MENU DOES THINGS; THE PANEL HOLDS WHAT THE PROJECT IS SET TO (maintainer 2026-12-05, option B of
// the project menu review). The menu had become a list of every project setting, one row each, so every
// new one made it longer, and in the dropdown the rows fell below the switcher's cap. Now a door's menu has
// the ways out (Open on GitHub, and the rail's link rows) and one "Project settings…", which opens a panel
// listing each setting with its value on its row, so the panel is read at a glance before anything in it
// is opened. A setting is one entry in `ProjectActions.settings`: a new one is a row in the panel, never a
// row in a menu. Schedules… stays in the menu: it is a list of things the project does, not a value it is
// set to. The panel is a dialog on a desktop (ProjectSettingsDialog, below) and a page of the
// phone's sheet, and Remove is at its foot.
//
// THE CURRENT PAGE FOLLOWS THE PROJECT. Renaming changes the slug in the URL, and removing takes away the
// board: done from the grid that never mattered, but from the dropdown or the rail it is usually the
// project on screen. So a rename of the project
// in view moves the address to the new slug, and a removal of it goes home (`/`), rather than leaving the
// page on an address that no longer answers.
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Fragment, useEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { ArrowUpRight, ChevronRight, CircleMinus, Loader2, SlidersHorizontal, type LucideIcon } from "lucide-react"
import { useLocation, useNavigate } from "react-router"
import { slugify, type ProjectCard } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { useBoard } from "../hooks.ts"
import { PROJECT_PREFIX, projectSlug } from "../lib/base-path.ts"
import { useProjectsList } from "../lib/projectsQueries.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { IconChoiceList, NameChoiceList, folderName, useIconChoices } from "./ProjectChoices.tsx"
import { SCHEDULES_ICON, SchedulesDialog, useSchedules } from "./SchedulesDialog.tsx"
import { schedulesStatus } from "../lib/schedules.ts"
import { showToast } from "../store.ts"
import { homeDirOf, shortPath } from "./MobileProjectRows.tsx"
import { ProjectSquare, useProjectIconChange } from "./ProjectRail.tsx"
import { SheetPresence } from "../lib/sheetMotion.tsx"
import { Dialog } from "./ui/Dialog.tsx"
import { MenuItem, MenuSeparator } from "./ui/Menu.tsx"
import { Switch } from "./ui/Switch.tsx"

/**
 * Where a menu row belongs: the ways out to the project (its repository, and the rail's own link rows),
 * then what is done to it. Every door draws a separator where the group changes (`startsGroup`) and
 * nowhere else, so the doors cannot come to divide the same rows differently. They did: the rail set the
 * icon's row apart from the rest, a leftover of the grid's tile menu, and the dropdown did not.
 */
export type ProjectActionGroup = "open" | "project"

/**
 * One row of a project's menu. Every door draws `ProjectActions.items` in its own shape and writes no list
 * of its own, so no door can offer an action the others do not, or skip a rule the others keep: the rail's
 * and the grid's copies did not ask whether the session may change projects, where the dropdown's and the
 * phone's did.
 */
export interface ProjectAction {
  key: "github" | "schedules" | "settings" | "tab" | "copy"
  /** As a desktop menu reads it. The phone's sheet drops the trailing "…" (MobileProjectActionsSheet). */
  label: string
  icon: LucideIcon
  group: ProjectActionGroup
  /** A way out: opened in a tab of its own. */
  href?: string
  /** What the row names beside its label: the repository, owner/repo. */
  detail?: string
  /**
   * What the action stands at, drawn at the row's end so it is read without opening it: `2 on`, `None`.
   * Absent for an action with nothing to report, and while it loads or cannot be read.
   */
  status?: string
  run: () => void
}

/** An action's status at its menu row's end (ProjectAction.status), on the desktop's two menus alike. */
export function ActionStatus({ item }: { item: ProjectAction }) {
  return (
    <span data-project-action-status={item.key} className="ml-4 shrink-0 tabular-nums text-muted-60">
      {item.status}
    </span>
  )
}


/** Whether a separator goes above `items[index]`: the first row of a group that is not the menu's first. */
export const startsGroup = (items: readonly Pick<ProjectAction, "group">[], index: number): boolean =>
  index > 0 && items[index - 1]!.group !== items[index]!.group

/**
 * OPEN ON GITHUB, the same row on every door: the arrow the dropdown has always drawn (the phone drew a
 * box-and-arrow, the rail had none), and the repository named beside it. A link, never a navigation:
 * the repository opens in a tab of its own.
 */
export function githubAction(repo: string): ProjectAction {
  const href = `https://github.com/${repo}`
  return { key: "github", label: "Open on GitHub", icon: ArrowUpRight, group: "open", href, detail: repo, run: () => window.open(href, "_blank", "noopener,noreferrer") }
}

/** The panel's pages past its list, on both platforms: each setting that opens is one of them. */
export type ProjectSettingsPage = "icon" | "rename" | "remove"

/**
 * ONE THING A PROJECT IS SET TO: a row of its settings panel, on the desktop's dialog and the phone's sheet
 * alike. The VALUE is drawn on the row, so the panel says what everything is set to before anything in it
 * is opened. A setting is one of three kinds:
 *   · `page`, a page of the panel, with ‹ back to the list (the icon's list, the rename)
 *   · `switch`, flipped on the row itself
 *   · `open`, a surface of its own that the setting already has, opened over the panel
 */
export type ProjectSetting = {
  key: string
  label: string
  /** What it is set to, at the row's end. */
  value?: ReactNode
  /** The value in words, where `value` is a picture or is cut short: the row's tooltip and its accessible name. */
  valueText?: string
  /** The value is a path: cut from its START when it does not fit, so the folder's own name stays in view. */
  path?: true
} & (
  | { kind: "page"; page: Exclude<ProjectSettingsPage, "remove"> }
  | { kind: "switch"; checked: boolean; set: (on: boolean) => void }
  | { kind: "open"; run: () => void }
)

export interface ProjectActions {
  /** The menu's rows, in order and grouped (ProjectActionGroup): the ways out, then Project settings…. */
  items: readonly ProjectAction[]
  /** The settings panel's rows, in order (ProjectSetting). Remove is not one: it is the panel's foot. */
  settings: readonly ProjectSetting[]
  /** Whether the panel offers Remove at its foot. A built-in project (Home) cannot be removed. */
  removable: boolean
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
   * The hidden file input and the settings panel when it is open. Render it once, OUTSIDE any menu: a menu
   * unmounts its items when it closes, and the click that opens the panel is the one that closes the menu.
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

/**
 * The project's repository on github.com, or null. The card names it once the server has opened the project,
 * and the list a card came from may be older than that: the server announces the opening
 * (projects-changed.ts), but only to the streams open when it goes out, and a tab switching to that project
 * can attach after it. The board in view carries the same repo from the same project, so the project on
 * screen reads it there when its card has none. Host-strict either way: only a github.com origin.
 */
export function useProjectGithubRepo(project: ProjectCard): string | null {
  const board = useBoard()
  return project.githubRepo ?? (board?.projectSlug === project.slug ? board.githubRepo : undefined) ?? null
}

/** The project's actions, or null where this session may not change projects (useMayChangeProjects). */
export function useProjectActions(project: ProjectCard, home: string | undefined): ProjectActions | null {
  const mayChange = useMayChangeProjects()
  const [panel, setPanel] = useState(false)
  const [scheduling, setScheduling] = useState(false)
  // How many schedules are on, read for the row (schedulesStatus). Not asked of a session that may not
  // change projects, which is offered no row.
  const schedules = useSchedules(project.slug, { enabled: mayChange })
  const icon = useProjectIconChange(project)
  const githubRepo = useProjectGithubRepo(project)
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
    ...(githubRepo ? [githubAction(githubRepo)] : []),
    // Prompts that open a new thread on a clock (SchedulesDialog.tsx). A project's, so here and not in
    // Settings. Only for a session that may change projects: the server refuses every schedule write to a
    // read-and-answer one, and a list it could not act on is not worth a row.
    { key: "schedules", label: "Schedules…", icon: SCHEDULES_ICON, group: "project", status: schedulesStatus(schedules.data?.schedules), run: () => setScheduling(true) },
    { key: "settings", label: "Project settings…", icon: SlidersHorizontal, group: "project", run: () => setPanel(true) },
  ]
  const settings: ProjectSetting[] = [
    // ONE ROW EACH for the icon and the name, opening the same kind of list (ProjectChoices.tsx): what
    // Frizz found, the Default among it, and one of your own. The icon had two rows until 2026-12-03,
    // "Choose an icon…" and "Use the detected icon", and the second never said what it had detected.
    { key: "icon", label: "Icon", kind: "page", page: "icon", value: <ProjectSquare project={project} size={18} /> },
    { key: "name", label: "Name", kind: "page", page: "rename", value: project.name, valueText: project.name },
  ]
  return {
    items,
    settings,
    // REMOVE, NOT DELETE: what it does by default is take the project off Frizz's list, and its folder and
    // its threads stay where they are, so adding the folder again brings it all back. "Delete" beside a
    // path read as "delete that directory". Deleting is the confirmation's opt-in, for the threads alone. A
    // minus, not a bin, for the same reason. It is the panel's foot since 2026-12-05, two steps from any
    // menu: last, set apart, and never one slip away.
    removable: !project.builtin,
    warm: icon.warm,
    chooseIconFile: icon.chooseFile,
    uploading: icon.uploading,
    afterRemove,
    afterRename: onRenamed,
    host: (
      <>
        {icon.fileInput}
        {/* Each in a <SheetPresence>, so it fades out as it faded in (ui/Dialog). */}
        <SheetPresence>{panel ? <ProjectSettingsDialog project={project} home={home} icon={icon} settings={settings} removable={!project.builtin} onRenamed={onRenamed} onRemoved={afterRemove} onClose={() => setPanel(false)} /> : null}</SheetPresence>
        <SheetPresence>{scheduling ? <SchedulesDialog project={project} onClose={() => setScheduling(false)} /> : null}</SheetPresence>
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
export function ProjectMenuItems({ items }: { items: readonly ProjectAction[] }) {
  return (
    <>
      {items.map((item, index) => (
        <Fragment key={item.key}>
          {startsGroup(items, index) ? <MenuSeparator /> : null}
          <MenuItem icon={<item.icon size={13} />} onSelect={item.run}>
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

// ON A PHONE the settings panel is sized for a finger (a phone reaches it from a dialog-drawing door, where the
// sheet is not the one in use). It HANGS FROM THE TOP: the keyboard shrinks only the visual viewport
// (lib/keyboardInset.ts), so a dialog centered in a 390x844 layout viewport had its button under the
// keyboard the rename field summons. Its text is 14px, its one button a 44px target across the footer, and
// the rename field 16px, because iOS zooms the page into any field set smaller and leaves it zoomed after
// the dialog closes.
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

/**
 * THE PROJECT'S SETTINGS PANEL on a desktop: every door's "Project settings…" (ProjectActions.items).
 *
 * ONE DIALOG THAT PAGES, as the phone's sheet does (MobileProjectActionsSheet): the list of settings, each
 * with its value on its row, and a row that opens steps into its page in place, the icon's list or the
 * rename, with ‹ back to the list. The icon, the rename and the removal were three dialogs of their own
 * until 2026-12-05, each opened from its own menu row.
 *
 * Remove is the foot of the list, apart from the settings and red (ProjectActions.removable), and its
 * confirmation is a page too. A rename or a removal closes the panel once it is done: the page in view may
 * be moving to a new address or leaving one that no longer answers (useProjectActions).
 */
function ProjectSettingsDialog({
  project,
  home,
  icon,
  settings,
  removable,
  onRenamed,
  onRemoved,
  onClose,
}: {
  project: ProjectCard
  home: string | undefined
  icon: ReturnType<typeof useProjectIconChange>
  settings: readonly ProjectSetting[]
  removable: boolean
  /** After the server has renamed it, before the panel closes. */
  onRenamed: (updated: ProjectCard) => void
  /** After the server has removed it, before the panel closes. */
  onRemoved: () => void
  onClose: () => void
}) {
  // The card as the list now has it, not as the menu was opened on: the icon's rows tick what the project
  // wears, and the list's square and name follow a choice made a page in.
  const live = useProjectsList().data?.find((p) => p.id === project.id) ?? project
  const [page, setPage] = useState<"settings" | ProjectSettingsPage>("settings")
  const nameField = useRef<HTMLInputElement>(null)
  const rename = useRenameProject(live, (updated) => {
    onRenamed(updated)
    onClose()
  })
  const removal = useRemoveProject(live, () => {
    onRemoved()
    onClose()
  })
  const busy = rename.pending || removal.pending
  // Not mid-act: an act in flight finishes on its own page, so its error has somewhere to show.
  const back = () => { if (!busy) setPage("settings") }
  const open = (next: ProjectSettingsPage) => {
    // Every visit starts where the first did: the project's own name, the threads kept, no earlier error.
    if (next === "rename") rename.reset()
    if (next === "remove") removal.reset()
    setPage(next)
  }
  // The rename's field, selected, so typing replaces the name: a page that opens with nothing to type into
  // is a click short. On a page change, not the dialog's open, which has already happened.
  useEffect(() => {
    if (page !== "rename") return
    nameField.current?.focus()
    nameField.current?.select()
  }, [page])
  // The list sorts the rows that open a page from the rest, so a row cannot name a page the panel lacks.
  const rows = settings.map((setting) => ({ ...setting, act: setting.kind === "page" ? () => open(setting.page) : setting.kind === "open" ? setting.run : undefined }))

  return (
    <Dialog
      open
      onOpenChange={(next) => { if (!next && !busy) onClose() }}
      title={page === "icon" ? `Icon for ${live.name}` : page === "rename" ? `Rename ${live.name}` : page === "remove" ? `Remove ${live.name}?` : `${live.name} settings`}
      onBack={page === "settings" ? undefined : back}
      scrollKey={page}
      className={`w-[440px] max-w-[92vw] ${PHONE_DIALOG}`}
      footer={
        page === "rename" ? (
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
        ) : page === "remove" ? (
          <RemoveButton removal={removal} />
        ) : page === "settings" && removable ? (
          // The foot's one act, at its LEFT: it is not the answer to anything the panel asks, and the right
          // end is where a dialog's answer sits (lib/dialogDefault.ts). Never `data-dialog-default`: Enter is
          // never the reflex that removes.
          <button
            type="button"
            data-project-setting="remove"
            onClick={() => open("remove")}
            className="mr-auto -ml-2 flex items-center gap-2 rounded-md px-2 py-1.5 text-[12.5px] text-danger outline-none transition-colors hover:bg-panel-2 hover:text-danger-soft focus-visible:bg-panel-2"
          >
            {/* The minus reads 0.78px low beside 12.5px sans centred, as the rows' chevrons do: the same lift. */}
            <span className="flex w-3.5 shrink-0 -translate-y-[0.06em] justify-center"><CircleMinus size={13} aria-hidden /></span>
            Remove project…
          </button>
        ) : undefined
      }
    >
      <div data-project-settings-page={page} className={PHONE_BODY}>
        {page === "icon" ? (
          <IconPage project={live} icon={icon} />
        ) : page === "rename" ? (
          <RenameForm project={live} home={home} rename={rename} fieldRef={nameField} />
        ) : page === "remove" ? (
          <RemoveBody project={live} home={home} removal={removal} />
        ) : (
          // `pr-0`: the body reserves the 7px scrollbar gutter on the right (styles.css), so the list's own
          // right padding would set the chevrons 7px further from the edge than the names are from theirs.
          // A touch screen reserves none, and keeps the padding.
          <div className="p-1.5 pr-0 pointer-coarse:pr-1.5">
            {rows.map((row) => row.kind === "switch" ? (
              // The whole row flips the switch: the label is the switch's, so a click on its words is a click on it.
              <label key={row.key} data-project-setting={row.key} className={`${SETTING_ROW} cursor-pointer`}>
                <span className="min-w-0 flex-1">{row.label}</span>
                {row.value === undefined ? null : <span data-project-setting-value={row.key} className={SETTING_VALUE}>{typeof row.value === "string" ? <SettingValueText text={row.value} path={row.path} /> : row.value}</span>}
                {/* Centered on the row, as the chevrons are: `align="cap"` wants an `items-baseline` row, and on this
                    `items-center` one it rode 4px high. Centered, it read 0.78px low beside 12.5px sans, as the
                    chevrons did, and takes their lift. Inset 5.25px so its edge is the chevrons' ink edge, which
                    ends inside their 14px box (lucide's path stops at x=15 of 24, plus its stroke). */}
                <span className="mr-[5.25px] flex shrink-0 -translate-y-[0.06em]"><Switch size="sm" align="center" checked={row.checked} onChange={row.set} label={row.label} /></span>
              </label>
            ) : (
              <button key={row.key} type="button" data-project-setting={row.key} onClick={row.act} title={row.valueText} className={SETTING_ROW}>
                <span className="min-w-0 flex-1">{row.label}</span>
                {row.value === undefined ? null : (
                  <span data-project-setting-value={row.key} className={SETTING_VALUE}>
                    {/* A value that is a picture (the icon's square) is lifted as the chevron is; a word sits on the label's baseline already. */}
                    {typeof row.value === "string" ? <SettingValueText text={row.value} path={row.path} /> : <span className="-translate-y-[0.06em]">{row.value}</span>}
                  </span>
                )}
                {/* Lifted 0.06em onto the label's cap band: centred in the 34px row, the 14px chevron and the 18px
                    square both read 0.78px low beside 12.5px sans (dark, 2026-12-05); lifted, 0.03px. */}
                <ChevronRight size={14} aria-hidden className="shrink-0 -translate-y-[0.06em] text-muted-60" />
              </button>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  )
}

/**
 * A setting's value in words, on the desktop's panel and the phone's page alike: cut with an ellipsis when it
 * does not fit, at its end, or at its start for a path (the header's own path is cut the same way).
 */
export function SettingValueText({ text, path }: { text: string; path?: true }) {
  return path ? (
    <span className="min-w-0 truncate [direction:rtl]"><bdi>{text}</bdi></span>
  ) : (
    <span className="min-w-0 truncate">{text}</span>
  )
}

// A setting's row: its name at the left, what it is set to at the right, and the chevron that says the row
// opens. 34px tall, the dialog's 12.5px type; the value is quiet so the names are what a glance reads down.
const SETTING_ROW = "flex min-h-[34px] w-full items-center gap-3 rounded-md px-2.5 text-left text-[12.5px] text-fg outline-none transition-colors hover:bg-panel-2 focus-visible:bg-panel-2 phone:min-h-[44px]"
const SETTING_VALUE = "flex min-w-0 max-w-[60%] shrink items-center justify-end text-muted"

/**
 * The icon's page: the scan's list (ProjectChoices.tsx). A row is worn as it is clicked, and the page stays up
 * with the tick moved, so a choice is judged on the project's own square and undone on the same list.
 * "Choose a file…" opens the native picker standing in the project's folder.
 */
function IconPage({ project, icon }: { project: ProjectCard; icon: ReturnType<typeof useProjectIconChange> }) {
  const choices = useIconChoices(project)
  // A PHONE GOES STRAIGHT TO ITS OWN FILE PICKER. The native panel is asked of the server, which answers
  // `unavailable` to a phone (it would open on the computer, not in the hand), and the fallback then
  // clicks the file input — after a network round trip, by which time Safari has dropped the tap's user
  // activation and refuses to open a picker at all. Clicked inside the tap, it opens.
  const isMobile = useIsMobile()
  return (
    <div className="p-2">
      <IconChoiceList project={project} icon={choices} chooseFile={isMobile ? () => icon.chooseFile() : icon.choose} uploading={icon.uploading} />
    </div>
  )
}

/** The rename's page: the field, the address it will get, the names Frizz found, and the folder option. */
function RenameForm({ project, home, rename, fieldRef }: {
  project: ProjectCard
  home: string | undefined
  rename: RenameProject
  fieldRef: RefObject<HTMLInputElement | null>
}) {
  const { error } = rename
  return (
    <form
      id="rename-project"
      onSubmit={(event) => {
        event.preventDefault()
        rename.submit()
      }}
      className="flex flex-col gap-3 p-4 text-[12.5px] leading-relaxed text-muted phone:text-[14px]"
    >
      <input
        ref={fieldRef}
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
        <NameChoiceList project={project} name={rename.name} onPick={(value) => { rename.setName(value); fieldRef.current?.focus() }} />
      </div>
      {rename.offerFolder ? (
        <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border bg-bg/30 px-2.5 py-2 text-fg/85">
          <input
            type="checkbox"
            checked={rename.renameDirectory}
            onChange={(event) => rename.setRenameDirectory(event.target.checked)}
            // Same cap-band correction as the removal's checkbox — see the readings there.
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

/** The confirmation's one act, red, at the foot of the panel's last page. */
function RemoveButton({ removal }: { removal: RemoveProject }) {
  return (
    <button
      type="button"
      data-project-settings-remove-go=""
      onClick={removal.remove}
      disabled={removal.pending}
      className={`button-outline flex items-center gap-1.5 rounded-md bg-danger-button/90 px-3 py-1.5 text-[12.5px] font-medium text-white outline-none transition-opacity hover:opacity-90 disabled:opacity-60 ${PHONE_BUTTON}`}
    >
      {removal.pending && <Loader2 size={12} className="animate-spin" />}
      {removeLabel(removal.deleteThreads)}
    </button>
  )
}

/** The desktop's confirmation: the settings panel's last page, from the Remove project… at its foot. */
function RemoveBody({ project, home, removal }: { project: ProjectCard; home: string | undefined; removal: RemoveProject }) {
  return (
    <div data-project-settings-remove-confirm="" className="flex flex-col gap-3 p-4 text-[12.5px] leading-relaxed text-muted">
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
  )
}
