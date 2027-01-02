import { useEffect, useMemo, useState } from "react"
import { subscribe } from "valtio"
import type { ProjectCard } from "@frizz/shared"
import { rpc, rpcFor, type Api } from "../api/rpc.ts"
import { isConsolePath } from "./base-path.ts"
import { localFileHref } from "./markdownTargets.ts"
import { consoleFeedActive, noteProjectsUnread, setConsoleProjects } from "../api/consoleFeed.ts"
import { store, topThreadSlug } from "../store.ts"
import { isMobileViewport } from "./mobile.ts"
import { keptOpenProjects, keptProjectCards } from "./projectCardKept.ts"
import { setProjectPathBases } from "./localPathBase.ts"
import { keyProject } from "./threadKey.ts"
import { useProjectCounts, useProjectsList } from "./projectsQueries.ts"

// WHICH PROJECTS THE CONSOLE SHOWS — every project the server has OPEN, in the rail's order.
//
// "Open" is the rail's own reading (`projectsRailCounts` answers for exactly the projects with a board
// on the server, keyed by id), so the Console never opens a project's connection out of the server's
// paced start-up (server/tenant-prime.ts): a project it has not opened yet joins on the next poll. A
// project whose directory is gone has no board worth showing and is left out. Both reads are machine-wide
// (lib/queryKeyScope.ts), so the rail and the Console share one copy of each.

export interface ConsoleProjects {
  /** Open projects in rail order. */
  projects: ProjectCard[]
  bySlug: ReadonlyMap<string, ProjectCard>
  /** False until both reads have answered once, or a phone has both from last time. */
  ready: boolean
  /** The server's own answers, not the ones this phone kept (lib/projectCardKept.ts). */
  confirmed: boolean
  /** A read the server has never answered has failed at least once. */
  unread: boolean
}

const NO_PROJECTS: ConsoleProjects = { projects: [], bySlug: new Map(), ready: false, confirmed: false, unread: false }

/**
 * `enabled` false reads nothing and ANSWERS nothing — for a component that renders on a project's page too.
 *
 * Turning the queries off is not enough for the second half. Both keys are machine-wide and the project rail,
 * the crumb and the projects page keep them filled, so a disabled query still hands back their cached list.
 * Until 2026-11-19 that put the Console's project chip on every project page's New thread dialog, naming the
 * remembered or first project ("docs" on mobile-app's board) while the thread started in the page's own.
 */
export function useConsoleProjectList(enabled = true): ConsoleProjects {
  const list = useProjectsList({ enabled })
  const counts = useProjectCounts({ enabled })
  const confirmed = list.data !== undefined && counts.data !== undefined
  // From the first failure: react-query calls a read failed only after its last retry, 15s on.
  const unread = [list, counts].some(({ data, failureCount }) => data === undefined && failureCount > 0)
  // A phone draws the boards it kept (lib/savedBoards.ts) before the server has said which projects are open.
  const [kept] = useState(() => (enabled && isMobileViewport() ? { cards: keptProjectCards(), open: keptOpenProjects() } : undefined))
  const cards = list.data ?? kept?.cards
  const open = counts.data ? Object.keys(counts.data) : kept?.open
  const openIds = open ? open.sort().join("\n") : null
  return useMemo(() => {
    if (!enabled) return NO_PROJECTS
    const open = new Set(openIds ? openIds.split("\n") : [])
    const projects = (cards ?? []).filter((project) => !project.stale && open.has(project.id))
    return { projects, bySlug: new Map(projects.map((project) => [project.slug, project])), ready: cards !== undefined && openIds !== null, confirmed, unread }
    // `openIds` is the set as a string, so a poll that answers the same projects keeps the same list.
  }, [enabled, cards, openIds, confirmed, unread])
}

/** The Console's list, and the one place that points its feed at it. Mounted once, by the Console's route. */
export function useConsoleFeedProjects(): ConsoleProjects {
  const projects = useConsoleProjectList()
  useFeedFollowsProjects(projects, true, false)
  useEffect(() => {
    setFileProjects(projects.projects.map(({ slug, path }) => ({ slug, path })))
  }, [projects.projects])
  // Each project's directory is the base a relative path in ITS cards resolves against, and the home
  // (carried on the merged board, the one payload that has it) expands `~` — lib/localPathBase.ts. A
  // subscription rather than a snapshot, so the route does not re-render on every board change for a
  // value that is set once.
  useEffect(() => {
    const dirs = projects.projects.map(({ slug, path }) => [slug, path] as const)
    const sync = () => setProjectPathBases(dirs, store.board?.homeDir)
    sync()
    const unsubscribe = subscribe(store, sync)
    return () => {
      unsubscribe()
      setProjectPathBases([], "")
    }
  }, [projects.projects])
  return projects
}

let fileProjects: { slug: string; path: string }[] = []

/** The open projects `fileRpc` chooses among. Set by the Console's route; exported for tests. */
export function setFileProjects(projects: { slug: string; path: string }[]): void {
  fileProjects = projects
}

/**
 * The API to read or open a local FILE with. A file names no project, and the reads are not React (a
 * query factory, a click interceptor, a batched resolver), so on the Console the project is the one
 * whose directory holds the path — the deepest, for a project nested in another — or, for a path outside
 * them all, the open thread's, or the first open project. Every project's file gate is the same home-rooted one
 * (server/local-file.ts), so for an absolute path any of them answers alike; the owner is preferred
 * because it is also the one a RELATIVE path is resolved against. On a project's page it is plain `rpc`.
 */
export function fileRpc(path?: string): Api {
  if (!isConsolePath()) return rpc
  const project = fileProject(path)
  return project ? rpcFor(project.slug) : rpc
}

function fileProject(path: string | undefined): { slug: string; path: string } | undefined {
  const owner = path
    ? fileProjects.filter((p) => path === p.path || path.startsWith(`${p.path}/`)).sort((a, b) => b.path.length - a.path.length)[0]
    : undefined
  if (owner) return owner
  // A file outside them all is the open thread's: an HTML page wears the icon of the project it is asked of.
  const thread = keyProject(topThreadSlug() ?? "")
  return fileProjects.find((p) => p.slug === thread) ?? fileProjects[0]
}

/**
 * A local file's bytes, through the `/local-file` route of the project `fileRpc` would ask: inline for a
 * PDF, a sandboxed page for an HTML file, a download for anything else (server/local-file.ts resolveServedLocalFile).
 */
export function localFileUrl(path: string): string {
  return localFileHref(path, isConsolePath() ? fileProject(path)?.slug : undefined)
}

/**
 * The Console's feed, kept live by the phone's Projects page while it is shown (routes.tsx GridPage,
 * api/consoleFeed.ts keepConsoleFeedOn), follows the projects as the Console's route would: a project removed
 * or renamed there loses its connection at once, rather than the feed reconnecting to a slug the server no
 * longer knows until Back reaches the Console. A no-op while the feed is not the Console's, which it is not
 * when the page was opened from a project's board.
 */
export function useKeptConsoleFeedProjects(keep: boolean): void {
  useFeedFollowsProjects(useConsoleProjectList(keep), keep, true)
}

// `onlyWhileActive`: the Console's own route points the feed at its projects whether or not it has started
// yet (its binding starts it), and the Projects page only ever touches a feed that is already running.
function useFeedFollowsProjects(projects: ConsoleProjects, enabled: boolean, onlyWhileActive: boolean): void {
  const slugs = projects.projects.map((project) => project.slug).join("\n")
  useEffect(() => {
    if (!enabled || !projects.ready || (onlyWhileActive && !consoleFeedActive())) return
    setConsoleProjects(slugs ? slugs.split("\n") : [], projects.confirmed)
  }, [enabled, onlyWhileActive, projects.ready, projects.confirmed, slugs])
  useEffect(() => {
    if (enabled && projects.unread) noteProjectsUnread()
  }, [enabled, projects.unread])
}
