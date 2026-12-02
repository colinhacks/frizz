import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, test } from "node:test"
import { createChangelogReader, parseReleaseTag, releaseSummary } from "./changelog.ts"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function cachePath(): string {
  const dir = mkdtempSync(join(tmpdir(), "frizz-changelog-"))
  dirs.push(dir)
  return join(dir, "changelog.json")
}

const release = (tag: string, at: string, body = "") => ({ tag_name: tag, published_at: at, html_url: `https://github.com/colinhacks/frizz/releases/tag/${tag}`, body })

function github(pages: unknown[][], opts: { etag?: string } = {}) {
  const calls: { url: string; headers: Record<string, string> }[] = []
  const request = (async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    calls.push({ url, headers })
    if (opts.etag && headers["if-none-match"] === opts.etag) return new Response(null, { status: 304 })
    const page = Number(new URL(url).searchParams.get("page") ?? "1")
    const link = page < pages.length ? `<https://api.github.com/repos/colinhacks/frizz/releases?per_page=100&page=${page + 1}>; rel="next"` : ""
    return new Response(JSON.stringify(pages[page - 1] ?? []), { status: 200, headers: { ...(opts.etag ? { etag: opts.etag } : {}), ...(link ? { link } : {}) } })
  }) as typeof fetch
  return { calls, request }
}

describe("parseReleaseTag", () => {
  test("splits the two tag families and skips the rest", () => {
    assert.deepEqual(parseReleaseTag("frizz-server-v0.15.68"), { package: "server", version: "0.15.68" })
    assert.deepEqual(parseReleaseTag("v0.13.27"), { package: "shell", version: "0.13.27" })
    assert.equal(parseReleaseTag("nightly"), undefined)
    assert.equal(parseReleaseTag("frizz-server-0.15.68"), undefined)
  })
})

describe("releaseSummary", () => {
  test("is the opening paragraph when the notes open with prose", () => {
    assert.equal(releaseSummary("The launcher adds checks\nand more.\n\n## Updates\n- x"), "The launcher adds checks and more.")
  })
  test("is absent when the notes open with a heading, list or HTML", () => {
    for (const body of ["## Fixed\n- x", "- x\n- y", "<details>x</details>", ""]) assert.equal(releaseSummary(body), undefined)
  })
})

describe("createChangelogReader", () => {
  test("walks every page the first time, newest first, skipping drafts and other tags", async () => {
    const gh = github([
      [release("frizz-server-v0.15.68", "2026-12-02T03:15:18Z", "Server notes.\n\n- a"), release("v0.13.27", "2026-12-02T03:15:25Z"), { ...release("v9.9.9", "2026-12-03T00:00:00Z"), draft: true }],
      [release("frizz-server-v0.15.1", "2026-10-01T00:00:00Z"), release("something-else", "2026-10-02T00:00:00Z")],
    ])
    const reader = createChangelogReader({ request: gh.request, cachePath: cachePath(), token: async () => undefined, now: () => 1_000 })
    const result = await reader.read()
    assert.equal(gh.calls.length, 2)
    assert.deepEqual(result.entries.map((e) => `${e.package}@${e.version}`), ["shell@0.13.27", "server@0.15.68", "server@0.15.1"])
    assert.equal(result.entries[1]!.summary, "Server notes.")
    assert.equal(result.fetchedAt, 1_000)
    assert.equal(result.error, undefined)
  })

  test("answers from the cache for an hour, then revalidates page 1 with the ETag", async () => {
    const path = cachePath()
    const gh = github([[release("frizz-server-v0.15.68", "2026-12-02T03:15:18Z")]], { etag: '"abc"' })
    let clock = 0
    const reader = createChangelogReader({ request: gh.request, cachePath: path, token: async () => undefined, now: () => clock })
    await reader.read()
    clock = 30 * 60_000
    await reader.read()
    assert.equal(gh.calls.length, 1, "fresh for an hour")
    clock = 61 * 60_000
    const later = await reader.read()
    assert.equal(gh.calls.length, 2)
    assert.equal(gh.calls[1]!.headers["if-none-match"], '"abc"')
    assert.equal(later.entries.length, 1)
    assert.equal(later.fetchedAt, clock)
    // A second process reads the same file.
    const other = createChangelogReader({ request: gh.request, cachePath: path, token: async () => undefined, now: () => clock })
    assert.equal((await other.read()).entries.length, 1)
    assert.equal(gh.calls.length, 2)
  })

  test("a wanted version the cache lacks refetches early, at most every five minutes", async () => {
    const gh = github([[release("frizz-server-v0.15.68", "2026-12-02T03:15:18Z")]])
    let clock = 0
    const reader = createChangelogReader({ request: gh.request, cachePath: cachePath(), token: async () => undefined, now: () => clock })
    await reader.read()
    clock = 60_000
    await reader.read({ want: "0.15.69" })
    assert.equal(gh.calls.length, 1, "throttled")
    clock = 6 * 60_000
    await reader.read({ want: "0.15.69" })
    assert.equal(gh.calls.length, 2)
    await reader.read({ want: "0.15.68" })
    assert.equal(gh.calls.length, 2, "a version it holds asks nothing")
  })

  test("offline, it answers with the cache and says why", async () => {
    let up = true
    const gh = github([[release("frizz-server-v0.15.68", "2026-12-02T03:15:18Z")]])
    const request = (async (url: string, init?: RequestInit) => {
      if (!up) throw new TypeError("fetch failed")
      return gh.request(url, init)
    }) as typeof fetch
    let clock = 0
    const reader = createChangelogReader({ request, cachePath: cachePath(), token: async () => undefined, now: () => clock })
    await reader.read()
    up = false
    clock = 2 * 60 * 60_000
    const result = await reader.read()
    assert.equal(result.entries.length, 1)
    assert.match(result.error ?? "", /Couldn't reach GitHub: fetch failed/)
    // The throttled reads that follow answer from the same cache, and still say why.
    clock += 60_000
    assert.match((await reader.read()).error ?? "", /Couldn't reach GitHub/)
    // Until a look succeeds.
    up = true
    clock += 5 * 60_000
    assert.equal((await reader.read()).error, undefined)
  })

  test("a first fetch that fails says why on every read, with nothing cached", async () => {
    let clock = 0
    const request = (async () => { throw new TypeError("fetch failed") }) as typeof fetch
    const reader = createChangelogReader({ request, cachePath: cachePath(), token: async () => undefined, now: () => clock })
    assert.match((await reader.read()).error ?? "", /fetch failed/)
    clock = 60_000
    const again = await reader.read()
    assert.equal(again.entries.length, 0)
    assert.match(again.error ?? "", /fetch failed/)
  })

  test("sends a token when one is held", async () => {
    const gh = github([[]])
    const reader = createChangelogReader({ request: gh.request, cachePath: cachePath(), token: async () => "t0k" })
    await reader.read()
    assert.equal(gh.calls[0]!.headers.authorization, "Bearer t0k")
  })
})
