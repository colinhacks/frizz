import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Database } from "./sqlite.ts"
import { ftsQuery, openTranscriptIndex, SCHEMA_VERSION, sourceKey, threadScore, unmark, type IndexSource, type SearchRow } from "./transcript-search-index.ts"

const tempIndex = () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-search-index-"))
  return { path: join(dir, "index.sqlite"), done: () => rmSync(dir, { recursive: true, force: true }) }
}

const source = (projectId: string, slug: string, kind: IndexSource["kind"] = "thread"): IndexSource => ({
  key: sourceKey(projectId, slug), projectId, slug, kind, backend: "claude", path: `/transcripts/${slug}.jsonl`, prefix: `claude:${slug}`,
})
const file = { fileKey: "1:2:3", size: 10, mtimeMs: 1, indexedAtMs: 1 }
const said = (text: string, extra: Partial<SearchRow> = {}): SearchRow => ({ role: "agent", text, ...extra })

test("a query is every word as a prefix, quoted, with two-letter words whole and single letters dropped", () => {
  assert.equal(ftsQuery("Keychain dialog"), `"keychain"* "dialog"*`)
  assert.equal(ftsQuery("ci green"), `"ci" "green"*`)
  assert.equal(ftsQuery("a scroll"), `"scroll"*`)
  // Nothing typed is FTS5 syntax: operators, quotes, stars and column filters are just separators.
  assert.equal(ftsQuery(`"text": NOT -main* OR`), `"text"* "not"* "main"* "or"`)
  assert.equal(ftsQuery("FOREIGN_KEPT_AT_REST_MS"), `"foreign"* "kept"* "at" "rest"* "ms"`)
  assert.equal(ftsQuery("café"), `"café"*`)
  assert.equal(ftsQuery("a"), undefined)
  assert.equal(ftsQuery("  ?! "), undefined)
})

test("a snippet loses its marks and keeps where the matched words were", () => {
  const { text, marks } = unmark("…the \uE000keychain\uE001\n  dialog \uE000again\uE001…")
  assert.equal(text, "…the keychain dialog again…")
  assert.deepEqual(marks.map(([a, b]) => text.slice(a, b)), ["keychain", "again"])
  const plain = unmark("**Fixed** — pass `--use-\uE000mock\uE001-keychain`, snake_case and a*b stay")
  assert.equal(plain.text, "Fixed — pass --use-mock-keychain, snake_case and a*b stay")
  assert.deepEqual(plain.marks.map(([a, b]) => plain.text.slice(a, b)), ["mock"])
})

test("a search finds threads by their messages, one hit per thread with its own best message's snippet", () => {
  const box = tempIndex()
  const index = openTranscriptIndex(box.path)
  try {
    index.replace(source("p1", "alpha"), [said("We fixed the keychain dialog on a sandbox home", { sourceId: "claude:alpha:10", at: "2026-12-10T00:00:00.000Z" }), said("unrelated")], file)
    index.replace(source("p1", "beta"), [said("A keychain prompt appeared when Chrome started", { sourceId: "claude:beta:20", role: "human" })], file)
    index.replace(source("p2", "gamma"), [said("keychain in another project")], file)

    const found = index.search("keychain", { projects: ["p1"], limit: 10 })
    assert.equal(found.total, 2, "the other project's thread is not searched")
    const bySlug = new Map(found.hits.map((h) => [h.slug, h]))
    // Each hit's snippet is ITS message: a REAL-bound rowid once made every hit show the first match.
    assert.match(bySlug.get("alpha")!.snippet, /sandbox home/)
    assert.match(bySlug.get("beta")!.snippet, /Chrome started/)
    assert.equal(bySlug.get("beta")!.role, "human")
    assert.equal(bySlug.get("alpha")!.sourceId, "claude:alpha:10")
    const alpha = bySlug.get("alpha")!
    assert.deepEqual(alpha.marks.map(([a, b]) => alpha.snippet.slice(a, b)), ["keychain"])

    assert.equal(index.search("keychain", { projects: ["p1", "p2"], limit: 10 }).total, 3)
    assert.equal(index.search("keych dial", { projects: ["p1"], limit: 10 }).hits[0]?.slug, "alpha", "words are prefixes, in any order")
    assert.equal(index.search("dialog keychain", { projects: ["p1"], limit: 10 }).total, 1)
    assert.equal(index.search("x", { projects: ["p1"], limit: 10 }).total, 0)

    const page = index.search("keychain", { projects: ["p1", "p2"], limit: 2, offset: 2 })
    assert.equal(page.hits.length, 1)
    assert.equal(page.total, 3)
  } finally {
    index.close()
    box.done()
  }
})

test("reindexing a source replaces its messages, and removing one drops them", () => {
  const box = tempIndex()
  const index = openTranscriptIndex(box.path)
  try {
    index.replace(source("p1", "alpha"), [said("first draft of the resolver")], file)
    index.replace(source("p1", "alpha"), [said("second draft of the resolver"), said("resolver cache fix")], { ...file, size: 20 })
    assert.equal(index.search("first", { projects: ["p1"], limit: 10 }).total, 0)
    const found = index.search("resolver", { projects: ["p1"], limit: 10 })
    assert.equal(found.total, 1)
    assert.equal(found.hits[0].matches, 2)
    assert.equal(index.sources().get(sourceKey("p1", "alpha"))?.size, 20)
    assert.deepEqual(index.stats(), { sources: 1, messages: 2 })

    index.remove([sourceKey("p1", "alpha")])
    assert.equal(index.search("resolver", { projects: ["p1"], limit: 10 }).total, 0)
    assert.deepEqual(index.stats(), { sources: 0, messages: 0 })
  } finally {
    index.close()
    box.done()
  }
})

test("an equally good match ranks higher the more recent it is", () => {
  const now = Date.parse("2026-12-17T00:00:00.000Z")
  const day = 86_400_000
  assert.ok(threadScore(-5, 1, now - day, now) < threadScore(-5, 1, now - 200 * day, now))
  assert.ok(threadScore(-5, 4, now, now) < threadScore(-5, 1, now, now), "more matching messages rank higher")

  const box = tempIndex()
  const index = openTranscriptIndex(box.path)
  try {
    index.replace(source("p1", "old"), [said("the upload retries with backoff", { at: new Date(now - 300 * day).toISOString() })], file)
    index.replace(source("p1", "new"), [said("the upload retries with backoff", { at: new Date(now - day).toISOString() })], file)
    assert.deepEqual(index.search("upload backoff", { projects: ["p1"], limit: 10, nowMs: now }).hits.map((h) => h.slug), ["new", "old"])
  } finally {
    index.close()
    box.done()
  }
})

test("an index written under another schema is emptied and rebuilt", () => {
  const box = tempIndex()
  try {
    const first = openTranscriptIndex(box.path)
    first.replace(source("p1", "alpha"), [said("kept until the schema moves")], file)
    first.close()
    const db = new Database(box.path)
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema'").run(String(SCHEMA_VERSION + 100))
    db.close()
    const reopened = openTranscriptIndex(box.path)
    assert.deepEqual(reopened.stats(), { sources: 0, messages: 0 })
    reopened.close()
  } finally {
    box.done()
  }
})
