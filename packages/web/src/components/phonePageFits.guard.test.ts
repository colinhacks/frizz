import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"

// A PHONE PAGE THAT FITS ON THE SCREEN DOES NOT SCROLL (MobileBoard's EmptyStage has the whole story).
// iOS 26 Safari resolves the viewport heights (`100dvh`, and with them `svh`, `lvh`, `vh`) taller than what is
// on screen while its toolbar is expanded, so any phone page stretched to one had about 40px of scroll with
// everything in view: a Queue of two rows, the empty Pinned tab, a few projects (iPhone, 2026-12-01). It was
// fixed one tab at a time, by changing which unit, and came back on the next tab. Headless Chrome resolves
// every unit to the window, so no screenshot or e2e here can show it: these scans are the guard.
//
// Two rules. Nothing on a phone page sizes itself to the viewport, so the page is as tall as its content.
// And an empty state, which used to need that stretch to center itself, stands on EmptyStage, fixed between
// the header and the bar. If a scan fails on your change, follow the rule rather than narrowing the scan.

const read = (file: string) => readFileSync(new URL(`./${file}`, import.meta.url), "utf8")
const exists = (file: string) => existsSync(new URL(`./${file}`, import.meta.url))
/** A source's code, with its comments blanked so a comment that names a unit does not count. */
const code = (source: string) =>
  source.replace(/\{\/\*[^]*?\*\/\}/g, "").replace(/\/\*[^]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "")
/** One function's source, from its declaration to the next top-level one. */
const fn = (source: string, name: string) => {
  const start = source.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `${name} is where this guard expects it; update the guard if it moved`)
  const end = source.slice(start + 1).search(/\n(?:export )?(?:function|const) /)
  return source.slice(start, end < 0 ? undefined : start + 1 + end)
}
const VIEWPORT_HEIGHT = /\b(?:min-|max-)?h-(?:screen|dvh|svh|lvh)\b|\b\d+(?:\.\d+)?(?:d|s|l)?vh\b|\bh-\[[^\]]*vh[^\]]*\]/

test("no phone page sizes itself to the viewport", () => {
  const sources: Array<[string, string]> = [
    ["MobileBoard.tsx", read("MobileBoard.tsx")],
  ]
  for (const file of ["PinnedEmpty.tsx", "MobileProjectRows.tsx"]) if (exists(file)) sources.push([file, read(file)])
  // The phone's Projects page, wherever it lives.
  for (const file of ["ProjectGrid.tsx", "WelcomePage.tsx"]) {
    if (!exists(file)) continue
    const source = read(file)
    if (source.includes("function MobileProjectList(")) sources.push([`${file} MobileProjectList`, fn(source, "MobileProjectList")])
  }
  assert.ok(sources.some(([name]) => name.endsWith("MobileProjectList")), "the phone's Projects page was found")
  const offenders: string[] = []
  for (const [name, source] of sources) {
    code(source).split("\n").forEach((line) => {
      const hit = line.match(VIEWPORT_HEIGHT)
      if (hit) offenders.push(`${name}: ${hit[0]} in ${line.trim().slice(0, 100)}`)
    })
  }
  assert.deepEqual(offenders, [], "a phone page stretched to a viewport height scrolls on iOS Safari with everything in view")

  // The frame around the board: the desktop's stretches to the window, the phone's does not.
  const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8")
  const frame = app.match(/export const PHONE_FRAME = "([^"]*)"/)
  assert.ok(frame, "App.tsx names the phone's frame as PHONE_FRAME")
  assert.doesNotMatch(frame[1], VIEWPORT_HEIGHT, "the phone's page frame takes no viewport height")
  assert.match(app, /className=\{isMobile \? PHONE_FRAME : /, "the page frame uses PHONE_FRAME on a phone")
})

const files = ["MobileBoard.tsx", "PinnedEmpty.tsx"].filter(exists)

test("no phone board empty state centers itself in the list's flow", () => {
  const offenders: string[] = []
  for (const file of files) {
    read(file).split("\n").forEach((line, i) => {
      if (line.includes("data-empty-stage")) return
      if (/\bflex-1\b[^"`]*\bpb-24\b|\bpb-24\b[^"`]*\bflex-1\b/.test(line)) offenders.push(`${file}:${i + 1}`)
    })
  }
  assert.deepEqual(offenders, [], "an empty state in the list's flow rides iOS Safari's scroll range; wrap it in <EmptyStage>")
})

test("the stage is fixed between the header and the bar", () => {
  const board = read("MobileBoard.tsx")
  const stage = board.slice(board.indexOf("function EmptyStage("))
  const body = stage.slice(0, stage.indexOf("\n}\n"))
  assert.match(body, /className="fixed inset-x-0 /, "EmptyStage is fixed to the screen")
  assert.match(body, /top: UNDER_HEADER/, "it starts under the header")
  assert.match(body, /bottom: `calc\(\$\{BAR_PX\}px \+ env\(safe-area-inset-bottom\)\)`/, "it ends over the bar")
  // Every empty state the board draws goes through it.
  assert.match(board, /function EmptyBand\([^]*?<EmptyStage>/, "EmptyBand draws on the stage")
  if (exists("PinnedEmpty.tsx")) assert.match(board, /<EmptyStage><PinnedEmpty /, "the empty Pinned tab draws on the stage")
})
