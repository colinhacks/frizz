import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

// A RAIL ROW SKIPS A DELTA THAT MOVES ONLY FIELDS IT NEVER DRAWS (Sidebar.tsx UNDRAWN_ROW_FIELDS): a running
// thread's last words and live tool, patched several times a second. The skip is right only while nothing the
// row draws reads them, so this reads the row's own sources (Sidebar.tsx, every module of this package it
// imports, and the shared helpers they lean on) and fails on a read of one. A row that starts drawing one has
// to come off the list in the same change, or it would draw a stale value.
const here = dirname(fileURLToPath(import.meta.url))
const sidebar = resolve(here, "Sidebar.tsx")
const shared = resolve(here, "../../../shared/src/index.ts")

function rowSources(): string[] {
  const source = readFileSync(sidebar, "utf8")
  const local = [...source.matchAll(/from "(\.\.?\/[^"]+)"/g)].map((m) => resolve(here, m[1]!)).filter((path) => existsSync(path))
  return [sidebar, ...local, shared]
}

test("nothing a rail row draws reads a field its memo passes by", async () => {
  const { UNDRAWN_ROW_FIELDS } = await import("./Sidebar.tsx")
  const sources = rowSources()
  // The scan reaches the modules the row's state comes from, or it proves nothing.
  for (const needed of ["groups.ts", "Tooltip.tsx", "ChildOpRow.tsx"]) assert.ok(sources.some((path) => path.endsWith(`/${needed}`)), needed)
  const reads: string[] = []
  for (const path of sources) {
    const text = readFileSync(path, "utf8")
    for (const field of UNDRAWN_ROW_FIELDS) {
      if (new RegExp(`\\.${field}\\b|\\[["'\`]${field}["'\`]\\]|\\b${field}\\s*[,}]\\s*=`).test(text)) reads.push(`${path.slice(path.indexOf("packages/"))}: ${field}`)
    }
  }
  assert.deepEqual(reads, [])
})

// The rest instants are passed by only on a row that draws no rest time, so the row may read them in one place:
// RestedAge, through lastActiveLabelAt (groups.ts), which a row without the column never mounts.
test("a rail row reads its rest instants only in the rest-time column", () => {
  const source = readFileSync(sidebar, "utf8")
  assert.deepEqual(source.match(/\.(lastActivityAt|lastAssistantAt)\b/g) ?? [], [], "no direct read in Sidebar.tsx")
  const restedAge = /function RestedAge\([\s\S]*?\n}\n/.exec(source)?.[0] ?? ""
  assert.ok(restedAge.includes("lastActiveLabelAt("), "RestedAge dates the row")
  assert.equal(source.split("lastActiveLabelAt(").length - 1, 1, "and nothing else in the row calls it")
})
