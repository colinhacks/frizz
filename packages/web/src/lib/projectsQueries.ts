import { useQuery } from "@tanstack/react-query"
import { rpc } from "../api/rpc.ts"
import { keepProjectCards } from "./projectCardKept.ts"
import { pruneProjectIcons } from "./projectIconSeen.ts"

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
  return projects
}

/**
 * The rail's counts: one poll feeds the rail on a board, every tile on the grid, the phone board's
 * Projects badge and rows, and the Console's list of open projects.
 */
export function useProjectCounts({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({ queryKey: ["projectsRailCounts"], queryFn: () => rpc.projectsRailCounts(), refetchInterval: 5_000, enabled })
}
