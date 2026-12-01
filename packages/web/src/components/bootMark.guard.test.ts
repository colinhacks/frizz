import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { PHONE_QUERY } from "../lib/breakpoints.ts"
import { HEADER_PX } from "../lib/phoneHeader.ts"
import { PHONE_BOARD_LOADER_SIZE, THREAD_LOADER_SIZE } from "./FrizzLoader.tsx"
import { FRIZZ_MARK_PATH, FRIZZ_MARK_STROKE, FRIZZ_MARK_VIEWBOX } from "./frizzMarkPath.ts"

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

test("the boot mark asks the shell's own question for a phone, and stands at its loaders' sizes", () => {
  assert.ok(html.includes(`matchMedia("${PHONE_QUERY}")`), `index.html must ask matchMedia("${PHONE_QUERY}")`)
  assert.ok(html.includes(`const size = thread ? ${THREAD_LOADER_SIZE} : ${PHONE_BOARD_LOADER_SIZE}`), "a thread's address draws THREAD_LOADER_SIZE, the board PHONE_BOARD_LOADER_SIZE")
})

test("the boot mark's place between the bars is MobileBoard's", () => {
  // 57px is the header's 56px row and its hairline, 50px the bar's 49px of slots and its hairline, and the
  // 96px lift is the board loader's `pb-24`.
  assert.equal(HEADER_PX, 57, "the header's height is lib/phoneHeader.ts HEADER_PX")
  assert.match(mobileBoard, /const BAR_SLOTS_PX = 49\b/)
  assert.match(mobileBoard, /const BAR_PX = BAR_SLOTS_PX \+ 1\b/)
  assert.match(mobileBoard, /landingOnThread \? "inset-y-0" : "pb-24"/)
  assert.ok(html.includes("top: calc(57px + env(safe-area-inset-top)); bottom: calc(50px + env(safe-area-inset-bottom)); padding-bottom: 96px"))
})
