import type { ProjectCard } from "@frizz/shared"

// THE PROJECT LIST AS THIS DEVICE LAST READ IT, so a reload can name the project from its first frame.
//
// The phone board's header waits for the registry to name its project and draw its square, and the board's
// own name comes with the first snapshot, so a reload read "Frizz", then the bare name, then the name with
// its square beside it: three headers in about 150ms on a stack, longer over the relay (2026-12-01, a report). The card kept here draws both at once, before any answer, and its square draws
// the picture this device kept too (lib/projectIconSeen.ts). The list's answer replaces it a moment later,
// which changes nothing unless the project was renamed or re-iconed in between.
//
// Written by the list's one reader (lib/projectsQueries.ts), so it follows every read: a removed project
// drops out, a renamed one is kept under its new slug.

const KEY = "frizz-project-cards-v1"

let kept: Map<string, ProjectCard> | undefined

function load(): Map<string, ProjectCard> {
  if (kept) return kept
  kept = new Map()
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown
    if (Array.isArray(stored)) {
      for (const card of stored as ProjectCard[]) {
        if (card && typeof card.slug === "string" && typeof card.name === "string" && typeof card.id === "string") kept.set(card.slug, card)
      }
    }
  } catch {
    // Unreadable or absent: the header waits for the list, as it did before.
  }
  return kept
}

/** The card this device last read for `slug`, or undefined. */
export function keptProjectCard(slug: string | null | undefined): ProjectCard | undefined {
  return slug ? load().get(slug) : undefined
}

/** The whole list this device last read, in its order, or undefined when it has kept none. */
export function keptProjectCards(): ProjectCard[] | undefined {
  const cards = [...load().values()]
  return cards.length ? cards : undefined
}

const OPEN_KEY = "frizz-open-projects-v1"

/** Keeps which projects the server had open (their ids), for the Console to draw before it says so again. */
export function keepOpenProjects(ids: readonly string[]): void {
  const next = JSON.stringify([...ids].sort())
  try {
    if (localStorage.getItem(OPEN_KEY) !== next) localStorage.setItem(OPEN_KEY, next)
  } catch {
    // Storage full or off: the Console waits for the server's answer.
  }
}

export function keptOpenProjects(): string[] | undefined {
  try {
    const ids = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "null") as unknown
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : undefined
  } catch {
    return undefined
  }
}

/** Forgets what this page loaded, so the next read goes back to storage (tests only). */
export function resetProjectCardsKeptForTests(): void {
  kept = undefined
}

/** Keeps the list just read, whole: it is a handful of small cards. */
export function keepProjectCards(projects: readonly ProjectCard[]): void {
  kept = new Map(projects.map((p) => [p.slug, p]))
  try {
    localStorage.setItem(KEY, JSON.stringify(projects))
  } catch {
    // Storage full or off: kept for this page only.
  }
}
