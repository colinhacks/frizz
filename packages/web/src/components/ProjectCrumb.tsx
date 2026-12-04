import * as RadixDropdown from "@radix-ui/react-dropdown-menu"
import { Check, ChevronDown } from "lucide-react"
import { Fragment, type ReactNode } from "react"
import { Link } from "react-router"
import type { ProjectCard } from "@frizz/shared"
import { hasAllProjects } from "../lib/allProjects.ts"
import { CONSOLE_LABEL, CONSOLE_PATH, projectHref } from "../lib/base-path.ts"
import { OPAQUE_PORTAL_SURFACE_CLASS } from "../lib/overlaySurface.ts"
import { useProjectCounts, useProjectsList } from "../lib/projectsQueries.ts"
import { STATUS_ROW_CRUMB, STATUS_ROW_CRUMB_CHEVRON } from "../lib/statusRow.ts"
import { AllProjectsFolder } from "./MobileProjectRows.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"
import { ActionStatus, githubAction, startsGroup, useCurrentProject, useProjectActions, type ProjectAction, type ProjectActions } from "./ProjectActions.tsx"

// THE BREADCRUMB'S LAST CRUMB — `<home> / <this>` at the head of the status row above the prompt box: the
// page you are on, as a dropdown that switches to any other project (maintainer 2026-10-26: "instead make
// it <homeicon> / <breadcrumb dropdown>"). It replaced the owner/repo link that stood at the row's right
// end, so the way to the repo moved INTO this menu, as its last item.
//
// The project is named as the grid and the rail name it — the registry's name, which the operator can
// change — rather than by owner/repo: the crumb is the checked row of its own menu, and a crumb reading
// "colinhacks/frizz" over a menu that lists "frizz" would be two names for one place. Until the list
// answers it falls back to the name the board carries.
//
// Its last group acts on that project (ProjectActions.tsx) since 2026-11-30, when those left the home grid's
// tile menu: clicking the name of the place you are in and finding what can be done to it is where Slack and
// Linear keep a workspace's own settings. Since 2026-12-05 that group is the way out to the repo, Schedules…
// and one Project settings…, which opens the panel with the icon, the name and Remove: the group had grown a
// row per setting, and with six projects the switcher pushed most of it under the menu's cap.
//
// THE SWITCHER SCROLLS IN A BAND OF ITS OWN, six and a half rows tall, so the rows under it are always in
// view however many projects there are (2026-12-05: at six projects, four of the six rows then under it,
// Remove included, sat below the cap with nothing to say the menu scrolled). The half row is the cue that it
// scrolls, and it opens scrolled to the project in view.
//
// EVERY ROW IS A REAL LINK, as the rail's squares are, so hovering one shows its address and ⌘-click,
// middle-click and "Open link in new tab" all work. (A rail square's right-click opens the project's own
// menu instead, which starts with those two rows: ProjectRail.tsx.) A project whose directory is gone is
// left out: the grid is where one of those is reopened or forgotten, and a switch into it would land on
// nothing.
//
// The menu is the Console project chip's (ConsoleProjectChip.tsx) — the same surface and row — so the app's
// two project menus read as one control. They are never on one screen: the Console's status row draws the
// chip in this crumb's place (StatusRow.tsx). The chip marks its project with a filled row because its rows
// carry a new-tab arrow beside them, which a check stood next to as a second mark; this menu has no such
// arrow, and keeps the check.

/** One menu row: the chip's own row, so the two project menus match. The tone is each row's own. */
const ROW =
  "flex h-[26px] cursor-pointer items-center gap-2 rounded px-1.5 text-[12.5px] outline-none no-underline data-[highlighted]:bg-panel-2"

export function ProjectCrumb(props: Parameters<typeof CrumbMenu>[0]) {
  // The menu's last group acts on the project in view (ProjectActions.tsx): its repo and its settings.
  // Only where one is in view (useCurrentProject) and this session may change it (useProjectActions), so
  // the hook that needs a project is behind a component that has one.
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
function WithProjectActions({ project, home, children }: { project: ProjectCard; home: string | undefined; children: (actions: ProjectActions | undefined) => ReactNode }) {
  const actions = useProjectActions(project, home) ?? undefined
  return (
    <>
      {children(actions)}
      {actions?.host}
    </>
  )
}

function CrumbMenu({
  name,
  currentSlug,
  githubRepo,
  actions,
}: {
  /** What the crumb reads before the project list answers. */
  name: string
  /** The project this page shows, checked in the menu. */
  currentSlug: string | undefined
  /** owner/repo when the origin is github.com: the menu's way out to the repo. */
  githubRepo: string | null
  /** What can be done to the project in view: the menu's last group. */
  actions?: ProjectActions
}) {
  const list = useProjectsList()
  const counts = useProjectCounts()
  const projects = (list.data ?? []).filter((project) => !project.stale)
  const current = currentSlug ? list.data?.find((project) => project.slug === currentSlug) : undefined
  const label = current?.name ?? name
  // What can be done to the project in view, grouped (ProjectActions.tsx). A session that may not change
  // projects still has the way out to the repo, the one row that changes nothing.
  const items: readonly ProjectAction[] = actions?.items ?? (githubRepo ? [githubAction(githubRepo)] : [])
  return (
    <RadixDropdown.Root modal={false} onOpenChange={(open) => { if (open) actions?.warm() }}>
      <RadixDropdown.Trigger asChild>
        {/* THE SAME HOVER SURFACE AS THE HOUSE beside it (STATUS_ROW_ACTION): 24px tall, `rounded-md`,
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
          data-scroll-view="one"
          align="start"
          side="bottom"
          sideOffset={6}
          collisionPadding={8}
          data-project-crumb-menu=""
          // `[overflow-y:auto]`, not `overflow-auto`: styles.css reserves a 7px scrollbar gutter on the latter,
          // which left the rows 7px further from the right edge than the left. ConsoleProjectChip.tsx has the same.
          className={`${OPAQUE_PORTAL_SURFACE_CLASS} max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-[200px] max-w-[280px] scrollbar-none rounded-lg p-1.5 [overflow-y:auto]`}
        >
          {/* The way to the Console from a board with no rail: the grid's All projects tile, and the rail's
              square, as this menu's first row (ProjectRail.tsx RailAllProjects). Never checked, since the
              Console draws no crumb. */}
          {hasAllProjects(list.data) && (
            <>
              <RadixDropdown.Item asChild>
                <Link to={CONSOLE_PATH} data-project-crumb-console="" className={`${ROW} text-fg`}>
                  <AllProjectsFolder projects={list.data ?? []} counts={counts.data} size={16} />
                  <span className="min-w-0 flex-1 truncate">{CONSOLE_LABEL}</span>
                </Link>
              </RadixDropdown.Item>
              <RadixDropdown.Separator className="-mx-1.5 my-1.5 h-px bg-border" />
            </>
          )}
          <div ref={showCurrent} data-project-crumb-projects="" data-scroll-view="one" className="relative max-h-[169px] scrollbar-none [overflow-y:auto]">
            {projects.map((project) => (
              <RadixDropdown.Item key={project.id} asChild>
                <Link to={projectHref(project.slug)} data-project-crumb-option={project.slug} aria-current={project.slug === currentSlug ? "page" : undefined} className={`${ROW} text-fg`}>
                  <ProjectSquare project={project} size={16} />
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  <Check aria-hidden="true" size={13} className={project.slug === currentSlug ? "shrink-0 text-fg/70" : "invisible shrink-0"} />
                </Link>
              </RadixDropdown.Item>
            ))}
          </div>
          {projects.length === 0 && (
            <div className="px-1.5 py-1 text-[12px] text-muted-60">{list.isLoading ? "Loading projects…" : "No projects"}</div>
          )}
          {items.length > 0 && (
            <>
              <RadixDropdown.Separator className="-mx-1.5 my-1.5 h-px bg-border" />
              {items.map((item, index) => (
                <Fragment key={item.key}>
                  {startsGroup(items, index) ? <RadixDropdown.Separator className="-mx-1.5 my-1.5 h-px bg-border" /> : null}
                  <ActionRow item={item} />
                </Fragment>
              ))}
            </>
          )}
        </RadixDropdown.Content>
      </RadixDropdown.Portal>
    </RadixDropdown.Root>
  )
}

/** The switcher's band, opened scrolled so the project in view sits in its middle when the band scrolls. */
function showCurrent(band: HTMLDivElement | null) {
  const row = band?.querySelector<HTMLElement>('[aria-current="page"]')
  if (!band || !row || band.scrollHeight <= band.clientHeight) return
  band.scrollTop = row.offsetTop - (band.clientHeight - row.offsetHeight) / 2
}

/**
 * A row of the project's group: its glyph in the squares' 16px column, so its words start under the project
 * names. A way out (Open on GitHub) is a real link, so hovering it shows the address and it opens in a tab.
 */
function ActionRow({ item }: { item: ProjectAction }) {
  // Lifted 0.2px onto the label's cap band. Beside 12.5px sans, these 14px glyphs read +0.42px low (Pencil,
  // Trash2, RotateCcw) and 0 (ImagePlus), dark and light, 2026-11-30: one lift puts all four within 0.25px.
  const glyph = <span className="flex w-4 shrink-0 -translate-y-[0.2px] justify-center"><item.icon aria-hidden="true" size={14} /></span>
  if (item.href) {
    return (
      <RadixDropdown.Item asChild>
        <a href={item.href} target="_blank" rel="noopener noreferrer" data-project-crumb-github={item.key === "github" ? "" : undefined} className={`${ROW} text-muted data-[highlighted]:text-fg`}>
          {glyph}
          <span className="min-w-0 flex-1 truncate">
            {item.key === "github" && item.detail ? <>Open <span className="font-mono-keep">{item.detail}</span> on GitHub</> : item.label}
          </span>
        </a>
      </RadixDropdown.Item>
    )
  }
  return (
    <RadixDropdown.Item onSelect={item.run} data-project-crumb-action={item.key} className={`${ROW} text-muted data-[highlighted]:text-fg`}>
      {glyph}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.status === undefined ? null : <ActionStatus item={item} />}
    </RadixDropdown.Item>
  )
}
