import type { ProjectCard } from "@frizz/shared"

/**
 * Whether there are enough open projects for All projects (the Console) to gather: two. With one, it is
 * that board again.
 *
 * THE ONE RULE for every place that offers All projects: the grid's tile, the rail's square, the project
 * crumb's menu, the phone's Projects row and where a phone's bare `/` goes. The grid counted every card,
 * a project whose folder is gone included, while the phone counted open ones, until 2026-12-01.
 */
export function hasAllProjects(projects: readonly ProjectCard[] | undefined): boolean {
  return (projects ?? []).filter((p) => !p.stale).length >= 2
}
