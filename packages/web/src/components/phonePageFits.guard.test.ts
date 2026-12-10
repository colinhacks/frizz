import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

// A PHONE PAGE THAT FITS ON THE SCREEN DOES NOT SCROLL (MobileBoard's EmptyStage has the whole story).
// iOS 26 Safari resolves the viewport heights (`100dvh`, and with them `svh`, `lvh`, `vh`) taller than what is
// on screen while its toolbar is expanded, so any phone page stretched to one had about 40px of scroll with
// everything in view: a Queue of two rows, the empty Pinned tab (a tab until 2026-12-02), a few projects (iPhone, 2026-12-01). It was
// fixed one tab at a time, by changing which unit, and came back on the next tab. Headless Chrome resolves
// every unit to the window, so no screenshot or e2e here can show it: these scans are the guard.
//
// Two rules. Nothing on a phone page sizes itself to the viewport, so the page is as tall as its content.
// And an empty state, which used to need that stretch to center itself, stands on EmptyStage, fixed between
// the header and the bar. If a scan fails on your change, follow the rule rather than narrowing the scan.

const read = (file: string) => readFileSync(new URL(`./${file}`, import.meta.url), "utf8")
/** Every file that draws a phone list page, read unconditionally: a file renamed away fails the read rather
 *  than dropping out of the scan. */
const PHONE_FILES = ["MobileBoard.tsx", "MobileProjectRows.tsx", "WorkingEmpty.tsx"]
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
  const sources: Array<[string, string]> = PHONE_FILES.map((file) => [file, read(file)])
  // The phone's Projects page, at `/`.
  sources.push(["ProjectGrid.tsx MobileProjectList", fn(read("ProjectGrid.tsx"), "MobileProjectList")])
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


test("no phone board empty state centers itself in the list's flow", () => {
  const offenders: string[] = []
  for (const file of PHONE_FILES) {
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
  assert.match(body, /top: inset \? `calc\(\$\{UNDER_HEADER\} \+ \$\{inset\}px\)` : UNDER_HEADER/, "it starts under the header, and under whatever heads the list")
  assert.match(body, /bottom: `calc\(\$\{BAR_PX\}px \+ env\(safe-area-inset-bottom\)\)`/, "it ends over the bar")
  // Every empty state the board draws goes through it.
  assert.match(board, /function EmptyBand\([^]*?<EmptyStage inset=\{inset\}>/, "EmptyBand draws on the stage")
  assert.match(board, /<EmptyStage><WorkingEmpty /, "the empty Running tab draws on the stage")
  // Nothing on it is a control, and it stands under the +, which has to keep its taps.
  assert.match(body, /pointer-events-none/, "the stage never takes a tap")
})
