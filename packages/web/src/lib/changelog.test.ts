import assert from "node:assert/strict"
import { test } from "node:test"
import type { ChangelogEntry } from "@frizz/shared"
import { compareVersions, demoteHeadings, pendingSummaries, releaseStanding } from "./changelog.ts"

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
})

test("demoteHeadings moves every heading one level down, outside code fences only", () => {
  assert.equal(demoteHeadings("Intro\n\n## Fixed\n- x\n### Detail"), "Intro\n\n### Fixed\n- x\n#### Detail")
  assert.equal(demoteHeadings("```md\n## not a heading\n```\n## Real"), "```md\n## not a heading\n```\n### Real")
  assert.equal(demoteHeadings("#123 is a ref"), "#123 is a ref")
})
