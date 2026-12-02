import type { ChangelogEntry } from "@frizz/shared"
import type { FrizzSupervisorStatus } from "../api/restart.ts"

// The release notes the server reads from GitHub (server/src/changelog.ts), as the changelog sheet and
// the update popover both read them.

export const changelogQueryKey = ["changelog"] as const

/** The repository the notes are published in (server/src/changelog.ts CHANGELOG_REPO). */
export const CHANGELOG_REPO = "colinhacks/frizz"

/**
 * One heading level down, outside code fences: the notes' `## Fixed` sections sit under the release's own
 * header in the sheet, and drawn as h2 (bordered, larger) they outweighed it.
 */
export function demoteHeadings(md: string): string {
  let fence: string | null = null
  return md.split("\n").map((line) => {
    const open = /^\s*(```|~~~)/u.exec(line)?.[1]
    if (open) fence = fence === null ? open : fence === open ? null : fence
    if (fence !== null || open) return line
    return line.replace(/^(#{1,5})(?=\s)/u, "$1#")
  }).join("\n")
}

/** One release's identity, and how a drawer names the release to scroll to: `server@0.15.69`. */
export const entryKey = (entry: Pick<ChangelogEntry, "package" | "version">): string => `${entry.package}@${entry.version}`

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/u

/** Compare two plain `X.Y.Z` versions; undefined when either is not one (a frizz-dev commit label). */
export function compareVersions(a: string, b: string): number | undefined {
  const x = SEMVER.exec(a)
  const y = SEMVER.exec(b)
  if (!x || !y) return undefined
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i])
    if (d !== 0) return Math.sign(d)
  }
  return 0
}

export type ReleaseStanding = "installed" | "available" | "none"

/**
 * Where a release stands on this machine: the one it runs, a newer one it could install, or neither.
 * The server is measured against the running server (`version`), the `npx frizz` command against the
 * running launcher (`launcherVersion`). A source build names a commit, so nothing is marked there.
 */
export function releaseStanding(
  entry: Pick<ChangelogEntry, "package" | "version">,
  status: Pick<FrizzSupervisorStatus, "version" | "launcherVersion" | "dev"> | null | undefined,
): ReleaseStanding {
  if (!status || status.dev) return "none"
  const running = entry.package === "server" ? status.version : status.launcherVersion
  if (!running) return "none"
  const cmp = compareVersions(entry.version, running)
  return cmp === 0 ? "installed" : cmp === 1 ? "available" : "none"
}

/**
 * What an update from `from` to `to` brings: the summaries of the server releases after `from`, up to and
 * including `to`, newest first. Releases whose notes open with no summary are left out, and so is the whole
 * answer when either version is not a plain `X.Y.Z`.
 */
export function pendingSummaries(entries: readonly ChangelogEntry[], from: string | undefined, to: string | undefined): { version: string; summary: string }[] {
  if (!from || !to) return []
  return entries
    .filter((entry) => entry.package === "server" && entry.summary)
    .filter((entry) => compareVersions(entry.version, from) === 1 && (compareVersions(entry.version, to) ?? 1) <= 0)
    .map((entry) => ({ version: entry.version, summary: entry.summary! }))
}
