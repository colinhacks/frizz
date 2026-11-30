import { LayoutGrid, Settings as SettingsIcon } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router"
import { store } from "../store.ts"
import { useBoard } from "../hooks.ts"
import { STATUS_ROW_ACTION, STATUS_ROW_ICON } from "../lib/statusRow.ts"
import { CONSOLE_PATH, projectSlug } from "../lib/base-path.ts"
import { rpc } from "../api/rpc.ts"
import { hasAllProjects } from "../lib/homeScope.ts"
import { projectIdentity } from "./Sidebar.tsx"
import { RestartFrizzButton } from "./RestartFrizzButton.tsx"
import { RuntimeDownloadChips } from "./RuntimeDownloadChips.tsx"
import { ProjectCrumb } from "./ProjectCrumb.tsx"
import { GithubTrigger } from "./GithubTrigger.tsx"

// THE STATUS ROW — one loose line along the TOP OF THE PROMPT BOX: where you are at the left, the
// controls at the right.
//
//   ⊞ / frizz ▾                                                             ↻  GitHub  ⚙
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
// picker's door (GithubTrigger.tsx), and settings last, in the corner. The way out was a house to the home
// grid until 2026-11-30, and is All projects (⊞) since the grid went; on the Console, which IS All
// projects, the left end is the dropdown alone, reading "All projects" (Breadcrumb).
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
 */
export function StatusRow({ onConsole = false }: { onConsole?: boolean } = {}) {
  return (
    <div
      data-status-row
      // `mb-2.5` is the only thing holding the row off the prompt box, and the row carries no padding
      // of its own: it is flush with the composer's border on both sides, so the column reads as one
      // block rather than a strip parked above a box.
      className="mb-2.5 flex min-w-0 items-center gap-3 text-[12px]"
    >
      <Breadcrumb onConsole={onConsole} />
      {/* THE ICONS, right-justified, with settings in the corner. Each is shrink-0, so the crumb gives way
          before any of them does. */}
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {/* Greyed when there is no update to install; null only before a supervisor has answered, when
            the gap collapses and the row stays even. */}
        {/* A runtime the board opened without ("Open Frizz now"), still downloading: nothing otherwise. */}
        <RuntimeDownloadChips />
        <RestartFrizzButton />
        {/* Not on the Console: the picker it opens is one project's, mounted by that project's page. */}
        {!onConsole && <GithubTrigger />}
        <button
          type="button"
          aria-label="Settings"
          title="Settings"
          className={STATUS_ROW_ACTION}
          onClick={() => (store.showSettings = true)}
        >
          <SettingsIcon size={STATUS_ROW_ICON} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

/**
 * Where you are, as a dropdown that goes anywhere else (ProjectCrumb.tsx): `⊞ / frizz ▾` on a project's
 * board, `All projects ▾` on the Console. The ⊞ is the one-click way to All projects, and is drawn only
 * where All projects exists (two open projects or more) and is not already the page.
 */
function Breadcrumb({ onConsole }: { onConsole: boolean }) {
  const board = useBoard()
  // A missing board is not evidence that this project is named "frizz". Keep the crumb neutral until a
  // board keyframe supplies an actual name; reconnects retain their adopted board.
  const identity = projectIdentity(board)
  const projects = useQuery({ queryKey: ["projectsList"], queryFn: () => rpc.projectsList() })
  // Host-STRICT: the board carries `githubRepo` only when the origin remote is github.com (see
  // BoardSnapshot), which is exactly the case where a link to github.com is a right destination. The
  // display label alone cannot decide this — a GitLab origin yields an owner/repo there too.
  const githubRepo = board?.githubRepo ?? null

  // The crumb reads the project's own name — owner/repo is the repo, not the project, and lives in the
  // crumb's menu — falling back to the repo half of the label for a board that predates `projectName`.
  const name =
    identity.state === "verified"
      ? board?.projectName?.trim() || identity.repo
      : identity.state === "local"
        ? identity.name
        : null
  // The launching project is served unprefixed, so its path names no slug; the board carries it.
  const currentSlug = board?.projectSlug ?? projectSlug()

  if (onConsole) {
    return (
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center">
        <ProjectCrumb name="All projects" currentSlug={undefined} githubRepo={null} onConsole />
      </nav>
    )
  }
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2.5">
      {hasAllProjects(projects.data) ? (
        <>
          <AllProjectsLink />
          <span aria-hidden="true" className="shrink-0 select-none text-muted-45">/</span>
        </>
      ) : null}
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
 * THE BREADCRUMB'S ROOT: All projects, the Console. A 24px target like the icons at the other end, trimmed
 * onto its ink by STATUS_ROW_ACTION's own `-mx-1.5` alone, so its ink starts on the composer's outer border
 * edge as the gear's ends on it at the row's other end (measured for the house it replaced, 2026-10-26).
 *
 * A ROUTER Link, like the rail's identical door (ProjectRail.tsx): a raw `<a>` hard-loads the document and
 * throws away the app socket and the query cache on the way out.
 *
 * It was a house to the home grid at `/`, labeled "Projects", until 2026-11-30. The grid went
 * (WelcomePage.tsx has why) and its All projects tile was the only desktop way to the Console, so the root
 * took that job, wearing the rail's four-square glyph for it.
 */
function AllProjectsLink() {
  return (
    <Link to={CONSOLE_PATH} title="All projects" aria-label="All projects" data-status-all-projects className={STATUS_ROW_ACTION}>
      <LayoutGrid size={STATUS_ROW_ICON} aria-hidden="true" />
    </Link>
  )
}
