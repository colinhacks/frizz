import { useCallback, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { ProjectCard } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { showToast } from "../store.ts"
import { keepProjectCards } from "./projectCardKept.ts"
import { pruneProjectIcons } from "./projectIconSeen.ts"
import { forgetLiveSlugs } from "./renamedProjects.ts"

// THE MACHINE'S PROJECT LIST AND ITS RAIL COUNTS, read through these two hooks and nothing else.
//
// Both keys are machine-wide (lib/queryKeyScope.ts), so every reader shares ONE cache entry, and the
// fetch that fills it runs the query function of whichever reader happened to start it. Eight readers
// each wrote their own until 2026-11-30, so a step added to one copy ran or did not by mount order:
// colinhacks/frizz#97 added a localStorage write to five of the eight. `projectsQueries.guard.test.ts`
// fails on a ninth.

/** The project registry: the rail's squares, the grid, the phone's Projects list, every crumb. */
export function useProjectsList({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({ queryKey: ["projectsList"], queryFn: readProjectsList, enabled })
}

async function readProjectsList() {
  const projects = await rpc.projectsList()
  // The pictures kept on this device follow the list: a project that is gone, or wears another icon,
  // takes its bytes with it (lib/projectIconSeen.ts).
  pruneProjectIcons(projects)
  // And the cards themselves, so a reload names its project before this answers (lib/projectCardKept.ts).
  keepProjectCards(projects)
  // A slug this tab saw renamed away that names a live project again is that project's (lib/renamedProjects.ts).
  forgetLiveSlugs(projects.map((p) => p.slug))
  return projects
}

/**
 * The rail's counts: one poll feeds the rail on a board, every tile on the grid, the phone board's
 * Projects badge and rows, and the Console's list of open projects.
 */
export function useProjectCounts({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({ queryKey: ["projectsRailCounts"], queryFn: () => rpc.projectsRailCounts(), refetchInterval: 5_000, enabled })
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
