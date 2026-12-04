import { test } from "node:test"
import assert from "node:assert/strict"
import { QueryClient } from "@tanstack/react-query"
import type { ThreadFiles } from "@frizz/shared"
import { DrawnRefreshGate, FILES_RETURN_STALE_MS, claimThreadFilesWrite, noteThreadFilesRead, refreshThreadFiles, refreshThreadFilesOnReturn, threadFilesTicket } from "./threadFilesRefresh.ts"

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

// The rail's edges (a file-changing tool call landing, a turn ending) read the groups alone too. They
// re-read the whole transcript page until 2026-12-04: the full window again on every edit.
test("an edge reads the file groups alone, whatever their age, and never refetches the transcript", async () => {
  const qc = new QueryClient()
  const messages = [{ role: "assistant", text: "wrote it" }]
  let pageReads = 0
  qc.setQueryDefaults(["transcript", "e"], { queryFn: async () => (pageReads++, { messages: [] }) })
  qc.setQueryData(["transcript", "e"], { messages, editedFiles: [] }, { updatedAt: 2_000 })
  const reads: string[] = []
  const read = async (key: string): Promise<ThreadFiles> => (reads.push(key), { editedFiles: [{ path: "/repo/new.ts" }] as never })

  noteThreadFilesRead("e") // a page read a moment ago: an edge reads anyway, because the edge is news
  assert.equal(await refreshThreadFiles(qc, "e", read), true)
  assert.equal(await refreshThreadFiles(qc, "e", read), true)
  assert.deepEqual(reads, ["e", "e"])
  assert.equal(pageReads, 0, "the transcript page is not read")
  const data = qc.getQueryData<{ messages: unknown[]; editedFiles?: { path: string }[] }>(["transcript", "e"])
  assert.equal(data?.messages, messages)
  assert.equal(data?.editedFiles?.[0]?.path, "/repo/new.ts")
  assert.equal(qc.getQueryState(["transcript", "e"])?.dataUpdatedAt, 2_000)

  // An edge's read counts toward a return's staleness: a return right after it reads nothing.
  assert.equal(await refreshThreadFilesOnReturn(qc, "e", { fedBySocket: () => true, read }), false)
  assert.equal(await refreshThreadFiles(qc, "uncached-edge", read), false)
  qc.clear()
})

// The full-screen page mounts the rail in a side pane that is hidden below the split width, so on a phone
// it is mounted and never drawn. Its reads are owed instead of made, and paid once when it is drawn.
test("a rail that is mounted but not drawn owes its reads, and pays them once when it is drawn", () => {
  let drawn = false
  let refreshes = 0
  const refresh = () => void refreshes++
  const gate = new DrawnRefreshGate(() => drawn)

  gate.run(refresh)
  gate.run(refresh)
  gate.settle(refresh) // the box changed while still hidden
  assert.equal(refreshes, 0, "nothing is read for a rail nobody sees")

  drawn = true
  gate.settle(refresh)
  assert.equal(refreshes, 1, "drawn: one read for every edge that went by")
  gate.settle(refresh)
  assert.equal(refreshes, 1, "and not again on the next resize")

  gate.run(refresh)
  assert.equal(refreshes, 2, "a drawn rail reads on the edge itself")

  drawn = false
  gate.run(refresh)
  gate.reset() // another thread: its own page read brings its groups
  drawn = true
  gate.settle(refresh)
  assert.equal(refreshes, 2)
})

// A return's read still in flight when the turn ends: the turn-end read is sent second and lands first. The
// return's older groups must not land on top of it (Pullfrog on #223, 2d93fdf).
test("of two overlapping reads of a thread's groups, the one sent last wins, whichever lands last", async () => {
  const qc = new QueryClient()
  qc.setQueryData(["transcript", "o"], { messages: [], editedFiles: [] })
  const pending: { resolve(files: ThreadFiles): void }[] = []
  const read = () => new Promise<ThreadFiles>((resolve) => pending.push({ resolve }))
  const listed = () => qc.getQueryData<{ editedFiles?: { path: string }[] }>(["transcript", "o"])?.editedFiles?.map((f) => f.path)

  const onReturn = refreshThreadFilesOnReturn(qc, "o", { fedBySocket: () => true, read })
  const onTurnEnd = refreshThreadFiles(qc, "o", read)
  assert.equal(pending.length, 2)
  pending[1].resolve({ editedFiles: [{ path: "/repo/a.ts" }, { path: "/repo/b.ts" }] as never })
  assert.equal(await onTurnEnd, true)
  pending[0].resolve({ editedFiles: [{ path: "/repo/a.ts" }] as never })
  assert.equal(await onReturn, false, "the older read lands last and writes nothing")
  assert.deepEqual(listed(), ["/repo/a.ts", "/repo/b.ts"])

  // In order, each writes; and the page read takes its place in the same order (hooks.ts fetchTranscript).
  const page = threadFilesTicket("o")
  const later = refreshThreadFiles(qc, "o", read)
  pending[2].resolve({ editedFiles: [{ path: "/repo/c.ts" }] as never })
  assert.equal(await later, true)
  assert.equal(claimThreadFilesWrite("o", page), false, "a page sent before that read keeps the read's groups")
  assert.equal(claimThreadFilesWrite("o", threadFilesTicket("o")), true, "a page sent after it writes its own")
  qc.clear()
})
