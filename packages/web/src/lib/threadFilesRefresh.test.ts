import { test } from "node:test"
import assert from "node:assert/strict"
import { QueryClient, focusManager, onlineManager } from "@tanstack/react-query"
import type { ThreadFiles } from "@frizz/shared"
import { DrawnRefreshGate, FILES_RETURN_STALE_MS, claimThreadFilesWrite, commitTranscriptPage, noteThreadFilesRead, onReturnToApp, refreshThreadFiles, refreshThreadFilesOnReturn, threadFilesTicket, ticketTranscriptPage } from "./threadFilesRefresh.ts"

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

// A page read a refetch replaced is never written to the cache, though it still runs to its end. It must
// not move the order past a groups-only read sent before it: that read would be dropped, and the rail
// would keep its old groups until some later read succeeded (Pullfrog on #223, 3ed7270).
test("a page read a refetch threw away does not drop a groups-only read sent before it", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const key = ["transcript", "c"]
  type Page = { messages: unknown[]; editedFiles?: { path: string }[] }
  qc.setQueryData<Page>(key, { messages: [], editedFiles: [{ path: "/repo/old.ts" }] })
  const listed = () => qc.getQueryData<Page>(key)?.editedFiles?.map((f) => f.path)

  // The page read as hooks.ts fetchTranscript makes it: a ticket when sent, a tag on what it returns,
  // and the claim left to the query's structuralSharing.
  const pages: { resolve(page: Page): void; reject(error: Error): void }[] = []
  const queryFn = async () => {
    const ticket = threadFilesTicket("c")
    const page = await new Promise<Page>((resolve, reject) => pages.push({ resolve, reject }))
    return ticketTranscriptPage({ ...page }, "c", ticket)
  }
  let groupsAnswer!: (files: ThreadFiles) => void
  const groupsOnly = refreshThreadFiles(qc, "c", () => new Promise<ThreadFiles>((resolve) => (groupsAnswer = resolve)))

  const first = qc.fetchQuery({ queryKey: key, queryFn, structuralSharing: commitTranscriptPage }).catch((error: unknown) => error)
  const replacement = qc.refetchQueries({ queryKey: key }) // cancels the first page read
  assert.equal(pages.length, 2)
  pages[1].reject(new Error("offline")) // and the read replacing it fails
  await replacement
  pages[0].resolve({ messages: [], editedFiles: [{ path: "/repo/discarded.ts" }] })
  await new Promise((resolve) => setTimeout(resolve, 0)) // the discarded read runs to its end
  assert.ok((await first) instanceof Error, "the first read was replaced, and React Query handed its caller the replacement's failure")
  assert.deepEqual(listed(), ["/repo/old.ts"], "the discarded page wrote nothing")

  groupsAnswer({ editedFiles: [{ path: "/repo/new.ts" }] as never })
  assert.equal(await groupsOnly, true, "the groups-only read still writes")
  assert.deepEqual(listed(), ["/repo/new.ts"])

  // A page that IS committed claims its place: a groups-only read sent before it then writes nothing.
  let staleAnswer!: (files: ThreadFiles) => void
  const stale = refreshThreadFiles(qc, "c", () => new Promise<ThreadFiles>((resolve) => (staleAnswer = resolve)))
  const committed = qc.refetchQueries({ queryKey: key })
  pages[2].resolve({ messages: [], editedFiles: [{ path: "/repo/page.ts" }] })
  await committed
  assert.deepEqual(listed(), ["/repo/page.ts"])
  staleAnswer({ editedFiles: [{ path: "/repo/stale.ts" }] as never })
  assert.equal(await stale, false)
  assert.deepEqual(listed(), ["/repo/page.ts"])
  qc.clear()
})

// The network coming back skips the transcript's read too (hooks.ts refetchOnReconnect), so a checkout
// changed while a foregrounded phone was offline is only seen if the rail reads its groups on that edge
// as well (Pullfrog on #223, 7daf17a).
test("a return to the app is the window regaining focus or the network coming back", () => {
  let returns = 0
  const off = onReturnToApp(() => returns++)
  try {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    assert.equal(returns, 1, "focus")
    onlineManager.setOnline(false)
    assert.equal(returns, 1, "going offline is no return")
    onlineManager.setOnline(true)
    assert.equal(returns, 2, "the network coming back")
  } finally {
    off()
    focusManager.setFocused(undefined)
    onlineManager.setOnline(true)
  }
  focusManager.setFocused(false)
  focusManager.setFocused(true)
  assert.equal(returns, 2, "nothing after the unsubscribe")
  focusManager.setFocused(undefined)
})

// A FULL WINDOW SLIDES ON EVERY CHANGE, AND EVERY MESSAGE KEEPS ITS OBJECT (2026-12-18). Past the server's 300
// messages each new one pushes one off the head, so every message moves one place up. The cache's sharing
// went by position, compared each message with its old neighbor and built every one again, after the
// socket's write had kept them all: every message on screen re-rendered on every change to a long running
// thread. The write here goes through the transcript query's own sharing, as every write does.
test("a change that slides a full window keeps every message the change did not touch", async () => {
  const { writeTranscriptPush } = await import("../api/transcript-push.ts")
  const qc = new QueryClient()
  qc.setQueryDefaults(["transcript"], { structuralSharing: commitTranscriptPage })
  const message = (i: number, text = `Step ${i}.`) => ({ sourceId: `m${i}`, role: "assistant", text, tools: [{ name: "Bash", detail: "sleep 1", status: "completed" }], parts: [{ kind: "text", text }], at: `2026-12-01T09:00:0${i}.000Z` })
  const wire = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  const read = () => (qc.getQueryData(["transcript", "t"]) as { messages: unknown[] }).messages
  writeTranscriptPush(qc, "t", { t: "transcript", slug: "t", messages: wire([0, 1, 2, 3, 4].map((i) => message(i))) } as never)
  const before = read()

  // m0 leaves the head, m5 arrives, and m4 is sent again with new words.
  writeTranscriptPush(qc, "t", { t: "transcript", slug: "t", messages: wire([message(1), message(2), message(3), message(4, "Step 4, done."), message(5)]) } as never)
  const after = read()
  assert.deepEqual(after.map((m) => (m as { sourceId: string }).sourceId), ["m1", "m2", "m3", "m4", "m5"])
  assert.equal(after[0], before[1])
  assert.equal(after[1], before[2])
  assert.equal(after[2], before[3])
  assert.notEqual(after[3], before[4], "the message that changed is a new object")
  assert.equal((after[3] as { text: string }).text, "Step 4, done.")
  assert.equal((after[3] as { tools: unknown }).tools, (before[4] as { tools: unknown }).tools, "…that keeps the calls it did not change")

  // A change that moves nothing keeps the list itself.
  writeTranscriptPush(qc, "t", { t: "transcript", slug: "t", messages: wire([message(1), message(2), message(3), message(4, "Step 4, done."), message(5)]) } as never)
  assert.equal(read(), after)
})
