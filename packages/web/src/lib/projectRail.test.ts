import assert from "node:assert/strict"
import test from "node:test"
import { choiceOnArrival, projectRailChoice, projectsParam, railShownBy, routeShowsRail, withProjectsParam } from "./projectRail.ts"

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

// THE RAIL'S KNOB WRITES THE ADDRESS, NOT THE SETTING (2026-12-08): `projects=hidden|shown` when the page goes
// against Settings, nothing when it agrees, and the page's choice rides along every move inside it.

test("the parameter is written only against the setting", () => {
  assert.equal(projectRailChoice(false, true), "hidden")
  assert.equal(projectRailChoice(true, false), "shown")
  assert.equal(projectRailChoice(true, true), "default")
  assert.equal(projectRailChoice(false, false), "default")
  assert.equal(railShownBy("default", true), true)
  assert.equal(railShownBy("default", false), false)
  assert.equal(railShownBy("hidden", true), false)
  assert.equal(railShownBy("shown", false), true)
})

test("it is read back, and written without touching the rest of the query", () => {
  assert.equal(projectsParam("?projects=hidden"), "hidden")
  assert.equal(projectsParam("?thread=a&projects=shown"), "shown")
  assert.equal(projectsParam("?projects=sideways"), null, "a value it never writes states nothing")
  assert.equal(projectsParam(""), null)
  assert.equal(withProjectsParam("?thread=billing~retry", "hidden"), "?thread=billing~retry&projects=hidden", "a Console key keeps its ~")
  assert.equal(withProjectsParam("?thread=a&projects=hidden&artifacts=shown", "shown"), "?thread=a&artifacts=shown&projects=shown")
  assert.equal(withProjectsParam("?projects=hidden", "default"), "")
  assert.equal(withProjectsParam("", "default"), "")
})

test("an arrival from outside the page reads the address; a move inside it keeps the page's choice", () => {
  // A load, Back or Forward: the address says, and saying nothing is the setting.
  assert.equal(choiceOnArrival("?projects=hidden", true, true, "default"), "hidden")
  assert.equal(choiceOnArrival("?thread=a", true, true, "hidden"), "default")
  // A link: no link spells the parameter, so the page's choice goes with it.
  assert.equal(choiceOnArrival("?thread=a", true, false, "hidden"), "hidden")
  assert.equal(choiceOnArrival("?projects=shown", true, false, "hidden"), "shown", "an address that states one is taken at its word")
  // The grid and a phone draw no rail, so their addresses say nothing, even by leaving it out.
  assert.equal(choiceOnArrival("", false, true, "hidden"), "hidden")
})
