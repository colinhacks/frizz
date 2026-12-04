import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { PHONE_QUERY } from "../lib/breakpoints.ts"
import { BAR_PX, HEADER_PX } from "../lib/phoneHeader.ts"
import { PHONE_BOARD_SKELETON_ROWS } from "./BoardSkeleton.tsx"
import { FRIZZ_MARK_PATH } from "./frizzMarkPath.ts"
import { SKELETON_TURNS } from "./ThreadSkeleton.tsx"

// THE BOOT MARK (index.html) is a copy of the phone's first placeholder, drawn before any script can import
// the real one: the phone's query, the places and the placeholders' shapes are spelled out there by hand.
// The placeholder that takes over stands in the same place, so a copy that drifts shows as the bones
// jumping on every phone load. This keeps the copy equal to the app's own.
const html = readFileSync(fileURLToPath(new URL("../../index.html", import.meta.url)), "utf8")
const mobileBoard = readFileSync(fileURLToPath(new URL("./MobileBoard.tsx", import.meta.url)), "utf8")

test("the boot mark asks the shell's own question for a phone, and draws no Frizz mark", () => {
  assert.ok(html.includes(`matchMedia("${PHONE_QUERY}")`), `index.html must ask matchMedia("${PHONE_QUERY}")`)
  // A board and a thread draw their own placeholders before the board, so the page carries no copy of the mark.
  assert.ok(!html.includes(FRIZZ_MARK_PATH), "index.html draws placeholders, not the Frizz mark")
})

// A BOARD'S ADDRESS draws the list's rows (BoardSkeleton.tsx PhoneBoardSkeleton) between the header and the
// bar, where MobileBoard's placeholder stands, and that placeholder takes over from them in place.
test("a board's boot placeholders are PhoneBoardSkeleton's rows, between MobileBoard's bars", () => {
  assert.ok(html.includes(`const rows = ${JSON.stringify(PHONE_BOARD_SKELETON_ROWS)}`), "index.html's rows are PHONE_BOARD_SKELETON_ROWS")
  // The header's and the bar's measures are read from lib/phoneHeader.ts, the board's own.
  assert.match(mobileBoard, /className="pointer-events-none fixed inset-x-0 overflow-hidden"\n\s*style=\{\{ top: UNDER_HEADER, bottom: `calc\(\$\{BAR_PX\}px \+ env\(safe-area-inset-bottom\)\)` \}\}\n\s*>\n\s*<PhoneBoardSkeleton \/>/)
  assert.ok(html.includes(`top: calc(${HEADER_PX}px + env(safe-area-inset-top)); bottom: calc(${BAR_PX}px + env(safe-area-inset-bottom))`))
})

// A THREAD'S ADDRESS draws the thread's placeholders instead (ThreadSkeleton.tsx), and the first ThreadSkeleton
// to mount takes over from them in place, so a copy whose turns drift shows as the bones jumping on every load.
test("a thread's boot placeholders are ThreadSkeleton's turns, over the whole screen", () => {
  assert.ok(html.includes(`const turns = ${JSON.stringify(SKELETON_TURNS)}`), "index.html's turns are SKELETON_TURNS")
  assert.ok(html.includes(`mark.style.cssText = "position: fixed; inset: 0;`), "a thread's boot placeholders cover the screen")
  // MobileBoard's landing placeholder stands over the whole screen too, where the boot's did.
  assert.match(mobileBoard, /className=\{`fixed inset-0 \$\{Z_CHROME\} flex flex-col bg-panel pt-\[env\(safe-area-inset-top\)\]`\}>\n\s*<ThreadSkeleton phone\b/)
})
