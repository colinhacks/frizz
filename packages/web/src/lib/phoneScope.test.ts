import { test } from "node:test"
import assert from "node:assert/strict"
import type { ProjectCard } from "@frizz/shared"
import { CONSOLE_SCOPE, opensLastBoard, phoneHome, projectsPageState } from "./phoneScope.ts"

const card = (slug: string, stale = false) => ({ slug, stale }) as unknown as ProjectCard

test("a bare / opens the last board on a phone and on a desktop with the rail on, and the grid otherwise", () => {
  const bare = { search: "", state: null }
  assert.equal(opensLastBoard({ ...bare, phone: true, railOn: false }), true, "a phone, rail off")
  assert.equal(opensLastBoard({ ...bare, phone: false, railOn: true }), true, "a desktop, rail on")
  assert.equal(opensLastBoard({ ...bare, phone: false, railOn: false }), false, "a desktop, rail off: the grid")
})

test("an address that asks for the grid draws it, rail on or not", () => {
  for (const phone of [true, false]) {
    const railOn = true
    assert.equal(opensLastBoard({ phone, railOn, search: "?home=projects", state: null }), false, "the house's address")
    assert.equal(opensLastBoard({ phone, railOn, search: "?add=%2Ftmp%2Fnew", state: null }), false, "the launcher's offer")
    assert.equal(opensLastBoard({ phone, railOn, search: "?unknown=gone", state: null }), false, "an unknown project")
    assert.equal(opensLastBoard({ phone, railOn, search: "", state: projectsPageState(null) }), false, "an entry marked as the Projects page")
    assert.equal(opensLastBoard({ phone, railOn, search: "", state: projectsPageState("zod") }), false, "the ‹ from a board")
  }
})

test("the last board: what was remembered while it is open, else All projects for two, the one project for one", () => {
  const two = [card("zod"), card("frizz")]
  assert.equal(phoneHome(two, "frizz"), "/project/frizz")
  assert.equal(phoneHome(two, CONSOLE_SCOPE), "/console")
  assert.equal(phoneHome(two, null), "/console", "nothing remembered")
  assert.equal(phoneHome(two, "removed"), "/console", "a project since removed")
  assert.equal(phoneHome([card("zod")], null), "/project/zod")
  assert.equal(phoneHome([card("zod"), card("frizz", true)], "frizz"), "/project/zod", "a folder that went missing is not opened")
})

test("no board to open keeps the grid: an empty machine, or every project's folder missing", () => {
  assert.equal(phoneHome([], null), null)
  assert.equal(phoneHome([], CONSOLE_SCOPE), null)
  assert.equal(phoneHome([card("zod", true), card("frizz", true)], "zod"), null)
})
