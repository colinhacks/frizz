import { test } from "node:test"
import assert from "node:assert/strict"
import { QueryClient } from "@tanstack/react-query"
import type { ThreadFiles } from "@frizz/shared"
import { FILES_RETURN_STALE_MS, noteThreadFilesRead, refreshThreadFilesOnReturn } from "./threadFilesRefresh.ts"

// A return to the app on a thread the socket pushes skips the page's focus read (it would be the whole
// window again), so the rail's file groups — which ride only that read — are refreshed by a read of their
// own. A file edited in a terminal moves no message, so nothing else would ever list it.

test("a return to a socket-fed thread refreshes the rail's file groups alone, keeping the messages and their stamp", async () => {
  const qc = new QueryClient()
  const messages = [{ role: "assistant", text: "hi" }]
  qc.setQueryData(["transcript", "t"], { messages, editedFiles: [{ path: "/repo/old.ts" }] }, { updatedAt: 1_000 })
  let now = 100_000
  let fed = false
  const reads: string[] = []
  let answer: ThreadFiles = { editedFiles: [{ path: "/repo/old.ts" }] as never, worktreeChanges: [{ root: "/wt", files: [{ path: "/wt/terminal.ts", status: "added" }] }] as never }
  const deps = { fedBySocket: () => fed, read: async (key: string) => (reads.push(key), answer), now: () => now }

  // Not pushed by the socket: the page's own focus read runs, and this reads nothing.
  assert.equal(await refreshThreadFilesOnReturn(qc, "t", deps), false)
  assert.deepEqual(reads, [])

  fed = true
  assert.equal(await refreshThreadFilesOnReturn(qc, "t", deps), true)
  assert.deepEqual(reads, ["t"])
  const data = qc.getQueryData<{ messages: unknown[]; worktreeChanges?: { files: { path: string }[] }[] }>(["transcript", "t"])
  assert.equal(data?.messages, messages, "the messages are the ones the socket left there")
  assert.equal(data?.worktreeChanges?.[0]?.files[0]?.path, "/wt/terminal.ts", "the file edited outside the transcript is listed")
  assert.equal(qc.getQueryState(["transcript", "t"])?.dataUpdatedAt, 1_000, "and the messages' confirmation stamp is not moved")

  // As often as the page read ran on focus: not again within its staleness, nor right after a page read.
  now += FILES_RETURN_STALE_MS - 1
  assert.equal(await refreshThreadFilesOnReturn(qc, "t", deps), false)
  now += 1
  noteThreadFilesRead("t", now)
  assert.equal(await refreshThreadFilesOnReturn(qc, "t", deps), false)
  now += FILES_RETURN_STALE_MS
  answer = { editedFiles: [] }
  assert.equal(await refreshThreadFilesOnReturn(qc, "t", deps), true)
  assert.equal(qc.getQueryData<{ worktreeChanges?: unknown }>(["transcript", "t"])?.worktreeChanges, undefined, "a group the server no longer sends goes")

  // A failed read leaves the next return free to try; nothing cached, nothing to merge into.
  now += FILES_RETURN_STALE_MS
  assert.equal(await refreshThreadFilesOnReturn(qc, "t", { ...deps, read: async () => { throw new Error("offline") } }), false)
  assert.equal(await refreshThreadFilesOnReturn(qc, "t", deps), true)
  assert.equal(await refreshThreadFilesOnReturn(qc, "uncached", deps), false)
  qc.clear()
})
