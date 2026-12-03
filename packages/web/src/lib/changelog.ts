import type { ChangelogEntry } from "@frizz/shared"
import type { FrizzSupervisorStatus } from "../api/restart.ts"
import { relativeAge } from "./activityTime.ts"
import { formatElapsedMinutes } from "./durationLabels.ts"

// The release notes the server reads from GitHub (server/src/changelog.ts), as the changelog sheet and
// the update popover both read them.

export const changelogQueryKey = ["changelog"] as const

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
    .map((entry) => ({ version: entry.version, summary: plainSummary(entry.summary!) }))
}

/**
 * The notes as the release page reads them in Frizz. The generated tail is dropped: the collapsed list of
 * every commit (the bullets above already link each one) and the npm line (the header links the release).
 * Handles are linked to their GitHub profiles, as GitHub's own release page links them: the notes link
 * every pull request and commit, and a bare `@name` beside them read as the one reference left inert.
 */
export function releaseNotes(body: string): string {
  const trimmed = body
    .replace(/<details>\s*<summary>All \d+ commits?<\/summary>[\s\S]*?<\/details>/u, "")
    .replace(/^Published to npm: \S+\s*$/mu, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trimEnd()
  return demoteHeadings(linkMentions(trimmed))
}

// A GitHub login: letters, digits and single hyphens, up to 39 characters. Not after a word character (an
// email), a `[` (a mention already linked) or a `/`; not before a `/` (`@types/node`) or a `.`-word.
const MENTION = /(^|[^\w[/`@])@([A-Za-z\d](?:[A-Za-z\d]|-(?=[A-Za-z\d])){0,38})(?![\w/-]|\.\w)/gu

/** `@name` → `[@name](https://github.com/name)`, outside code fences and inline code. */
export function linkMentions(md: string): string {
  let fence: string | null = null
  return md.split("\n").map((line) => {
    const open = /^\s*(```|~~~)/u.exec(line)?.[1]
    if (open) fence = fence === null ? open : fence === open ? null : fence
    if (fence !== null || open) return line
    // Odd pieces between backticks are inline code.
    return line.split("`").map((piece, i) => (i % 2 ? piece : piece.replace(MENTION, "$1[@$2](https://github.com/$2)"))).join("`")
  }).join("\n")
}

/** The release before and after `entry` in its own package, for stepping through a package's history. */
export function neighbors(entries: readonly ChangelogEntry[], entry: ChangelogEntry): { older?: ChangelogEntry; newer?: ChangelogEntry } {
  const own = entries.filter((other) => other.package === entry.package)
  const at = own.findIndex((other) => other.version === entry.version)
  if (at < 0) return {}
  return { newer: own[at - 1], older: own[at + 1] }
}

/** A summary as one line of plain text, for the list's preview and the update popover, both of which draw it
 *  as text: no code ticks, emphasis or link targets. 0.15.67's "a `?` sheet" showed its backticks. */
export function plainSummary(md: string): string {
  return md
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/(\*\*|__|`)/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
}

/** How long a release reads as an age before it reads as a date. */
export const RECENT_RELEASE_DAYS = 7

const DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" })
const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" })
const INSTANT = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })

/**
 * When a release came out: `2h ago` today, `1d 8h ago` this week, a date past it. Releases land several a
 * day, so a list of bare dates showed the same `Dec 3` on every recent row, and a bare `1d ago` did the
 * same to yesterday's three. Past a day the reading keeps its hours (`formatElapsedMinutes`). A date
 * carries its year outside the current one, or always with `full`.
 */
export function releaseWhen(iso: string, nowMs: number, full = false): string {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return iso
  const age = nowMs - at
  if (age < 86_400_000) return relativeAge(iso, nowMs) ?? iso
  if (age < RECENT_RELEASE_DAYS * 86_400_000) return `${formatElapsedMinutes(Math.floor(age / 60_000))} ago`
  const date = new Date(at)
  return !full && date.getFullYear() === new Date(nowMs).getFullYear() ? DAY.format(date) : DATE.format(date)
}

/** The exact date and time, for the hover title of a `releaseWhen` reading. */
export function releaseInstant(iso: string): string | undefined {
  const at = Date.parse(iso)
  return Number.isFinite(at) ? INSTANT.format(at) : undefined
}
