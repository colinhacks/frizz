import { ArrowUpRight, House, Settings as SettingsIcon } from "lucide-react"
import { Link } from "react-router"
import { store } from "../store.ts"
import { useBoard } from "../hooks.ts"
import { STATUS_ROW_ACTION, STATUS_ROW_ICON } from "../lib/statusRow.ts"
import { CONSOLE_LABEL, projectSlug } from "../lib/base-path.ts"
import { projectIdentity } from "./Sidebar.tsx"
import { projectDisplayName } from "../lib/projectName.ts"
import { keptProjectCard } from "../lib/projectCardKept.ts"
import { RestartFrizzButton } from "./RestartFrizzButton.tsx"
import { RuntimeDownloadChips } from "./RuntimeDownloadChips.tsx"
import { ProjectCrumb } from "./ProjectCrumb.tsx"
import { PROJECTS_HREF } from "../lib/homeView.ts"
import { GitPushChip } from "./GitPush.tsx"
import { GithubTrigger } from "./GithubTrigger.tsx"
import { useProjectRailShowing } from "../lib/projectRail.ts"
import { shortcutHint } from "../lib/shortcuts.ts"
import { useShortcutContext } from "../lib/shortcutContext.ts"

// THE STATUS ROW — one loose line along the TOP OF THE PROMPT BOX: where you are at the left, the
// controls at the right.
//
//   ⌂ / frizz ▾                                                             ↻  GitHub  ⚙
//
// It rides the dispatch composer wherever that composer is: the sidebar's own top on a normal board,
// the Console's sidebar, and the centered first-task box on a brand-new project (FirstTaskView), which
// hides the sidebar entirely. Anywhere you can start a thread, this is above it.
//
// IT IS LOOSE, NOT A CHIP. Until 2026-08-19 this was a FIXED bar pinned to the page's upper-left
// corner with its own fill, hairline and shadow — a screen's width away from the column it described.
// In the column there is nothing to pass behind it, so the surface is gone: no fill, no border, no
// shadow, no z-index. Its two ends land on the composer's own border, which is what makes a borderless
// strip read as belonging to the box below it.
//
// A BREADCRUMB LEADS, THE ICONS ARE RIGHT-JUSTIFIED (maintainer 2026-10-26: "drop the owner/repo … instead
// make it <homeicon> / <breadcrumb dropdown> then right-justify the icons … settings icon should be far
// right"). Until then the row ran home │ settings · reload │ quota chips at the left and the owner/repo,
// a link to the repo, alone at the right. Now the left end says where you are — the way out, a slash,
// and this project as a dropdown that switches to any other (ProjectCrumb.tsx, which also carries the
// repo link the right end used to be) — and the right end is the row's controls: reload, the GitHub
// picker's door (GithubTrigger.tsx), and settings last, in the corner.
//
// WHILE THE PROJECT RAIL SHOWS, THE RAIL HOLDS NAVIGATION AND THE ROW SAYS WHERE YOU ARE (2026-11-30):
//
//   frizz ↗                                                                          GitHub
//
// The gear and reload moved to the rail's foot (ProjectRail.tsx RailFoot), because this row rides a column
// that centers and resizes with the window and the pane, so a gear at its right end was never in the same
// place twice. The crumb stopped being a switcher: the rail beside it is one, every project a click away,
// and two switchers a few hundred px apart said the same thing twice with no reason to pick either. So the
// left end is the project's NAME, plain, which still says where the prompt box below sends a thread, and
// on a github.com origin it is the link to the repo that used to be the crumb menu's last row (RailCrumb).
// The house and its slash went too: the rail's own house stands at the top of the same column. On the
// Console the left end reads "All projects", the page the rail's house does not mark, so the row keeps
// its height on both pages and the prompt box does not jump when the rail is turned on.
//
// WHERE THE RAIL DOES NOT SHOW — turned off, under 800px, a phone — nothing above changes:
// the house, the crumb as a switcher, reload and the gear all stay here, so navigation is never gone.
// lib/projectRail.ts useProjectRailShowing is the one answer both the rail and this row read.
//
// NOTHING HERE DEPENDS ON THE SELECTED MODEL. The usage gauge and the MCP plug rode this row until 2026-11-06,
// when they moved beside the model chip they answer to (AgentMarks.tsx).
//
// No dividers. The row had two while one run of icons held both the door out and the in-app buttons;
// the slash is the breadcrumb's own separator, and the space between the two ends is the other.
//
// THE 272px SIDEBAR IS THE BINDING WIDTH, not the viewport. The row lives in a column that floors at
// 272px in the tablet band, so the crumb is the one thing that gives way (min-w-0, truncating its name)
// and every icon is shrink-0, always reachable. Any NEW mark added here has to be re-checked at 272px.
//
// THE GAP IS 12px OF INK, not 12px of box — the same law lib/iconRhythm.ts states for the thread
// footer. Each mark wears a different amount of dead space inside its own layout box, so a uniform
// `gap-2` drew six different distances on this row once (measured 2026-08-14, `scripts/ink-gaps.mjs
// --pad=0`, 8.00px to 20.00px). The fix is per-mark, not per-gap: STATUS_ROW_ACTION collapses each icon
// square onto its glyph's ink, and then one `gap-3` is the whole rhythm of the right end. Readings for
// the current row are in StatusRow.test.ts.
//
// THE BREADCRUMB'S GAP IS SET BY ITS HOVER SURFACES, not by its ink. The house's square and the crumb's
// pill each paint 6px past their ink, so at `gap-1.5` both lit surfaces ran edge to edge into the slash
// (measured 0px) and the open menu's pill looked jammed against it (maintainer 2026-10-26: "i dont love
// this spacing. UIs are conflicting here"). `gap-2.5` leaves 4px between the slash and either surface
// when lit, and 10px of ink a side at rest: the slash stands centred between the house and the name.

// THE CONSOLE'S ROW IS THE HOUSE AND THE ICONS, with no crumb: the project chip that says where the prompt
// goes stands inside the prompt box, in its top-right corner (maintainer 2026-11-15: "the project dropdown
// in the 'All projects' view needs to be inside the sidebar prompt box … actually top right";
// ConsoleProjectChip.tsx). The row read
// `⌂ / All projects ▾` until 2026-10-29, a second project menu over the chip that then rode inside the
// prompt box, and then the house alone (maintainer 2026-11-01: "keep the home icon!"). From 2026-11-06 the
// chip stood here, alone and then after the house as `⌂ / ▣ acme ▾`, until it went back into the box.

/**
 * Takes nothing beyond the Console's flag, and reads its live values itself. Its call sites are leaves of
 * very different trees — the sidebar column and the fresh-project centered box — and the second one
 * (FirstTaskView) subscribes to no store state of its own. valtio's useSnapshot tracks the properties
 * actually READ, so this re-renders on a board change and on nothing else.
 *
 * `railShown` overrides the live answer, for a static render (StatusRow.test.ts) and the fixture, which
 * have no window to measure. The app never passes it.
 */
export function StatusRow({ onConsole = false, railShown }: { onConsole?: boolean; railShown?: boolean } = {}) {
  const live = useProjectRailShowing()
  const rail = railShown ?? live
  const settingsKey = shortcutHint("settings", useShortcutContext())
  return (
    <div
      data-status-row
      data-rail-shown={rail || undefined}
      // `mb-2.5` is the only thing holding the row off the prompt box, and the row carries no padding
      // of its own: it is flush with the composer's border on both sides, so the column reads as one
      // block rather than a strip parked above a box.
      //
      // `h-6` holds the row at its icons' 24px when the rail has taken them and the left end is a line of
      // text: without it the row shrank by 6px and the prompt box below moved with the setting.
      className="mb-2.5 flex h-6 min-w-0 items-center gap-3 text-[12px]"
    >
      {rail ? <RailCrumb onConsole={onConsole} /> : onConsole ? <HomeLink /> : <Breadcrumb />}
      {/* THE ICONS, right-justified, with settings in the corner. Each is shrink-0, so the crumb gives way
          before any of them does. */}
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {/* Greyed when there is no update to install; null only before a supervisor has answered, when
            the gap collapses and the row stays even. */}
        {/* A runtime the board opened without ("Open Frizz now"), still downloading: nothing otherwise. */}
        <RuntimeDownloadChips />
        {/* At the rail's foot while the rail shows (ProjectRail.tsx RailFoot): never in both places. */}
        {!rail && <RestartFrizzButton />}
        {/* Not on the Console: the picker it opens is one project's, mounted by that project's page. */}
        {/* Only while a checkout has commits its branch's push destination lacks (GitPush.tsx): this project's,
            or on All projects, every project's at once. */}
        <GitPushChip />
        {!onConsole && <GithubTrigger />}
        {!rail && (
          <button
            type="button"
            aria-label="Settings"
            // ⌘, in an app window (lib/shortcuts.ts); a title, as the row's other icons carry theirs.
            title={settingsKey ? `Settings ${settingsKey}` : "Settings"}
            className={STATUS_ROW_ACTION}
            onClick={() => (store.showSettings = true)}
          >
            <SettingsIcon size={STATUS_ROW_ICON} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  )
}

/** The project's name, read off the board (lib/projectName.ts). Null until one arrives. */
function useProjectName(): { name: string | null; identity: ReturnType<typeof projectIdentity> } {
  const board = useBoard()
  // A missing board is not evidence that this project is named "frizz". Keep the crumb neutral until a
  // board keyframe supplies an actual name; reconnects retain their adopted board.
  const identity = projectIdentity(board)
  // The project's own name, never owner/repo, which names the repository (the rail crumb's link and the
  // crumb menu's last row). The crumb's menu puts the list's card over it once that answers (ProjectCrumb).
  // Before the first keyframe, the name this device last read for the address's project
  // (lib/projectCardKept.ts), so a reload names it in its first frame rather than after a skeleton; the
  // phone's header does the same. The board's own takes over the moment it lands.
  const name = board ? projectDisplayName(undefined, board) : (keptProjectCard(projectSlug())?.name ?? null)
  return { name, identity }
}

/**
 * The row's left end while the rail shows: where the prompt box sends a thread, as words, not a control.
 *
 * On a github.com origin the name is the way to the repo, which was the last row of the crumb's menu: the
 * menu is gone here, and the name is where that link reads least surprising — the project, opening its
 * own repository. The arrow says so: muted at rest, as the GitHub picker's repo link wears it
 * (GithubPickerModal.tsx RepoLink), and the underline comes with the pointer. With no github.com origin
 * there is nowhere honest to send it (a GitLab owner/repo has a label but no `githubRepo`), so the name is
 * plain text and takes no pointer at all.
 *
 * The name keeps the crumb's weight and tone, so turning the rail on swaps the chevron for an arrow and
 * nothing else about how the project is named.
 */
function RailCrumb({ onConsole }: { onConsole: boolean }) {
  const board = useBoard()
  const { name, identity } = useProjectName()
  // Host-STRICT, as Breadcrumb's: only a github.com origin is a right destination for a link to github.com.
  // The card's carries the same rule (ProjectCard.githubRepo), so the kept one draws the arrow from the first
  // frame with the kept name, instead of adding it beside the name when the board lands.
  const githubRepo = board ? (board.githubRepo ?? null) : (keptProjectCard(projectSlug())?.githubRepo ?? null)
  if (onConsole) {
    return <span data-rail-crumb="" className="min-w-0 truncate font-semibold text-fg/90">{CONSOLE_LABEL}</span>
  }
  return (
    <span
      data-rail-crumb=""
      className="flex min-w-0 items-center"
      data-project-identity-state={identity.state}
      aria-busy={identity.state === "loading" || undefined}
    >
      {name === null ? (
        <span className="identity-placeholder w-24" aria-hidden="true" />
      ) : githubRepo ? (
        // `items-baseline` so the arrow can stand on the name's cap band: `self-baseline` and the
        // browser-computed `0.5em - 0.5cap` put a symmetric 1em glyph's ink there in any font (STATUS_ROW_CRUMB_CHEVRON
        // does the same). The arrow paints 10 of its 24 units, centered, so `-mx-[0.29em]` collapses its box onto
        // its ink and the `gap-1` is 4px of INK between the name and the arrow — RepoLink's numbers.
        <a
          href={`https://github.com/${githubRepo}`}
          target="_blank"
          rel="noopener noreferrer"
          title={`Open ${githubRepo} on GitHub`}
          aria-label={`${name}: open ${githubRepo} on GitHub`}
          data-rail-crumb-github=""
          className="group flex min-w-0 items-baseline gap-1 rounded-sm font-semibold text-fg/90 no-underline outline-none transition-colors hover:text-fg focus-visible:text-fg focus-visible:ring-1 focus-visible:ring-border-strong"
        >
          <span className="min-w-0 truncate underline-offset-2 group-hover:underline group-focus-visible:underline">{name}</span>
          <ArrowUpRight aria-hidden="true" className="-mx-[0.29em] size-[1em] shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)] text-muted-70 transition-colors group-hover:text-fg group-focus-visible:text-fg" />
        </a>
      ) : (
        <span className="min-w-0 truncate font-semibold text-fg/90">{name}</span>
      )}
    </span>
  )
}

/** The way out and this project, as a dropdown: a project board's alone (above). */
function Breadcrumb() {
  const board = useBoard()
  const { name, identity } = useProjectName()
  // Host-STRICT: the board carries `githubRepo` only when the origin remote is github.com (see
  // BoardSnapshot), which is exactly the case where a link to github.com is a right destination. The
  // display label alone cannot decide this — a GitLab origin yields an owner/repo there too.
  const githubRepo = board?.githubRepo ?? null
  // The launching project is served unprefixed, so its path names no slug; the board carries it.
  const currentSlug = board?.projectSlug ?? projectSlug()

  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2.5">
      <HomeLink />
      <span aria-hidden="true" className="shrink-0 select-none text-muted-45">/</span>
      <span
        className="flex min-w-0 items-center"
        data-project-identity-state={identity.state}
        aria-busy={identity.state === "loading" || undefined}
      >
        {name ? (
          <ProjectCrumb name={name} currentSlug={currentSlug} githubRepo={githubRepo} />
        ) : (
          // Only before the first board keyframe, or on a keyframe with nothing nameable in it. A repo
          // with no git remote is NOT this case — it has a name (its directory) and shows it.
          <span className="identity-placeholder w-24" aria-hidden="true" />
        )}
      </span>
    </nav>
  )
}

/**
 * THE DOOR OUT, and the breadcrumb's root — on the Console, the whole of the row's left end. A 24px target like the icons at the other end, trimmed onto its ink by STATUS_ROW_ACTION's own `-mx-1.5` alone: the
 * house's ink then starts on the composer's outer border edge, as the gear's ends on it at the row's other
 * end (both measured 2026-10-26, 0px). It carried an extra `-ml-px` until then, which did not ADD to the
 * trim but REPLACED it — `margin-left` outranks `margin-inline` in the stylesheet — and left the house 5px
 * inside the border while the owner/repo at the other end ran flush.
 *
 * A ROUTER Link, like the rail's identical door at ProjectRail.tsx. It was a raw `<a href="/">` from
 * 2026-08-19 until 2026-09-04, which hard-loaded the document: measured at 116-411ms with a 0.15 CLS, and
 * it threw away the app socket and the whole query cache on the way out. It goes to the grid even while
 * the Console is the kept home (lib/homeView.ts): PROJECTS_HREF, not `/`, which would forward straight
 * back to the Console. Labelled "Projects", as the rail's is: "All projects" names the Console now
 * (ProjectGrid.tsx AllProjectsTile).
 */
function HomeLink() {
  return (
    <Link to={PROJECTS_HREF} title="Projects" aria-label="Projects" className={STATUS_ROW_ACTION}>
      <House size={STATUS_ROW_ICON} aria-hidden="true" />
    </Link>
  )
}
