import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { PHONE_QUERY } from "../lib/breakpoints.ts"
import { BAR_PX, HEADER_PX } from "../lib/phoneHeader.ts"
import { PHONE_BOARD_LOADER_SIZE } from "./FrizzLoader.tsx"
import { FRIZZ_MARK_PATH, FRIZZ_MARK_STROKE, FRIZZ_MARK_VIEWBOX } from "./frizzMarkPath.ts"
import { SKELETON_TURNS } from "./ThreadSkeleton.tsx"

// THE BOOT MARK (index.html) is a copy of the phone's first loader, drawn before any script can import
// the real one: the mark's path, the phone's query and the two sizes are spelled out there by hand. The
// FrizzLoader that takes over stands in the same place at the same size, so a copy that drifts shows as
// the mark jumping on every phone load. This keeps the copy equal to the app's own.
const html = readFileSync(fileURLToPath(new URL("../../index.html", import.meta.url)), "utf8")
const mobileBoard = readFileSync(fileURLToPath(new URL("./MobileBoard.tsx", import.meta.url)), "utf8")

test("the boot mark draws the loader's own mark", () => {
  assert.ok(html.includes(`viewBox="${FRIZZ_MARK_VIEWBOX}"`), "the boot mark's viewBox is FRIZZ_MARK_VIEWBOX")
  assert.ok(html.includes(`d="${FRIZZ_MARK_PATH}"`), "the boot mark's path is FRIZZ_MARK_PATH")
  assert.ok(html.includes(`stroke-width="${FRIZZ_MARK_STROKE}"`), "the boot mark's stroke is FRIZZ_MARK_STROKE")
})

test("the boot mark asks the shell's own question for a phone, and stands at its loader's size", () => {
  assert.ok(html.includes(`matchMedia("${PHONE_QUERY}")`), `index.html must ask matchMedia("${PHONE_QUERY}")`)
  assert.ok(html.includes(`const size = ${PHONE_BOARD_LOADER_SIZE}`), "the board's boot mark draws PHONE_BOARD_LOADER_SIZE")
})

test("the boot mark's place between the bars is MobileBoard's", () => {
  // The header's and the bar's measures are read from lib/phoneHeader.ts, the board's own, and the 96px lift
  // is the board loader's `pb-24`.
  assert.match(mobileBoard, /className="pointer-events-none fixed inset-x-0 flex items-center justify-center pb-24"/)
  assert.ok(html.includes(`top: calc(${HEADER_PX}px + env(safe-area-inset-top)); bottom: calc(${BAR_PX}px + env(safe-area-inset-bottom)); padding-bottom: 96px`))
})

// A THREAD'S ADDRESS draws the thread's placeholders instead (ThreadSkeleton.tsx), and the first ThreadSkeleton
// to mount takes over from them in place, so a copy whose turns drift shows as the bones jumping on every load.
test("a thread's boot placeholders are ThreadSkeleton's turns, over the whole screen", () => {
  assert.ok(html.includes(`const turns = ${JSON.stringify(SKELETON_TURNS)}`), "index.html's turns are SKELETON_TURNS")
  assert.ok(html.includes(`mark.style.cssText = "position: fixed; inset: 0;`), "a thread's boot placeholders cover the screen")
  // MobileBoard's landing placeholder stands over the whole screen too, where the boot's did.
  assert.match(mobileBoard, /className=\{`fixed inset-0 \$\{Z_CHROME\} flex flex-col bg-panel pt-\[env\(safe-area-inset-top\)\]`\}>\n\s*<ThreadSkeleton phone \/>/)
})
