import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"

// A COMPONENT THAT SHOWS ONE THREAD READS IT WITH useThreadSnapshot (hooks.ts has the why): looked up on
// the TRACKED board — `threadBySlug(useBoard(), slug)`, `threadBySlug(snap.board, slug)` — the read makes
// proxy-compare wrap the threads array, and wrapping each new one walks a descriptor per slot, ~0.5ms of
// every delta at 5,000 threads, paid by whichever render reaches it first. One such lookup anywhere in a
// render that a delta triggers brings the whole cost back, and nothing on screen shows it, so the lookups
// that remain are listed here with the reason each is not on that path.

const src = fileURLToPath(new URL("./", import.meta.url))
const ALLOWED = new Map([
  // The phone's ⋯ sheet, open only while the operator holds it.
  ["components/MobileThreadActionsSheet.tsx", 1],
  // The session-less thread's doc drawer.
  ["components/ThreadDrawer.tsx", 1],
  // transcriptStaleTime: handed the live board (`store.board`), not a tracked view of it.
  ["hooks.ts", 1],
])

test("no component looks a thread up on the tracked board, outside the listed few", () => {
  const found = new Map<string, number>()
  for (const file of globSync("**/*.{ts,tsx}", { cwd: src }).map((f) => f.split("\\").join("/"))) {
    if (/\.test\.tsx?$/.test(file) || /-fixture\.tsx$/.test(file) || file === "store.ts") continue
    const lines = readFileSync(`${src}/${file}`, "utf8").split("\n").filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line))
    const n = lines.filter((line) => /threadBySlug\(\s*(?:board\b|snap\.board|useSnapshot\()|resolveThreadRoute\(\s*(?:board|snap\.board)\b[^)]*threadBySlug/.test(line)).length
    if (n > 0) found.set(file, n)
  }
  assert.deepEqual([...found].sort(), [...ALLOWED].sort())
})

// NOR DOES ONE WALK THE TRACKED BOARD'S THREADS (hooks.ts: "Never walk `board.threads`"). A walk through the
// tracking view records a read per thread, per render, and the walker re-renders on every delta to any of
// them; a list reads useBoardThreads() instead. The rule had no check until a status list broke it
// (StatusListView, `board?.threads`, until 2026-12-18). Only files that hold the tracked board are read, so a
// plain board passed to a helper is not this; `store.board`, the live store a callback reads, is not either.
const TRACKED_THREADS_WALK = /(?<![\w.])(?:board|snap\.board|useBoard\(\)|useSnapshot\(store\)\.board)[?!]?\.threads\b/

test("no component walks the tracked board's threads", () => {
  const found: string[] = []
  for (const file of globSync("**/*.{ts,tsx}", { cwd: src }).map((f) => f.split("\\").join("/"))) {
    if (/\.test\.tsx?$/.test(file) || /-fixture\.tsx$/.test(file) || file === "store.ts") continue
    const text = readFileSync(`${src}/${file}`, "utf8")
    if (!/\buseBoard\(\)|useSnapshot\(store\)/.test(text)) continue
    text.split("\n").forEach((line, i) => {
      if (!/^\s*(?:\/\/|\/?\*)/.test(line) && TRACKED_THREADS_WALK.test(line)) found.push(`${file}:${i + 1}`)
    })
  }
  assert.deepEqual(found, [])
})
