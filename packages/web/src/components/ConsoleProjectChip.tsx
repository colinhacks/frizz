import * as RadixDropdown from "@radix-ui/react-dropdown-menu"
import { useMemo, type ReactNode } from "react"
import { ArrowUpRight, Check, ChevronDown } from "lucide-react"
import type { ProjectCard } from "@frizz/shared"
import { projectHref } from "../lib/base-path.ts"
import { useConsoleProjectList } from "../lib/consoleProjects.ts"
import { consoleDispatchProject, pickConsoleDispatchProject, useConsoleDispatchPick } from "../lib/consoleDispatchProject.ts"
import { OPAQUE_PORTAL_SURFACE_CLASS } from "../lib/overlaySurface.ts"
import { PHONE_TITLE, PHONE_TITLE_MARK } from "../lib/phoneTitle.ts"
import { ProjectSquare } from "./ProjectRail.tsx"

// THE CONSOLE'S NEW-THREAD TARGET: which project a thread started on the Console runs in, and the chip
// that says so. One hook for every surface that starts a thread there — the sidebar's prompt box
// (ConsoleSidebar.tsx), ⌘K's "New thread" dialog and the phone's new-thread page (NewThreadModal.tsx) —
// so they share one remembered choice (lib/consoleDispatchProject.ts), and the prompt boxes one chip. Each wraps its form
// in <ProjectScope project={project.slug}>: the dispatch, the model lists, the agent-settings gear and
// an attachment's upload all go to that project.
//
// IN A PROMPT BOX THE CHIP IS INLINE, the first thing on the text's first line, and the placeholder and the
// prompt follow it on that line (maintainer 2026-11-15: "I kind of was imagining a chip in the upper left, but
// it wouldn't bump [Describe the task] down to a new line. It would kind of be an inline chip"). The composer
// places it and indents the first line by its width (Composer's `lead`). The same day it had stood first in the
// box's bottom row, then on a row of its own above the text in either top corner ("These are all pretty bad");
// from 2026-11-06 it stood just outside the box, in the status row's crumb. Its menu picks that project, and
// each row also opens the project in a new tab.

/** `enabled` false (a project's own page) reads nothing and names no project. `chip` stands inline in a prompt
 *  box. The phone's new-thread page draws no chip: its header's title is the project (PhoneProjectTitle and
 *  PhoneProjectList below), so it takes the list and the pick. */
export function useConsoleDispatchTarget(enabled = true): { project: ProjectCard | undefined; projects: ProjectCard[]; chip: ReactNode } {
  const { projects } = useConsoleProjectList(enabled)
  const project = consoleDispatchProject(projects, useConsoleDispatchPick())
  // Memoized: the form's footer is memoized on it, and a fresh element per keystroke would rebuild it.
  const chip = useMemo(
    () => (project ? <ProjectChip project={project} projects={projects} onPick={pickConsoleDispatchProject} /> : null),
    [project, projects],
  )
  return { project, projects, chip }
}

// In a prompt box the chip is a token on the text's first line, drawn as the composer's own inline tokens are
// (a staged `@` reference: Composer's backdrop pill): a filled rounded box with an inset hairline, at the
// prose's size. It is 22px tall inside the line's 21.125px band, with its 18px square 2px from each edge it
// meets (`pl-[2px]`), a whole-pixel `leading-4` (16px) so Chrome does not snap the baseline a full pixel low
// on fractional `y` positions as `leading-none` (12.5px) did, and a trailing dropdown chevron. A hover changes
// the fill and draws no edge.
const INLINE_CHIP =
  "group inline-flex h-[22px] min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md bg-panel-2 pl-[2px] pr-[3px] text-left text-[12.5px] leading-4 text-fg/85 outline-none ring-1 ring-inset ring-border transition-colors hover:bg-hover-strong hover:text-fg focus-visible:ring-border-strong data-[state=open]:bg-hover-strong data-[state=open]:text-fg"

/** The PROJECT chip: where a task typed in this box will run. Never on a phone, whose new-thread page names the
 *  project in its header instead (PhoneProjectTitle), and whose board draws no prompt box. */
function ProjectChip({ project, projects, onPick }: { project: ProjectCard; projects: ProjectCard[]; onPick: (slug: string) => void }) {
  return (
    <RadixDropdown.Root modal={false}>
      <RadixDropdown.Trigger asChild>
        <button
          type="button"
          aria-label={`Project: ${project.name}`}
          title={`${project.name}: the project a new thread runs in`}
          data-console-project-chip={project.slug}
          className={INLINE_CHIP}
        >
          {/* `shrink-0`: the square sizes itself by inline style, and a truncating name beside it squeezed it to 10px. */}
          <span className="shrink-0">
            <ProjectSquare project={project} size={18} />
          </span>
          {/* Half a pixel up in sans (`leading-4`, 12.5px): puts lowercase names like `frizz` (+0.25px on x-height)
              and mixed-case descenders like `Pullfrog` (0.00px) optically centred in the 22px pill. */}
          <span className="min-w-0 -translate-y-[0.5px] truncate">{project.name}</span>
          {/* Lucide's 12px chevron paints the middle 6px (3px dead space a side); `-ml-[3px]` hands the near
              dead space back so the gap after the name matches the 6px after the square, and `pr-[3px]` on
              the chip leaves 6px of ink clearance to the right border. */}
          <ChevronDown
            aria-hidden
            size={12}
            className="-ml-[3px] shrink-0 text-muted-70 transition-[color,transform] group-hover:text-fg/80 group-data-[state=open]:rotate-180 group-data-[state=open]:text-fg"
          />
        </button>
      </RadixDropdown.Trigger>
      <RadixDropdown.Portal>
        {/* `alignOffset` puts the menu's squares under the chip's: a row's square stands 13px inside the menu
            (its 1px border, 6px of padding and the row's own 6px), and the chip's 2px inside it. The width cap
            gives a long name the room the crumb's menu does (ProjectCrumb.tsx), plus the rail's 36px. The left
            collision margin is the smaller one so that offset survives a box against the window's edge: when
            the chip stood in the status row, in the one-thread pane up to
            1440px, it started 12px in, the menu 5px, and a margin of 8 pushed the menu 3px right of the chip's
            square. */}
        <RadixDropdown.Content
          align="start"
          alignOffset={-11}
          side="bottom"
          sideOffset={5}
          collisionPadding={{ top: 8, right: 8, bottom: 8, left: 4 }}
          className={`${OPAQUE_PORTAL_SURFACE_CLASS} relative flex min-w-[200px] max-w-[316px] overflow-hidden rounded-lg`}
        >
          {/* THE RAIL: the new-tab arrows stand in a strip of their own down the menu's right edge, past one
              hairline from top to bottom (maintainer 2026-11-06, choosing it from fifteen treatments). With the
              arrow at the end of each row and the row's fill running under it, every arrow read as the row's own
              end, as if a click anywhere opened a new tab. The strip sits outside the scroller, so it spans the
              menu however far the list scrolls. */}
          <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-9 border-l border-border bg-[color-mix(in_oklab,var(--color-inset)_35%,transparent)]" />
          {/* `[overflow-y:auto]` and not Tailwind's `overflow-y-auto`, which styles.css gives a stable scrollbar
              gutter: 7px of empty room on the right of a list that rarely scrolls, so its rows stood 14px from the
              right edge and 7px from the left. With the scrollbar hidden too, a long list still scrolls by wheel
              and by the arrow keys, and the arrows stay over the rail. */}
          <RadixDropdown.RadioGroup
            data-scroll-view="one"
            value={project.slug}
            onValueChange={onPick}
            className="scrollbar-none max-h-[min(360px,var(--radix-dropdown-menu-content-available-height))] min-w-0 flex-1 p-1.5 pr-[42px] [overflow-y:auto]"
          >
            {projects.map((p) => (
              // TWO MENU ITEMS ON ONE ROW, so the arrow keys reach the link as they reach the row, and the
              // browser opens the link on its own click, as it does the crumb's "Open on GitHub". Each lights
              // alone. The chosen project is the filled row, with no check: a check at the row's far end stood
              // beside the arrow as a second unrelated mark.
              <div key={p.id} className="group/row flex items-center">
                <RadixDropdown.RadioItem
                  value={p.slug}
                  data-console-project-option={p.slug}
                  className="flex h-[26px] min-w-0 flex-1 cursor-pointer items-center gap-2 rounded pl-1.5 pr-2 text-[12.5px] text-fg outline-none data-[highlighted]:bg-panel-2 data-[state=checked]:bg-panel-2 data-[state=checked]:font-medium"
                >
                  <ProjectSquare project={p} size={16} />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                </RadixDropdown.RadioItem>
                {/* The cell is the rail's width and hangs into it by a negative margin, 6px clear of the row; its
                    lit square is drawn inside it. */}
                <RadixDropdown.Item asChild textValue="">
                  <a
                    href={projectHref(p.slug)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open ${p.name} in a new tab`}
                    title="Open in a new tab"
                    data-console-project-open={p.slug}
                    className="relative z-[1] -mr-[42px] ml-1.5 flex h-[26px] w-9 shrink-0 cursor-pointer items-center justify-center text-muted-70 no-underline outline-none before:absolute before:inset-x-[7px] before:inset-y-[3px] before:rounded before:content-[''] group-hover/row:text-muted data-[highlighted]:text-fg data-[highlighted]:before:bg-hover-strong"
                  >
                    <ArrowUpRight aria-hidden size={14} className="relative" />
                  </a>
                </RadixDropdown.Item>
              </div>
            ))}
          </RadixDropdown.RadioGroup>
        </RadixDropdown.Content>
      </RadixDropdown.Portal>
    </RadixDropdown.Root>
  )
}

// THE PHONE'S NEW-THREAD PAGE NAMES ITS PROJECT IN THE HEADER, as the board's header names its scope: the
// project's square and name on one line, where "New thread" over the project's name in small type stood
// until 2026-11-30. Close and Start already say what the page is, and a second line only repeated what the
// board header and, on All projects, a chip in the tool row both said. The type and the square are the board
// header's (lib/phoneTitle.ts).

/** The header's title on the phone's new-thread page. With `onToggle` (All projects) it opens the project
 *  list; without it (a project's own page, where the thread can only start in that project) it is text.
 *
 *  `subtitle` is a line under the name: the mode a new Claude thread starts in (PhoneNewThreadFacts.tsx
 *  PhonePermissionNote), a fact about the project the line above names, not a repeat of it. The square then
 *  stands beside BOTH lines, centered on them, so it stays on the header's center line with Close and Start and
 *  the two lines start at one edge. The subtitle is its own control, so it is never inside the picker's button. */
export function PhoneProjectTitle({ project, name, open = false, onToggle, subtitle }: { project?: ProjectCard; name: string; open?: boolean; onToggle?: () => void; subtitle?: ReactNode }) {
  const mark = project ? (
    <span className={`flex shrink-0 ${project.stale ? "grayscale" : ""}`}>
      <ProjectSquare project={project} size={PHONE_TITLE_MARK} />
    </span>
  ) : null
  if (subtitle) {
    return (
      <div className="flex min-w-0 max-w-full items-center gap-2.5">
        {mark}
        <div className="flex min-w-0 flex-col items-start">
          {onToggle ? (
            <PhoneProjectTitleButton name={name} open={open} onToggle={onToggle} overMark={mark !== null} />
          ) : (
            <div data-phone-new-thread-title className={PHONE_TITLE}>
              <span className="truncate">{name}</span>
            </div>
          )}
          {subtitle}
        </div>
      </div>
    )
  }
  if (!onToggle) {
    return (
      <div data-phone-new-thread-title className={PHONE_TITLE}>
        {mark}
        <span className="truncate">{name}</span>
      </div>
    )
  }
  return <PhoneProjectTitleButton name={name} open={open} onToggle={onToggle} mark={mark} />
}

function PhoneProjectTitleButton({ name, open, onToggle, mark, overMark = false }: { name: string; open: boolean; onToggle: () => void; mark?: ReactNode; overMark?: boolean }) {
  return (
    <button
      type="button"
      data-phone-new-thread-title
      aria-label={`Project: ${name}`}
      aria-expanded={open}
      aria-controls={PHONE_PROJECT_LIST_ID}
      // THE KEYBOARD STAYS UP: a press that moved focus here would blur the prompt, iOS would drop the
      // keyboard, and the page would reflow under the list as it opened. Start keeps the caret the same way.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onToggle}
      // The hit area runs the header's full height (56px), as the board header's title does. Beside a subtitle the
      // square is outside the button, and the hit area reaches back over it (the square and PHONE_TITLE's gap).
      className={`${PHONE_TITLE} relative rounded text-left outline-none active:opacity-70 before:absolute before:inset-x-0 before:top-1/2 before:h-[56px] before:-translate-y-1/2 ${overMark ? "before:-left-[36px]" : ""}`}
    >
      {mark}
      <span className="flex min-w-0 items-center gap-[3px]">
        <span className="truncate">{name}</span>
        <ChevronDown aria-hidden size={16} strokeWidth={2.4} className={`shrink-0 text-muted ${open ? "rotate-180" : ""}`} />
      </span>
    </button>
  )
}

const PHONE_PROJECT_LIST_ID = "phone-new-thread-projects"

/** The project list under the phone's new-thread header. It is drawn inside the page, over the prompt and
 *  the tool row, and stops `bottom` px short of the page's bottom: the keyboard's inset, which it never takes
 *  down, because nothing in it takes focus. Rows are the model sheet's (MobileModelSheet.tsx): 48px, 15.5px,
 *  a check on the chosen one. A long list scrolls; the scrim under a short one closes it. Escape closes it
 *  through the page's dialog (NewThreadDialog), which Radix hands an Escape only when nothing is open above it. */
export function PhoneProjectList({ project, projects, onPick, onClose, bottom }: { project?: ProjectCard; projects: ProjectCard[]; onPick: (slug: string) => void; onClose: () => void; bottom: number }) {
  return (
    <div data-phone-project-list className="absolute inset-x-0 top-0 z-[2] flex flex-col" style={{ bottom }}>
      <div
        data-scroll-view="one"
        id={PHONE_PROJECT_LIST_ID}
        role="radiogroup"
        aria-label="Project"
        className="min-h-0 shrink overflow-y-auto overscroll-contain border-b border-border-strong bg-bg scrollbar-none"
      >
        {projects.map((p) => {
          const checked = p.slug === project?.slug
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={checked}
              data-console-project-option={p.slug}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onPick(p.slug)
                onClose()
              }}
              className={`flex min-h-[48px] w-full items-center gap-3 px-[18px] text-left text-[15.5px] text-fg active:bg-hover ${checked ? "font-semibold" : ""}`}
            >
              <span className={`flex shrink-0 ${p.stale ? "grayscale" : ""}`}>
                <ProjectSquare project={p} size={20} />
              </span>
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {/* Half a pixel down: `items-center` left the check's ink 0.5px above the name's cap band at a
                  real 3x and 0.25px at 2x; with it, 0 and 0.25px low (sans, 15.5px, 2026-11-30). */}
              {checked && <Check aria-hidden size={18} strokeWidth={2.6} className="shrink-0 translate-y-[0.5px]" />}
            </button>
          )
        })}
      </div>
      <button
        type="button"
        aria-label="Close the project list"
        tabIndex={-1}
        data-phone-project-list-scrim
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClose}
        className="min-h-0 flex-1 bg-scrim-30"
      />
    </div>
  )
}
