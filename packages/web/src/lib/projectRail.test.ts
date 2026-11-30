import assert from "node:assert/strict"
import test from "node:test"
import { routeShowsRail } from "./projectRail.ts"

// routeShowsRail is the one answer RootLayout (whether the rail is drawn and its column reserved) and
// useProjectRailShowing (whether the rail's foot, with reload and its portaled panels, is mounted) both
// read, so the grid cannot hide the rail while its foot stays live behind it.

test("the / grid hides the rail; the launching project's board on / does not", () => {
  assert.equal(routeShowsRail("/", "", false), false, "the grid is the rail, larger")
  assert.equal(routeShowsRail("/", "?view=projects", false), false, "any other parameter is still the grid")
  assert.equal(routeShowsRail("/", "?thread=abc", false), true, "/?thread= is a board")
})

test("a board, the Console and a desktop thread page show it", () => {
  assert.equal(routeShowsRail("/project/alpha", "", false), true)
  assert.equal(routeShowsRail("/project/alpha", "?thread=abc", false), true)
  assert.equal(routeShowsRail("/console", "", false), true)
  assert.equal(routeShowsRail("/project/alpha/thread/abc", "", false), true, "full screen on a desktop keeps the rail")
})

test("a phone's thread page hides it, and a phone's board leaves the decision to the width", () => {
  assert.equal(routeShowsRail("/project/alpha/thread/abc", "", true), false)
  assert.equal(routeShowsRail("/project/alpha", "", true), true)
})
