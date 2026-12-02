import assert from "node:assert/strict"
import test from "node:test"
import type { ProjectCard } from "@frizz/shared"
import { hasAllProjects } from "./allProjects.ts"

const card = (slug: string, stale = false) => ({ id: slug, slug, name: slug, path: `/p/${slug}`, stale }) as ProjectCard

test("All projects gathers two open projects, and a project whose folder is gone is not one", () => {
  assert.equal(hasAllProjects(undefined), false)
  assert.equal(hasAllProjects([card("a")]), false)
  assert.equal(hasAllProjects([card("a"), card("gone", true)]), false)
  assert.equal(hasAllProjects([card("a"), card("b")]), true)
})
