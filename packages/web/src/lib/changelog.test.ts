import assert from "node:assert/strict"
import { test } from "node:test"
import type { ChangelogEntry } from "@frizz/shared"
import { compareVersions, demoteHeadings, linkMentions, neighbors, pendingSummaries, plainSummary, releaseInstant, releaseNotes, releaseStanding, releaseWhen } from "./changelog.ts"

const entry = (pkg: ChangelogEntry["package"], version: string, summary?: string): ChangelogEntry => ({
  package: pkg, version, publishedAt: "2026-12-01T00:00:00Z", url: "", body: summary ?? "", ...(summary ? { summary } : {}),
})

test("compareVersions orders plain versions numerically and refuses anything else", () => {
  assert.equal(compareVersions("0.15.10", "0.15.9"), 1)
  assert.equal(compareVersions("0.15.9", "0.15.9"), 0)
  assert.equal(compareVersions("0.14.99", "0.15.0"), -1)
  assert.equal(compareVersions("0.15.9", "a1b2c3d-dirty"), undefined)
})

test("releaseStanding measures the server against the running server and the shell against the launcher", () => {
  const status = { version: "0.15.68", launcherVersion: "0.13.27" }
  assert.equal(releaseStanding(entry("server", "0.15.68"), status), "installed")
  assert.equal(releaseStanding(entry("server", "0.15.69"), status), "available")
  assert.equal(releaseStanding(entry("server", "0.15.67"), status), "none")
  assert.equal(releaseStanding(entry("shell", "0.13.27"), status), "installed")
  assert.equal(releaseStanding(entry("shell", "0.15.68"), status), "available", "a shell is never read against the server's number")
  assert.equal(releaseStanding(entry("server", "0.15.68"), { ...status, dev: true }), "none", "a source build names a commit")
  assert.equal(releaseStanding(entry("server", "0.15.68"), null), "none")
})

test("pendingSummaries lists the server releases an update spans, newest first, with a summary", () => {
  const entries = [
    entry("server", "0.15.70", "Seventy."),
    entry("shell", "0.13.28", "A shell."),
    entry("server", "0.15.69", "Sixty-nine."),
    entry("server", "0.15.68.1"),
    entry("server", "0.15.68", "Installed already."),
  ]
  assert.deepEqual(pendingSummaries(entries, "0.15.68", "0.15.69"), [{ version: "0.15.69", summary: "Sixty-nine." }])
  assert.deepEqual(pendingSummaries(entries, "0.15.68", "0.15.70").map((n) => n.version), ["0.15.70", "0.15.69"])
  assert.deepEqual(pendingSummaries(entries, undefined, "0.15.70"), [])
  // The popover draws each line as text, so it gets the plain one the list previews.
  assert.deepEqual(pendingSummaries([entry("server", "0.15.69", "Shortcuts get a `?` sheet.")], "0.15.68", "0.15.69"), [{ version: "0.15.69", summary: "Shortcuts get a ? sheet." }])
})

test("demoteHeadings moves every heading one level down, outside code fences only", () => {
  assert.equal(demoteHeadings("Intro\n\n## Fixed\n- x\n### Detail"), "Intro\n\n### Fixed\n- x\n#### Detail")
  assert.equal(demoteHeadings("```md\n## not a heading\n```\n## Real"), "```md\n## not a heading\n```\n### Real")
  assert.equal(demoteHeadings("#123 is a ref"), "#123 is a ref")
})

test("linkMentions links handles in prose and leaves code, emails, scopes and links alone", () => {
  assert.equal(linkMentions("(#140 by @mrlubos, x)"), "(#140 by [@mrlubos](https://github.com/mrlubos), x)")
  assert.equal(linkMentions("- @colinhacks ([#1](u))"), "- [@colinhacks](https://github.com/colinhacks) ([#1](u))")
  assert.equal(linkMentions("mail me@example.com"), "mail me@example.com")
  assert.equal(linkMentions("install @types/node"), "install @types/node")
  assert.equal(linkMentions("`@mrlubos` stays"), "`@mrlubos` stays")
  assert.equal(linkMentions("```\n@mrlubos\n```"), "```\n@mrlubos\n```")
  assert.equal(linkMentions("[@mrlubos](https://github.com/mrlubos)"), "[@mrlubos](https://github.com/mrlubos)")
  assert.equal(linkMentions("a @trailing-"), "a @trailing-")
})

test("releaseNotes drops the generated commit list and npm line, and links handles", () => {
  const body = "Intro by @a.\n\n## Fixed\n- x\n\n<details>\n<summary>All 3 commits</summary>\n\n- c1\n\n</details>\n\n**Full changelog**: [a...b](u)\n\nPublished to npm: https://www.npmjs.com/package/frizz/v/1.0.0\n"
  assert.equal(releaseNotes(body), "Intro by [@a](https://github.com/a).\n\n### Fixed\n- x\n\n**Full changelog**: [a...b](u)")
})

test("neighbors steps through one package's releases only", () => {
  const entries = [entry("server", "0.15.70"), entry("shell", "0.13.28"), entry("server", "0.15.69"), entry("server", "0.15.68")]
  assert.deepEqual(Object.values(neighbors(entries, entries[2]!)).map((e) => e?.version), ["0.15.70", "0.15.68"])
  assert.equal(neighbors(entries, entries[1]!).older, undefined)
})

test("plainSummary drops the Markdown a one-line preview cannot draw", () => {
  assert.equal(plainSummary("Shortcuts get a `?` sheet, **Update** works, see [the docs](https://x.y)."), "Shortcuts get a ? sheet, Update works, see the docs.")
})

test("releaseWhen reads a release from the last week as its age and an older one as its date", () => {
  const now = Date.parse("2026-12-03T15:00:00Z")
  assert.equal(releaseWhen("2026-12-03T15:00:00Z", now), "just now")
  assert.equal(releaseWhen("2026-12-03T14:59:30Z", now), "just now")
  assert.equal(releaseWhen("2026-12-03T14:00:00Z", now), "1h ago")
  assert.equal(releaseWhen("2026-12-03T12:25:00Z", now), "2h 35m ago", "two releases on one day no longer read alike")
  assert.equal(releaseWhen("2026-12-02T15:00:00Z", now), "1d ago")
  assert.equal(releaseWhen("2026-12-02T14:59:00Z", now), "1d ago")
  assert.equal(releaseWhen("2026-12-02T07:00:00Z", now), "1d 8h ago", "yesterday's releases keep their hours")
  assert.equal(releaseWhen("2026-12-02T03:00:00Z", now), "1d 12h ago")
  assert.equal(releaseWhen("2026-11-30T15:00:00Z", now), "3d ago")
  assert.equal(releaseWhen("2026-11-26T16:00:00Z", now), "6d 23h ago")
  const weekOld = new Date("2026-11-26T15:00:00Z")
  assert.equal(releaseWhen(weekOld.toISOString(), now), new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(weekOld))
  const lastYear = new Date("2025-12-20T12:00:00Z")
  assert.equal(releaseWhen(lastYear.toISOString(), now), new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(lastYear))
  assert.equal(releaseWhen(weekOld.toISOString(), now, true), new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(weekOld), "a release page always names the year")
  assert.equal(releaseWhen("2026-11-26T15:00:01Z", now), "6d 23h ago")
  assert.equal(releaseWhen("2026-12-03T14:00:00Z", now, true), "1h ago")
  assert.equal(releaseWhen("not a date", now), "not a date")
})

test("releaseInstant gives the exact time for a hover title", () => {
  assert.match(releaseInstant("2026-12-03T14:00:00Z") ?? "", /2026/)
  assert.equal(releaseInstant("not a date"), undefined)
})
