import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { AppContext } from "./context.ts"
import type { Project } from "./project.ts"
import { registerProject } from "./project-registry.ts"
import { createRouter } from "./router.ts"

// EACH OPEN PROJECT'S CARD NAMES ITS GITHUB REPO (ProjectCard.githubRepo), which the phone's project sheet
// links from every project, not only the board in view. It is read off the project each tenant was OPENED
// with, so the list runs no `git`: a project this server has not opened has none, and neither has one whose
// origin is not github.com. The reorder answers the same cards as the list.

/** The registry is read through `homedir()`, so the sandbox has to be `$HOME` itself. */
function homeSandbox(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(join(tmpdir(), "frizz-projects-github-"))
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  t.after(() => {
    process.env.HOME = previous.HOME
    process.env.USERPROFILE = previous.USERPROFILE
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

function project(home: string, id: string, name: string, githubRepo?: string): Project {
  const dir = join(home, "code", name)
  mkdirSync(dir, { recursive: true })
  registerProject({ dir, id }, home)
  return { dir, id, name, label: githubRepo ?? name, ...(githubRepo ? { githubRepo } : {}), stateDir: dir, cwdSlug: name }
}

test("the project list names each open project's GitHub repo, and none for a project not open or not on github.com", async (t) => {
  const home = homeSandbox(t)
  const app = project(home, "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e", "my-app", "acme/widgets")
  const other = project(home, "5d6e7f80-1a2b-4c3d-8e9f-0a1b2c3d4e5f", "other-thing", "acme/other")
  const local = project(home, "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d", "local-only")
  // Registered, but not open here: the boot has not reached it, or another Frizz serves it.
  project(home, "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", "unopened", "acme/unopened")
  const router = createRouter({ project: app, activeTenants: () => [app, other, local].map((p) => ({ project: p })) } as unknown as AppContext)

  const repos = (cards: { name: string; githubRepo?: string }[]) => Object.fromEntries(cards.map((c) => [c.name, c.githubRepo ?? null]))
  const expected = { "my-app": "acme/widgets", "other-thing": "acme/other", "local-only": null, unopened: null }
  const listed = await router.projectsList.handler({ input: undefined })
  assert.deepEqual(repos(listed), expected)
  assert.ok(!("githubRepo" in listed.find((c) => c.name === "local-only")!), "absent, not undefined, on the wire")
  const reordered = await router.projectsReorder.handler({ input: { ids: listed.map((c) => c.id).reverse() } })
  assert.deepEqual(repos(reordered), expected)
})
