import type { BoardSnapshot } from "@frizz/shared"
import { CONSOLE_LABEL } from "./base-path.ts"

/**
 * The name a board's window carries. The Console's is the route's, known from the path, so its tab does not
 * read "Frizz" while the merged board waits for every project's first answer (api/consoleFeed.ts). A
 * project's comes from the server, so its tab reads "Frizz" until its first board lands.
 */
export function windowLabel(board: Pick<BoardSnapshot, "projectLabel" | "projectName"> | null | undefined, onConsole: boolean): string | undefined {
  return onConsole ? CONSOLE_LABEL : (board?.projectLabel ?? board?.projectName)
}

/**
 * The board's `document.title`. In the INSTALLED APP window (display-mode: standalone) Chrome prefixes the
 * title bar with the app name itself ("Frizz - <title>"), so the title must NOT repeat the wordmark — just
 * the label ("Frizz - nubjs/nub"). In an ordinary browser tab there's no prefix, so the title carries it as a
 * trailing mark ("nubjs/nub — Frizz") — the label LEADS because a tab truncates from the end, and it is the
 * label that tells two open boards apart. StandaloneThreadPage uses the same trailing mark.
 */
export function windowTitle(label: string | undefined, standalone: boolean): string {
  if (standalone) return label ?? "Frizz"
  return label ? `${label} — Frizz` : "Frizz"
}
