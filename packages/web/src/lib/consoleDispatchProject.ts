import { draftKey, draftStore, useDraft } from "./drafts.ts"

// WHERE A NEW THREAD STARTED ON THE CONSOLE RUNS. The Console names no project of its own, so every
// surface there that starts a thread — the sidebar's prompt box, ⌘K's "New thread" dialog, the phone's
// new-thread page — is pointed at one by the project chip (components/ConsoleProjectChip.tsx). They
// share ONE choice, on every device: it is kept as a draft beside the box's words (lib/drafts.ts), so the
// two travel together (lib/sharedDrafts.ts). Until 2027-01-01 each browser remembered its own, and words
// typed on the phone for one project showed on the desktop under another, where Send started them there.

/** Point every Console new-thread surface at `slug`, and remember it. */
export function pickConsoleDispatchProject(slug: string): void {
  draftStore.set(draftKey.dispatchProject(), slug)
}

/** The remembered choice, which may name a project that is gone — see `consoleDispatchProject`. */
export function useConsoleDispatchPick(): string | null {
  return useDraft(draftKey.dispatchProject())[0] || null
}

/** The project a new thread goes to: the remembered one while it is listed, else the first. */
export function consoleDispatchProject<P extends { slug: string }>(projects: readonly P[], pick: string | null): P | undefined {
  return projects.find((project) => project.slug === pick) ?? projects[0]
}
