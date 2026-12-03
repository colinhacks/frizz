import assert from "node:assert/strict"
import { test } from "node:test"
import { boardQueuedThread, type ThreadView } from "@frizz/shared"
import { consoleQueue } from "./consoleBoard.ts"
import { nextThreadNeedingYou } from "./mobileTriage.ts"

// A PINNED THREAD QUEUES ONLY ITS ASKS (maintainer 2026-11-06). Every board and All projects view lifts
// pinned threads into a Pinned band or tab, so a pinned plain report waits there unmarked while its asks
// and failures still queue. The server's half, which rest is a report, is board.derivePlainReport's;
// pinnedReports.e2e.test.ts drives the whole of it on a real stack.
const rest = (id: string, over: Partial<ThreadView> = {}): ThreadView =>
  ({ id, kind: "session", state: "open", runtime: "turn-idle", needsYou: true, ...over }) as ThreadView
const at = "2026-11-06T10:00:00.000Z"
const report = { plainReport: true }
const pin = { pinnedAt: at }

test("every board and All projects draws no card for a pinned thread's plain report, and one for everything else", () => {
  const pinnedReport = rest("pinned report", { ...report, ...pin })
  const pinnedAsk = rest("pinned ask", pin)
  const unpinnedReport = rest("unpinned report", report)
  assert.equal(boardQueuedThread(pinnedReport), false)
  assert.equal(boardQueuedThread(pinnedAsk), true, "an ask or a failure is no plain report")
  assert.equal(boardQueuedThread(unpinnedReport), true)
  assert.equal(boardQueuedThread(rest("not queued", { ...report, ...pin, needsYou: false })), false)
  assert.deepEqual(consoleQueue([pinnedReport, pinnedAsk, unpinnedReport], "fifo").map((t) => t.id).sort(), ["pinned ask", "unpinned report"])
})

test("the phone's Done loop passes over a pinned thread's report, and lands on its ask", () => {
  // From a pinned thread: off one, the loop stays off the shelf altogether (mobileTriage.test.ts).
  const threads = [
    rest("current", { pinnedAt: "2026-11-06T09:00:00.000Z" }),
    rest("pinned report", { ...report, ...pin }),
    rest("pinned ask", { pinnedAt: "2026-11-06T11:00:00.000Z", pendingAsk: { questions: [{ question: "?", options: [] }] } }),
  ]
  assert.equal(nextThreadNeedingYou(threads, "current", "fifo", {})?.id, "pinned ask")
  assert.equal(nextThreadNeedingYou(threads.slice(0, 2), "current", "fifo", {}), undefined)
})
