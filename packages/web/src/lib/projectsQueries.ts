import { useCallback, useEffect, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { ProjectCard } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { showToast } from "../store.ts"
import { keepOpenProjects, keepProjectCards } from "./projectCardKept.ts"
import { pruneProjectIcons } from "./projectIconSeen.ts"
import { isLoopbackUrl } from "./mobileThread.ts"

// THE MACHINE'S PROJECT LIST AND ITS RAIL COUNTS, read through these two hooks and nothing else.
//
// Both keys are machine-wide (lib/queryKeyScope.ts), so every reader shares ONE cache entry, and the
// fetch that fills it runs the query function of whichever reader happened to start it. Eight readers
// each wrote their own until 2026-11-30, so a step added to one copy ran or did not by mount order:
// colinhacks/frizz#97 added a localStorage write to five of the eight. `projectsQueries.guard.test.ts`
// fails on a ninth.

/** The project registry: the rail's squares, the grid, the phone's Projects list, every crumb. */
export function useProjectsList({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["projectsList"],
    queryFn: readProjectsList,
    // Once its retries are spent nothing else asks again until the page is left and come back to, and a phone on
    // the boards it kept (lib/savedBoards.ts) would stay on them though the server had long answered its counts.
    refetchInterval: ({ state }) => (state.status === "error" && state.data === undefined ? 15_000 : false),
    enabled,
  })
}

async function readProjectsList() {
  const projects = await rpc.projectsList()
  // The pictures kept on this device follow the list: a project that is gone, or wears another icon,
  // takes its bytes with it (lib/projectIconSeen.ts).
  pruneProjectIcons(projects)
  // And the cards themselves, so a reload names its project before this answers (lib/projectCardKept.ts).
  keepProjectCards(projects)
  return projects
}

async function readProjectCounts() {
  const counts = await rpc.projectsRailCounts()
  keepOpenProjects(Object.keys(counts))
  return counts
}

/**
 * How often the counts are asked for. Five seconds in the machine's own tab, where a request costs nothing. On
 * any other address (a phone through the relay, a tunnel, the LAN) thirty: each ask is about a kilobyte of
 * headers on mobile data, 12 a minute while the board is on screen (audit 2026-12-04), for badges that are a
 * "go there" cue. There the counts are also asked for when they are likely to have moved: when the board on
 * screen changes its own (useRefreshCountsOn), when the project list changes (api/board-stream.ts
 * refreshProjectList), when the page comes back to the front, and when a reader mounts.
 *
 * Not pushed. The counts are of OTHER projects, whose boards this page's socket does not carry; a push would
 * mean every board's change sent to every open project's socket, and the Console holds one per project.
 */
export function railCountsPollMs(href: string | undefined): number {
  return href === undefined || isLoopbackUrl(href) ? 5_000 : 30_000
}

/**
 * The rail's counts: one poll feeds the rail on a board, every tile on the grid, the phone board's
 * Projects badge and rows, and the Console's list of open projects.
 */
export function useProjectCounts({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["projectsRailCounts"],
    queryFn: readProjectCounts,
    refetchInterval: railCountsPollMs(typeof location === "undefined" ? undefined : location.href),
    // On here though it is off app-wide (main.tsx): a phone returning to the page would otherwise draw counts
    // up to a poll old. One small read, and react-query folds every reader's into it.
    refetchOnWindowFocus: true,
    enabled,
  })
}

/**
 * Ask for the counts again when the board on screen changes its own: a thread entering or leaving its Queue or
 * Active band. Its own badge is drawn from the board itself, but the answer is what the page draws for this
 * project once it moves to another one (the phone board's empty Queue at a switch, MobileBoard.tsx), and it
 * carries every other project's at the same moment. `live` is undefined while no board is loaded.
 */
export function useRefreshCountsOn(live: { queued: number; running: number; asks: number } | undefined): void {
  const queryClient = useQueryClient()
  const key = live ? `${live.queued}/${live.running}/${live.asks}` : undefined
  const last = useRef(key)
  useEffect(() => {
    const before = last.current
    last.current = key
    if (key === undefined || before === undefined || before === key) return
    void queryClient.invalidateQueries({ queryKey: ["projectsRailCounts"], exact: true })
  }, [key, queryClient])
}

/**
 * THE PROJECTS' ORDER, written through this hook alone: the rail's drag and its keys, the grid's, and the
 * phone's Projects list. Each kept its own copy of this write until 2026-12-02, when the phone's made three,
 * and the copies had already drifted: the grid said so when a write failed, and the rail said nothing.
 *
 * `write(pinned, movable)` saves the whole order, the built-in Home first, and `optimistic` holds `movable`
 * on screen until the refetch that confirms it has landed: clearing it on success instead draws the old
 * order for the frame in between, a visible snap-back on every drop. A failed write drops it, so the
 * server's order is drawn again.
 */
export function useProjectsReorder(): {
  optimistic: readonly ProjectCard[] | null
  write: (pinned: readonly ProjectCard[], movable: readonly ProjectCard[]) => void
} {
  const queryClient = useQueryClient()
  const [optimistic, setOptimistic] = useState<readonly ProjectCard[] | null>(null)
  const { mutate } = useMutation({
    mutationFn: (ids: string[]) => rpc.projectsReorder({ ids }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["projectsList"] })
      setOptimistic(null)
    },
    onError: (error) => {
      setOptimistic(null)
      showToast(`Could not save the new order: ${error instanceof Error ? error.message : String(error)}`, { duration: 7000 })
    },
  })
  const write = useCallback((pinned: readonly ProjectCard[], movable: readonly ProjectCard[]) => {
    setOptimistic(movable)
    mutate([...pinned, ...movable].map((project) => project.id))
  }, [mutate])
  return { optimistic, write }
}
