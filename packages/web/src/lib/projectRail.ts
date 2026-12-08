import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { useEffect } from "react"
import { useLocation } from "react-router"
import type { ProjectCard } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { innerPath, isConsolePath } from "./base-path.ts"
import { COLUMNS_QUERY, WIDE_QUERY } from "./breakpoints.ts"
import { useMediaQuery } from "./mediaQuery.ts"
import { useIsMobile } from "./mobile.ts"
import { isGridAddress } from "./router.ts"
import { parseStandaloneThreadPath } from "./standaloneThreadRoute.ts"

/**
 * The last answer the server gave, so the FIRST paint can be the right one.
 *
 * `projectRail` lives in server settings, which arrive an RPC round trip after React's first render.
 * Without a local copy the rail was absent for that render and then appeared, pushing every page
 * 57px to the right in front of the operator on every refresh (maintainer 2026-08-25: "This is
 * layout shift"). Same problem, same cure as the font: `index.html` reads `frizz-font` from
 * localStorage before first paint, and `font.ts` writes it back whenever settings load. Wrong only on
 * the first load in a fresh browser profile, and then only on a machine that turned the rail off: an
 * absent mirror reads as SHOWN, the server default since 2026-11-30.
 */
const MIRROR_KEY = "frizz-project-rail"

/** How the rail draws while it is on (Settings.projectRailStyle). */
export type ProjectRailStyle = "labeled" | "icons"

/**
 * The mirror holds `hidden`, `icons` or `labeled`, so the first paint has the rail's WIDTH right too, not
 * only whether it is there: 57px against 224px is the same layout shift the mirror exists to prevent.
 * `shown` is what it held before the rail had a style (until 2026-12-04), and reads as the default style.
 */
function readMirror(): { on: boolean; style: ProjectRailStyle } {
  try {
    const value = localStorage.getItem(MIRROR_KEY)
    return { on: value !== "hidden", style: value === "icons" ? "icons" : "labeled" }
  } catch {
    return { on: true, style: "labeled" }
  }
}

function writeMirror(on: boolean, style: ProjectRailStyle) {
  try {
    localStorage.setItem(MIRROR_KEY, on ? style : "hidden")
  } catch {
    // storage unavailable — the next load falls back to the server default, a labeled rail
  }
}

/**
 * Whether the permanent project rail is showing.
 *
 * ONE definition, because two surfaces depend on it and they must never both be absent: the rail
 * itself, and the status bar's home crumb, which exists precisely to be the way back when the rail
 * is not there. While the query is still in flight it answers with the localStorage mirror above,
 * which is the server's last answer in this browser; before the mirror existed it defaulted to
 * HIDDEN, and every refresh with the rail on shifted the whole page once the answer arrived.
 *
 * THE CACHE ENTRY IS PER PROJECT, AND THIS HOOK OUTLIVES A PROJECT. `["settingsGet"]` hashes under
 * the project the URL names at RENDER time (lib/queryKeyScope.ts), and the layout that calls this
 * hook is mounted once and never re-rendered by a navigation — so without the `useLocation()` below
 * it stayed bound to whichever project's entry it was cold-loaded on. The settings drawer, which
 * only ever mounts inside a board, writes its save under the CURRENT project's entry. Cold-load `/`,
 * click into a project, flip "Project sidebar" to "Always shown": the select flipped and the rail
 * did not, until a reload happened to land on a board (maintainer 2026-08-24: "it literally only
 * shows up when I'm in the home page"). Reading the location re-renders this on every navigation,
 * so the key re-hashes under the project now on screen — the same entry the drawer writes.
 *
 * `keepPreviousData` is what keeps that re-hash from blinking: the new project's entry starts empty
 * and the rail would drop out for the round trip. `projectRail` is a MACHINE setting (server
 * settings.ts), so the previous project's answer is the right placeholder, not merely a tolerable one.
 */
export function useProjectRailVisible(): boolean {
  return useProjectRailSetting().on
}

/** Whether the rail is on, and how it draws: the server's answer, or the mirror's until it arrives. */
function useProjectRailSetting(): { on: boolean; style: ProjectRailStyle } {
  useLocation()
  const settings = useQuery({
    queryKey: ["settingsGet"],
    queryFn: () => rpc.settingsGet(),
    placeholderData: keepPreviousData,
  })
  const on = settings.data?.projectRail
  const style = settings.data?.projectRailStyle
  // The drawer's save lands in this same cache entry (`setQueryData(["settingsGet"], saved)`), so
  // this re-runs on a flip as well as on a load — the mirror tracks every answer, not just the first.
  useEffect(() => {
    if (on !== undefined) writeMirror(on === true, style ?? "labeled")
  }, [on, style])
  return on === undefined ? readMirror() : { on: on === true, style: style ?? "labeled" }
}

/**
 * THE SERVER'S ANSWER, with no mirror in front of it: undefined until `settingsGet` answers. The mirror is
 * right for a first PAINT, which the next answer corrects in place, and wrong for a decision that cannot be
 * taken back: the rail turned off from another client leaves this browser's mirror saying it is on, and a
 * bare `/` that trusted it forwarded to a board the operator had asked to leave behind (routes.tsx
 * GridRoute, review of colinhacks/frizz#246). The same goes for the CACHED answer: a Back to `/` inside the
 * page found the entry an earlier board left, and forwarded on it after another client had turned the rail
 * off. So the answer counts only once a read that finished after this mount has landed (the queries'
 * staleTime is 0, so every mount asks again). Only when the read fails does it fall back to the mirror, so a
 * caller never waits for good.
 */
export function useProjectRailServerAnswer(): boolean | undefined {
  useLocation()
  const settings = useQuery({
    queryKey: ["settingsGet"],
    queryFn: () => rpc.settingsGet(),
    placeholderData: keepPreviousData,
  })
  if (settings.isError) return settings.data?.projectRail ?? readMirror().on
  if (!settings.isFetchedAfterMount) return undefined
  const on = settings.data?.projectRail
  return on === undefined ? readMirror().on : on === true
}

/** The rail's chosen style (Settings.projectRailStyle), for RootLayout's inset. */
export function useProjectRailStyle(): ProjectRailStyle {
  return useProjectRailSetting().style
}

/**
 * Is the rail drawing LABELED right now: chosen, and the window at the `wide` band (1360px) or wider?
 * Below it a labeled rail draws as icons, because 224px beside the board's sidebar and thread is what a
 * narrow window cannot spare. The inset (ProjectRail.tsx railInsetClass) switches at the same band in CSS,
 * so the column and the space reserved for it change together.
 *
 * It was the `split` band (1200px) until 2026-12-07, and widening the window across 1200 made the board's
 * sidebar NARROWER, 403px to 272px, as the rail took 167px more than its squares had (maintainer: "as you
 * switch between … iPad width to … desktop width there's a window where the … thread sidebar gets a
 * little too narrow"). At 1360 the sidebar beside it is 416px, and grows from there. The three columns
 * then open where the page beside the rail reaches 1360 (lib/threadPane.ts isPaneWide), 1584px.
 */
export function useProjectRailLabeled(): boolean {
  const style = useProjectRailStyle()
  const wide = useMediaQuery(WIDE_QUERY)
  return style === "labeled" && wide
}

/**
 * The width the rail stands at: the complement of its own `max-columns:hidden`, which is the `columns` band
 * of the ladder in lib/breakpoints.ts. The status row asks the same question in script, so it reads the
 * ladder's query rather than spelling a width, and breakpoints.guard.test.ts holds the query to the class.
 */
export const RAIL_WIDTH_QUERY = COLUMNS_QUERY

/**
 * Does this ROUTE draw the rail, given that it is on? Two pages hide it while it stays mounted
 * (routes.tsx RootLayout keeps it in a `display: none` wrapper there, so leaving the page does not
 * rebuild it):
 *   · the `/` grid, which IS the rail, larger: every project's square with its queue badge. A column of
 *     the same squares beside it says everything twice. Which addresses are the grid is
 *     lib/router.ts `isGridAddress`.
 *   · a phone's full-screen thread page, which had no rail when it was a route of its own.
 * A pure function of the location, so a test can ask it without a router.
 */
export function routeShowsRail(pathname: string, search: string, phone: boolean): boolean {
  const onPhoneThreadPage = phone && !isConsolePath(pathname) && parseStandaloneThreadPath(innerPath(pathname)) !== null
  return !isGridAddress(pathname, search) && !onPhoneThreadPage
}

/**
 * Is the rail drawn on THIS page: turned on, and not hidden by the route (`routeShowsRail`)? RootLayout
 * reads it to show the rail and reserve its column, and `useProjectRailShowing` below starts from it, so
 * the layout and the rail's foot cannot disagree about whether the rail is there.
 */
export function useProjectRailOnPage(): boolean {
  const on = useProjectRailVisible()
  const phone = useIsMobile()
  const { pathname, search } = useLocation()
  return on && routeShowsRail(pathname, search, phone)
}

/**
 * Is the rail ON SCREEN right now, and therefore holding Settings and reload?
 *
 * `useProjectRailVisible` above answers whether the operator TURNED IT ON. The rail is also hidden by
 * the route (`useProjectRailOnPage`: the `/` grid, a phone's thread page), below 800px, and on every
 * phone (ProjectRail.tsx), and the status row above the prompt box has to know the difference: from
 * 2026-11-30 the gear and the reload button stand at the rail's foot while the rail shows, and in the
 * status row whenever it does not, so neither is ever drawn twice or nowhere. The rail and the row both
 * read this one hook, so they cannot disagree about which of them is holding the two.
 *
 * THE ROUTE COUNTS. RootLayout keeps the rail MOUNTED on the grid, only hidden, so an answer that
 * ignored the route left the rail's foot mounted there too, and with it the reload button's portaled
 * panel: a restart-failure card opened at the rail followed the operator onto the grid when they
 * clicked the house (pullfrog on #102, 2026-11-30). Asking the route unmounts the foot on those pages.
 */
export function useProjectRailShowing(): boolean {
  const on = useProjectRailVisible()
  const canStand = useProjectRailCanStand()
  return on && canStand
}

/**
 * Could the rail stand HERE if it were on: a desktop window at the `columns` band or wider, on a page that
 * draws it. `useProjectRailShowing` is this and the setting; the status row's show/hide button
 * (StatusRow.tsx ProjectRailToggle) is drawn wherever this is true, so it is there whether the rail is on or off.
 */
export function useProjectRailCanStand(): boolean {
  const phone = useIsMobile()
  const wide = useMediaQuery(RAIL_WIDTH_QUERY)
  const { pathname, search } = useLocation()
  return !phone && wide && routeShowsRail(pathname, search, phone)
}

/**
 * The rail's order: the built-in projects pinned first (Home), then the rest as the registry lists them,
 * which is the order the operator dragged them into. ProjectRail.tsx draws this, ⌘1–⌘9 count along it
 * (lib/shortcuts.ts), and the ⌘K palette lists projects in it, so the Nth square, ⌘N and the palette's
 * Nth row are one project.
 */
export function railOrder<T extends Pick<ProjectCard, "builtin">>(projects: readonly T[]): T[] {
  return [...projects.filter((project) => project.builtin !== undefined), ...projects.filter((project) => project.builtin === undefined)]
}

/**
 * Where ⌘N goes: the slug of the Nth square (0-based `index`), or null when there is no Nth square or it is
 * the project already on screen. `here` is the board's own slug, NOT the URL's alone: the launching project
 * is served unprefixed, so on its board `projectSlug()` is undefined, and an answer read from the URL sent
 * ⌘N on its own square to `/project/<slug>`, which remounts the whole board through `<App key>` (pullfrog on
 * #103). The caller passes `store.board?.projectSlug ?? projectSlug()`, as the palette marks its current row.
 */
export function projectChordTarget<T extends Pick<ProjectCard, "builtin" | "slug">>(
  projects: readonly T[],
  index: number,
  here: string | undefined,
): string | null {
  const project = railOrder(projects)[index]
  return project && project.slug !== here ? project.slug : null
}
