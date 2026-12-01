import { isProjectColor, type ProjectCard } from "@frizz/shared"

// A PROJECT'S COLOR — the operator's optional marker for telling projects apart where their threads share
// one list (the All projects view). Drawn in ONE place, ProjectSquare (ProjectRail.tsx), so every surface
// that shows a project's square shows its color, and a project with none draws exactly what it did before.
//
// The values live in theme.css (`--project-<name>`), one per theme, so this names a variable and never a
// hex. A name this build does not list draws nothing, as the server already treats it.

/** The CSS color of this project's marker, or undefined when it has none. */
export function projectColorValue(project: Pick<ProjectCard, "color">): string | undefined {
  return isProjectColor(project.color) ? `var(--project-${project.color})` : undefined
}

/**
 * How thick the ring is on a square `size` px across. 1.5px holds at the 13–16px row marks (3 device
 * pixels at 2x, the least that reads as a deliberate edge and not antialiasing); the rail's 40px and the
 * phone sheet's 34px take 2px, so the ring keeps roughly the same share of the square.
 */
export function projectRingWidth(size: number): number {
  return size >= 30 ? 2 : 1.5
}

/**
 * A colored project's MONOGRAM tile, in its color's hue. Every uncolored monogram already wears a hue of
 * its own (monogramHue, from the id), so the ring is what says "colored"; the tile follows the chosen hue
 * only so the two do not disagree. The same deep tile and light letter as the id hues (ProjectSquare),
 * in both themes, a little more saturated so the hue is unmistakably the ring's.
 */
export function projectMonogramColors(color: string): { background: string; letter: string } {
  return {
    background: `oklch(from ${color} 0.34 0.065 h)`,
    letter: `oklch(from ${color} 0.86 0.1 h)`,
  }
}
