import assert from "node:assert/strict"
import { test } from "node:test"
import type { ThreadView } from "@frizz/shared"
import { frontmatterStatusRows } from "./StatusListView.tsx"

// A frontmatter status list (`/status/active`, …) must not change as the Done list pages. A session's
// `status` is the server's placeholder "active", Done sessions included, and the board holds only the
// newest Done threads (lib/doneHistory.ts), so the list left them in and grew with every page read
// (Pullfrog on #224). Done sessions are the Done list's; this one holds open threads and legacy rows.

const row = (id: string, over: Partial<ThreadView>): ThreadView => ({ id, title: id, status: "active", dependsOn: [], ...over }) as unknown as ThreadView

test("a status list holds open sessions and legacy rows, never a Done session, however many are loaded", () => {
  const open = row("open", { kind: "session", state: "open" })
  const legacy = row("legacy", { kind: "legacy", archived: true })
  const done = (id: string) => row(id, { kind: "session", state: "archived", archived: true })
  const window = [open, legacy, done("d1")]
  const paged = [...window, done("d2"), done("d3")]
  const ids = (threads: ThreadView[]) => threads.map((t) => t.id).sort()
  assert.deepEqual(ids(frontmatterStatusRows(window, "active")), ["legacy", "open"])
  assert.deepEqual(ids(frontmatterStatusRows(paged, "active")), ["legacy", "open"], "paging Done changes nothing")
  assert.deepEqual(ids(frontmatterStatusRows(paged, "blocked")), [])
})
