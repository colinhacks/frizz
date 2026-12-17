// The whole seam, with the real indexing process: the setting starts and stops it, the server hands it a
// project's transcripts, it reads them through their folds, and a query comes back over its channel.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { appendFileSync, chmodSync, existsSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { writeMachineSettings } from "./settings.ts"
import { sourceKey, type IndexSource } from "./transcript-search-index.ts"
import { transcriptIndexPath, transcriptSearchFor } from "./transcript-search.ts"

const claudeLine = (role: "user" | "assistant", text: string, at: string) =>
  JSON.stringify(role === "user"
    ? { type: "user", timestamp: at, message: { role: "user", content: text } }
    : { type: "assistant", timestamp: at, message: { id: `m-${at}`, content: [{ type: "text", text }] } }) + "\n"

async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, what: string, timeoutMs = 30_000): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (ok(value)) return value
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}; last saw ${JSON.stringify(value)}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const setSearch = (home: string, on: boolean) => writeMachineSettings({ transcriptSearch: on } as Parameters<typeof writeMachineSettings>[0], home)

test("turned on, the indexer reads a project's transcripts and answers; turned off, it stops and the index is deleted", async () => {
  const home = mkdtempSync(join(tmpdir(), "frizz-search-home-"))
  const transcripts = mkdtempSync(join(tmpdir(), "frizz-search-transcripts-"))
  const alphaPath = join(transcripts, "alpha.jsonl")
  const betaPath = join(transcripts, "beta.jsonl")
  writeFileSync(alphaPath, claudeLine("user", "Why does the keychain dialog appear on a sandbox home?", "2026-12-16T00:00:00.000Z") + claudeLine("assistant", "Chrome started without the mock keychain flag.", "2026-12-16T00:00:01.000Z"))
  writeFileSync(betaPath, claudeLine("user", "Make the flaky upload retry with backoff", "2026-12-16T00:00:00.000Z"))
  const source = (slug: string, path: string): IndexSource => ({ key: sourceKey("p1", slug), projectId: "p1", slug, kind: "thread", backend: "claude", path, prefix: `claude:${slug}` })
  let listed = [source("alpha", alphaPath), source("beta", betaPath)]

  const search = transcriptSearchFor(home)
  const detach = search.attach({ projectId: "p1", sources: async () => listed })
  const ask = (query: string) => search.search({ projects: ["p1"], query, limit: 10 })
  try {
    assert.equal(search.enabled(), false)
    assert.deepEqual(search.status(), { state: "off" })
    assert.equal(await ask("keychain"), undefined, "off answers nothing")
    assert.equal(existsSync(transcriptIndexPath(home)), false)

    setSearch(home, true)
    await until(() => search.status(), (s) => s.state === "ready", "the first pass")
    const found = await ask("keychain dialog")
    assert.deepEqual(found?.hits.map((h) => [h.slug, h.role]), [["alpha", "human"]])
    assert.ok(existsSync(transcriptIndexPath(home)))

    // A transcript that grew is read again on the next sync. Its mtime is set back past the window in
    // which a file still being written is left alone.
    appendFileSync(alphaPath, claudeLine("assistant", "The zebra flag fixed it.", "2026-12-16T00:00:02.000Z"))
    const past = new Date(Date.now() - 120_000)
    utimesSync(alphaPath, past, past)
    await search.syncNow()
    assert.equal((await ask("zebra"))?.hits[0]?.slug, "alpha", "the appended message is found once its pass ends")

    // The reading is done in a process of its own, gone once its batch is read.
    const readers = () => execFileSync("ps", ["-Ao", "command"], { encoding: "utf8" }).split("\n").filter((line) => line.includes("transcript-search-reader") && line.includes(home))
    await until(readers, (lines) => lines.length === 0, "the reader to exit")

    // A file that does not read keeps what it said: here one the server may not open any more, which is
    // tried again on the next pass.
    appendFileSync(alphaPath, claudeLine("assistant", "One more line.", "2026-12-16T00:00:03.000Z"))
    utimesSync(alphaPath, past, past)
    chmodSync(alphaPath, 0)
    await search.syncNow()
    assert.equal((await ask("zebra"))?.hits[0]?.slug, "alpha", "an unreadable file keeps its rows")
    chmodSync(alphaPath, 0o644)

    // A file gone from under its listed name (a Codex rollout compressed in place) keeps its rows too.
    const movedPath = join(transcripts, "alpha-moved.jsonl")
    renameSync(alphaPath, movedPath)
    await search.syncNow()
    assert.equal((await ask("zebra"))?.hits[0]?.slug, "alpha", "a vanished file keeps its rows")
    renameSync(movedPath, alphaPath)

    // A thread the project no longer lists drops out.
    listed = [source("alpha", alphaPath)]
    await search.syncNow()
    assert.equal((await ask("upload backoff"))?.total, 0, "the dropped thread is gone once its pass ends")

    setSearch(home, false)
    assert.equal(search.enabled(), false)
    assert.equal(await ask("zebra"), undefined)
    await until(() => existsSync(transcriptIndexPath(home)), (exists) => !exists, "the index file to be deleted")
  } finally {
    detach()
    rmSync(home, { recursive: true, force: true })
    rmSync(transcripts, { recursive: true, force: true })
  }
})
