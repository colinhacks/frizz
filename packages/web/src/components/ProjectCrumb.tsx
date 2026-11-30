import * as RadixDropdown from "@radix-ui/react-dropdown-menu"
import { useQuery } from "@tanstack/react-query"
import { ArrowUpRight, Check, ChevronDown, ImagePlus, LayoutGrid, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react"
import { useState, type ReactNode } from "react"
import { Link } from "react-router"
import type { ProjectCard } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { CONSOLE_PATH, projectHref } from "../lib/base-path.ts"
import { hasAllProjects } from "../lib/homeScope.ts"
import { useReadAndAnswerHost } from "../api/supervisorStatus.ts"
import { useAddProject } from "./AddProjectDialog.tsx"
import { homeDirOf } from "./MobileProjectRows.tsx"
import { OPAQUE_PORTAL_SURFACE_CLASS } from "../lib/overlaySurface.ts"
import { STATUS_ROW_CRUMB, STATUS_ROW_CRUMB_CHEVRON } from "../lib/statusRow.ts"
import { ProjectSquare } from "./ProjectRail.tsx"
import { DeleteProjectDialog, useCurrentProject, useProjectActions, type ProjectActions } from "./ProjectActions.tsx"

// THE BREADCRUMB'S LAST CRUMB — `<home> / <this>` at the head of the status row above the prompt box: the
// page you are on, as a dropdown that switches to any other project (maintainer 2026-10-26: "instead make
// it <homeicon> / <breadcrumb dropdown>"). It replaced the owner/repo link that stood at the row's right
// end, so the way to the repo moved INTO this menu, as its last item.
//
// The project is named as the rail and the phone list name it — the registry's name, which the operator can
// change — rather than by owner/repo: the crumb is the checked row of its own menu, and a crumb reading
// "colinhacks/frizz" over a menu that lists "frizz" would be two names for one place. Until the list
// answers it falls back to the name the board carries.
//
// Its last group acts on that project — its icon, its name, deleting it (ProjectActions.tsx) — since
// 2026-11-30, when those left the home grid's tile menu: clicking the name of the place you are in and
// finding what can be done to it is where Slack and Linear keep a workspace's own settings.
//
// IT IS THE DESKTOP'S SWITCHER, top to bottom: All projects (the Console), every open project, a project
// whose folder is gone (to delete, since a switch into it would land on nothing), Add a project, the repo
// on GitHub, then what can be done to the project in view. Since 2026-11-30, when the home grid at `/` went
// (WelcomePage.tsx has why), it is the one place a desktop without the rail reaches all of these, so the
// Console's status row draws it too, reading "All projects" (StatusRow.tsx Breadcrumb).
//
// EVERY PLACE IS A REAL LINK, as the rail's squares are, so hovering one shows its address and ⌘-click,
// middle-click and "Open link in new tab" all work. (A rail square's right-click opens the project's own
// menu instead, which starts with those two rows: ProjectRail.tsx.)
//
// The menu is the Console project chip's (ConsoleProjectChip.tsx) — the same surface and row — so the app's
// two project menus read as one control. On the Console both are on screen, and they answer different
// questions: this one where you ARE, the chip in the prompt box where a new thread GOES. The chip marks its
// project with a filled row because its rows carry a new-tab arrow beside them, which a check stood next to
// as a second mark; this menu has no such arrow, and keeps the check.

/** One menu row: the chip's own row, so the two project menus match. The tone is each row's own. */
const ROW =
  "flex h-[26px] cursor-pointer items-center gap-2 rounded px-1.5 text-[12.5px] outline-none no-underline data-[highlighted]:bg-panel-2"

export function ProjectCrumb(props: Parameters<typeof CrumbMenu>[0]) {
  // The menu's last group acts on the project in view (ProjectActions.tsx): its icon, its name, deleting it.
  // Only where one is in view and this session may change it (useCurrentProject), so the hook that needs a
  // project is behind a component that has one.
  const current = useCurrentProject()
  return current ? (
    <WithProjectActions project={current.project} home={current.home}>
      {(actions) => <CrumbMenu {...props} actions={actions} />}
    </WithProjectActions>
  ) : (
    <CrumbMenu {...props} />
  )
}

/** The actions, and their dialogs hosted OUTSIDE the menu, which unmounts its items as it closes. */
function WithProjectActions({ project, home, children }: { project: ProjectCard; home: string | undefined; children: (actions: ProjectActions) => ReactNode }) {
  const actions = useProjectActions(project, home)
  return (
    <>
      {children(actions)}
      {actions.host}
    </>
  )
}

function CrumbMenu({
  name,
  currentSlug,
  githubRepo,
  actions,
  onConsole = false,
}: {
  /** What the crumb reads before the project list answers. */
  name: string
  /** The project this page shows, checked in the menu. */
  currentSlug: string | undefined
  /** owner/repo when the origin is github.com: the menu's way out to the repo. */
  githubRepo: string | null
  /** What can be done to the project in view: the menu's last group. */
  actions?: ProjectActions
  /** On the Console: the crumb reads "All projects", and that row is the checked one. */
  onConsole?: boolean
}) {
  const list = useQuery({ queryKey: ["projectsList"], queryFn: () => rpc.projectsList() })
  const projects = (list.data ?? []).filter((project) => !project.stale)
  const missing = (list.data ?? []).filter((project) => project.stale)
  const current = currentSlug ? list.data?.find((project) => project.slug === currentSlug) : undefined
  const label = onConsole ? name : (current?.name ?? name)
  const readAndAnswerHost = useReadAndAnswerHost()
  const add = useAddProject()
  const [deleting, setDeleting] = useState<ProjectCard | null>(null)
  return (
    <>
    <RadixDropdown.Root modal={false} onOpenChange={(open) => { if (open) actions?.warm() }}>
      <RadixDropdown.Trigger asChild>
        {/* THE SAME HOVER SURFACE AS THE ALL PROJECTS LINK beside it (STATUS_ROW_ACTION): 24px tall, `rounded-md`,
            `bg-hover-strong`, so the breadcrumb's two controls light up as one family rather than a square
            and a shorter, lower pill (it was 22px and sat 1px low until the maintainer read it off a
            screenshot, 2026-10-26: "i dont love this spacing. UIs are conflicting here").
            Its padding is 6px of INK a side: `pl-1.5` before the name, and `pr-[3px]` after the chevron,
            whose own box carries the other 3px. The negative margins hand that padding back to the
            layout, so the name's ink starts where the crumb's slot does and StatusRow's breadcrumb gap
            is measured ink to ink.
            The outer box centres its content on the 24px line; the inner one is `items-baseline` so the
            chevron can sit on the name's cap band: `self-baseline` plus the browser-computed `0.5em -
            0.5cap` translate centres a symmetric 1em glyph's ink on the cap band in any font at any
            size, where `items-center` would centre its BOX and leave it riding low beside lowercase. */}
        <button
          type="button"
          data-project-crumb={currentSlug ?? ""}
          aria-label={`${label}: switch project`}
          title="Switch project"
          className={STATUS_ROW_CRUMB}
        >
          <span className="flex min-w-0 items-baseline gap-1">
            <span className="min-w-0 truncate">{label}</span>
            {/* lucide's chevron paints the middle half of its box, so a quarter of an em is dead space a
                side; `-ml-[0.25em]` takes the near quarter back and leaves the gap's 4px as INK between
                the name and the chevron, the reading a label and its handle want. */}
            <ChevronDown aria-hidden="true" className={STATUS_ROW_CRUMB_CHEVRON} />
          </span>
        </button>
      </RadixDropdown.Trigger>
      <RadixDropdown.Portal>
        <RadixDropdown.Content
          align="start"
          side="bottom"
          sideOffset={6}
          collisionPadding={8}
          data-project-crumb-menu=""
          // `[overflow-y:auto]`, not `overflow-auto`: styles.css reserves a 7px scrollbar gutter on the latter,
          // which left the rows 7px further from the right edge than the left. ConsoleProjectChip.tsx has the same.
          className={`${OPAQUE_PORTAL_SURFACE_CLASS} max-h-[min(360px,var(--radix-dropdown-menu-content-available-height))] min-w-[200px] max-w-[280px] scrollbar-none rounded-lg p-1.5 [overflow-y:auto]`}
        >
          {/* ALL PROJECTS FIRST, as the phone's Projects list has it: the Console, every open project's board as
              one. The home grid's All projects tile was the only desktop way there until 2026-11-30. */}
          {hasAllProjects(list.data) || onConsole ? (
            <>
              <RadixDropdown.Item asChild>
                <Link to={CONSOLE_PATH} data-project-crumb-all-projects="" className={`${ROW} text-fg`}>
                  <span className="flex w-4 shrink-0 justify-center text-muted">
                    <LayoutGrid aria-hidden="true" size={14} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">All projects</span>
                  <Check aria-hidden="true" size={13} className={onConsole ? "shrink-0 text-fg/70" : "invisible shrink-0"} />
                </Link>
              </RadixDropdown.Item>
              <RadixDropdown.Separator className="-mx-1.5 my-1.5 h-px bg-border" />
            </>
          ) : null}
          {projects.map((project) => (
            <RadixDropdown.Item key={project.id} asChild>
              <Link to={projectHref(project.slug)} data-project-crumb-option={project.slug} className={`${ROW} text-fg`}>
                <ProjectSquare project={project} size={16} />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                <Check aria-hidden="true" size={13} className={!onConsole && project.slug === currentSlug ? "shrink-0 text-fg/70" : "invisible shrink-0"} />
              </Link>
            </RadixDropdown.Item>
          ))}
          {projects.length === 0 && (
            <div className="px-1.5 py-1 text-[12px] text-muted-60">{list.isLoading ? "Loading projects…" : "No projects"}</div>
          )}
          {/* A project whose folder is gone has no board to switch to, so its row offers the one thing to do
              with it: forget it. Putting the folder back brings it back by itself (`stale` is read off the
              disk). Left out under read and answer, which the server refuses a delete. */}
          {!readAndAnswerHost && missing.map((project) => (
            <RadixDropdown.Item key={project.id} onSelect={() => setDeleting(project)} data-project-crumb-missing={project.slug} className={`${ROW} text-muted data-[highlighted]:text-fg`}>
              <span className="shrink-0 opacity-60 grayscale">
                <ProjectSquare project={project} size={16} />
              </span>
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
              <span className="shrink-0 text-[11.5px] text-muted-70">Folder missing · Delete…</span>
            </RadixDropdown.Item>
          ))}
          {!readAndAnswerHost && (
            <RadixDropdown.Item onSelect={add.start} disabled={add.pending} data-project-crumb-add="" className={`${ROW} text-muted data-[highlighted]:text-fg data-[disabled]:opacity-50`}>
              <span className="flex w-4 shrink-0 justify-center">
                <Plus aria-hidden="true" size={14} />
              </span>
              <span className="min-w-0 flex-1 truncate">{add.pending ? "Choosing a folder…" : "Add a project…"}</span>
            </RadixDropdown.Item>
          )}
          {githubRepo && (
            <>
              <RadixDropdown.Separator className="-mx-1.5 my-1.5 h-px bg-border" />
              <RadixDropdown.Item asChild>
                <a href={`https://github.com/${githubRepo}`} target="_blank" rel="noopener" data-project-crumb-github="" className={`${ROW} text-muted data-[highlighted]:text-fg`}>
                  {/* The square's 16px column, so the repo's words start under the project names. */}
                  <span className="flex w-4 shrink-0 justify-center">
                    <ArrowUpRight aria-hidden="true" size={14} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    Open <span className="font-mono-keep">{githubRepo}</span> on GitHub
                  </span>
                </a>
              </RadixDropdown.Item>
            </>
          )}
          {actions && (
            <>
              <RadixDropdown.Separator className="-mx-1.5 my-1.5 h-px bg-border" />
              <ActionRow icon={<ImagePlus size={14} />} onSelect={actions.chooseIcon} data="icon">
                {actions.uploading ? "Uploading…" : "Choose an icon…"}
              </ActionRow>
              {actions.canResetIcon ? (
                <ActionRow icon={<RotateCcw size={14} />} onSelect={actions.resetIcon} data="reset-icon">
                  {actions.resetIconLabel}
                </ActionRow>
              ) : null}
              <ActionRow icon={<Pencil size={14} />} onSelect={actions.rename} data="rename">
                Rename…
              </ActionRow>
              {actions.remove ? (
                <ActionRow icon={<Trash2 size={14} />} onSelect={actions.remove} data="delete" danger>
                  Delete project…
                </ActionRow>
              ) : null}
            </>
          )}
        </RadixDropdown.Content>
      </RadixDropdown.Portal>
    </RadixDropdown.Root>
    {add.dialog}
    {deleting ? <DeleteProjectDialog project={deleting} home={homeDirOf(list.data)} onClose={() => setDeleting(null)} /> : null}
    </>
  )
}

/** An action on the project in view, in the GitHub row's shape: its glyph in the squares' 16px column. */
function ActionRow({ icon, onSelect, data, danger, children }: { icon: ReactNode; onSelect: () => void; data: string; danger?: boolean; children: ReactNode }) {
  return (
    <RadixDropdown.Item onSelect={onSelect} data-project-crumb-action={data} className={`${ROW} ${danger ? "text-danger data-[highlighted]:text-danger-soft" : "text-muted data-[highlighted]:text-fg"}`}>
      <span className="flex w-4 shrink-0 justify-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </RadixDropdown.Item>
  )
}
