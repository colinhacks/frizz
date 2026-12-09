import * as RadixDropdown from "@radix-ui/react-dropdown-menu"
import { ArrowUpRight, Check } from "lucide-react"
import { useState, type MouseEvent, type ReactElement } from "react"
import { Link } from "react-router"
import type { ProjectCard, ProjectRailCounts } from "@frizz/shared"
import { CONSOLE_LABEL, CONSOLE_PATH, projectHref } from "../lib/base-path.ts"
import { OPAQUE_PORTAL_SURFACE_CLASS } from "../lib/overlaySurface.ts"
import { followInApp } from "./AppLink.tsx"
import { AllProjectsFolder } from "./MobileProjectRows.tsx"
import { ProjectSquare } from "./ProjectRail.tsx"
import { githubAction } from "./ProjectActions.tsx"

// THE PROJECT MENU: one menu for the app's two project dropdowns, the breadcrumb's crumb on a project page
// (ProjectCrumb.tsx), which switches to another project, and the Console's prompt-box chip
// (ConsoleProjectChip.tsx), which picks the project a new thread runs in. They were two components that
// looked nothing alike until 2026-12-08: the crumb's had a check and All projects pinned above a short band of
// its own, the chip's a filled row and a column of new-tab arrows down its right edge (maintainer: "They should
// be identical. We don't need to pin all projects at the top. It can scroll along with everything else."). He
// chose the crumb's look for both from a mockup sheet (project-menu-mockup-fixture.tsx).
//
//   ▣ All projects          a project page only, the first row, and it scrolls away with the list
//   ─────────────
//   ▣ frizz              ✓  the project in view, or the one a new thread runs in
//   ▣ nub
//   ▣ zod…                  the list ends on half a row, so the cut says it scrolls
//   ─────────────
//   ↗ Open owner/repo on GitHub   a project page with a GitHub origin: below the list, always in view
//
// EVERY ROW IS A REAL LINK to its project, so hovering one shows the address and ⌘-click, middle-click and
// "Open link in new tab" open it. On the crumb a plain click goes there. On the chip a plain click PICKS the
// project and goes nowhere, and every other gesture is the browser's: the arrow column the chip had for a new tab
// is gone, and a modified click must never also pick, or the next thread runs where nobody meant. So the chip's
// radio group takes no `onValueChange` (Radix calls it on every select, a ⌘-click's included), and the row's own
// click handler picks, through `followInApp`.
//
// The menu closes itself after a plain click. Radix closes a menu from its item's select, which it skips when
// the click is already default-prevented, and a link taken in place is: React Router's Link and `followInApp`
// both prevent the browser's own navigation first, and Slot runs the child's handler before Radix's.

/** One row, the crumb's since 2026-10-26: 26px, a 16px square, 12.5px type. Its tone is each row's own. */
const ROW =
  "flex h-[26px] cursor-pointer items-center gap-2 rounded px-1.5 text-[12.5px] outline-none no-underline data-[highlighted]:bg-panel-2"
const RULE = "-mx-1.5 my-1.5 h-px bg-border"
/** The list's height, ending on half a row: 6px of padding, All projects and its rule when it leads, 12.5 projects. */
const listCap = (allProjects: boolean) => 6 + (allProjects ? 26 + 13 : 0) + 26 * 12.5

export function ProjectMenu({
  children,
  projects,
  current,
  allProjects,
  githubRepo,
  onPick,
  loading = false,
  alignOffset = 0,
  sideOffset = 6,
  collisionPadding = 8,
  label,
}: {
  /** The trigger, a button. */
  children: ReactElement
  projects: readonly ProjectCard[]
  /** The checked project: the one in view, or the one a new thread runs in. */
  current: string | undefined
  /** The Console's row at the head of the list, on a project page with more than one project. */
  allProjects?: { projects: readonly ProjectCard[]; counts: Record<string, ProjectRailCounts> | undefined }
  /** owner/repo when the origin is github.com: the row below the list. */
  githubRepo?: string | null
  /** Picks instead of going: the Console's chip. Without it a row goes to its project. */
  onPick?: (slug: string) => void
  /** The list has not answered yet. */
  loading?: boolean
  alignOffset?: number
  sideOffset?: number
  collisionPadding?: RadixDropdown.DropdownMenuContentProps["collisionPadding"]
  /** The menu's accessible name. */
  label: string
}) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const github = githubRepo ? githubAction(githubRepo) : null
  const rows = projects.map((project) => {
    const checked = project.slug === current
    const inner = (
      <>
        <ProjectSquare project={project} size={16} />
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
        <Check aria-hidden="true" size={13} className={checked ? "shrink-0 text-fg/70" : "invisible shrink-0"} />
      </>
    )
    if (onPick) {
      return (
        <RadixDropdown.RadioItem key={project.id} value={project.slug} asChild>
          <a
            href={projectHref(project.slug)}
            data-project-menu-option={project.slug}
            className={`${ROW} text-fg`}
            onClick={(event: MouseEvent<HTMLAnchorElement>) =>
              followInApp(event, () => {
                onPick(project.slug)
                close()
              })
            }
          >
            {inner}
          </a>
        </RadixDropdown.RadioItem>
      )
    }
    return (
      <RadixDropdown.Item key={project.id} asChild>
        <Link to={projectHref(project.slug)} data-project-menu-option={project.slug} aria-current={checked ? "page" : undefined} onClick={close} className={`${ROW} text-fg`}>
          {inner}
        </Link>
      </RadixDropdown.Item>
    )
  })
  return (
    <RadixDropdown.Root modal={false} open={open} onOpenChange={setOpen}>
      <RadixDropdown.Trigger asChild>{children}</RadixDropdown.Trigger>
      <RadixDropdown.Portal>
        <RadixDropdown.Content
          align="start"
          side="bottom"
          alignOffset={alignOffset}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding}
          aria-label={label}
          data-project-menu=""
          // One width on both pages, so the two read as one menu; the GitHub row's words are the widest it holds.
          className={`${OPAQUE_PORTAL_SURFACE_CLASS} flex max-h-[var(--radix-dropdown-menu-content-available-height)] w-[272px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-lg`}
        >
          {/* `[overflow-y:auto]`, not `overflow-auto`: styles.css reserves a 7px scrollbar gutter on the latter,
              which left the rows 7px further from the right edge than the left. */}
          <div
            ref={showCurrent}
            data-project-menu-list=""
            data-scroll-view="one"
            className="relative min-h-0 shrink scrollbar-none p-1.5 [overflow-y:auto]"
            style={{ maxHeight: listCap(allProjects !== undefined) }}
          >
            {allProjects && (
              <>
                <RadixDropdown.Item asChild>
                  <Link to={CONSOLE_PATH} data-project-menu-console="" onClick={close} className={`${ROW} text-fg`}>
                    <AllProjectsFolder projects={allProjects.projects} counts={allProjects.counts} size={16} />
                    <span className="min-w-0 flex-1 truncate">{CONSOLE_LABEL}</span>
                  </Link>
                </RadixDropdown.Item>
                <RadixDropdown.Separator className={RULE} />
              </>
            )}
            {onPick ? <RadixDropdown.RadioGroup value={current}>{rows}</RadixDropdown.RadioGroup> : rows}
            {projects.length === 0 && <div className="px-1.5 py-1 text-[12px] text-muted-60">{loading ? "Loading projects…" : "No projects"}</div>}
          </div>
          {github && (
            <div className="shrink-0 border-t border-border p-1.5">
              <RadixDropdown.Item asChild>
                <a href={github.href} target="_blank" rel="noopener noreferrer" data-project-menu-github="" className={`${ROW} text-muted data-[highlighted]:text-fg`}>
                  {/* Lifted 0.2px onto the label's cap band: beside 12.5px sans this 14px arrow read +0.42px low
                      (2026-11-30). Its 16px column puts the words under the project names. */}
                  <span className="flex w-4 shrink-0 -translate-y-[0.2px] justify-center">
                    <ArrowUpRight aria-hidden="true" size={14} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    Open <span className="font-mono-keep">{githubRepo}</span> on GitHub
                  </span>
                </a>
              </RadixDropdown.Item>
            </div>
          )}
        </RadixDropdown.Content>
      </RadixDropdown.Portal>
    </RadixDropdown.Root>
  )
}

/** The list opens at its top, and scrolls only when the checked project is below its fold, then to its middle. */
function showCurrent(list: HTMLDivElement | null) {
  const row = list?.querySelector<HTMLElement>('[aria-current="page"], [aria-checked="true"]')
  if (!list || !row) return
  if (row.offsetTop + row.offsetHeight <= list.clientHeight) return
  list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2
}
