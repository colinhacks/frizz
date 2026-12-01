import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { PROJECT_COLORS } from "@frizz/shared"
import type { AppContext } from "./context.ts"
import { onRegistryWrite, readRegistry, registerProject, writeRegistry } from "./project-registry.ts"
import { createRouter } from "./router.ts"

const A = "7d1b0c1e-3f55-4a8e-9a3c-2b6f0e4d9c11"

/**
 * A sandbox home the ROUTER will actually read: the registry helpers default `home` to `homedir()`, so
 * the sandbox has to be `$HOME` itself or the run rewrites the maintainer's own registry. node's runner
 * gives each test FILE its own process.
 */
function homeSandbox(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(join(tmpdir(), "frizz-project-color-"))
  mkdirSync(join(home, ".frizz"), { recursive: true })
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  t.after(() => {
    process.env.HOME = previous.HOME
    process.env.USERPROFILE = previous.USERPROFILE
    rmSync(home, { recursive: true, force: true })
  })
  const dir = join(home, "code", "keyward")
  mkdirSync(join(dir, ".frizz"), { recursive: true })
  writeFileSync(join(dir, ".frizz", ".id"), `${A}\n`)
  registerProject({ dir, id: A }, home)
  return home
}

function router() {
  // Handlers are lazy, so the stub carries only what `createRouter` resolves up front.
  return createRouter({ project: { dir: "/", stateDir: "/", id: "own" }, storage: {}, board: {}, tailer: {} } as unknown as AppContext)
}

test("a project with no color has none on its card, and nothing in the registry", (t) => {
  const home = homeSandbox(t)
  assert.equal("color" in readRegistry(home).projects[0]!, false)
})

test("setting a color stores the name, returns it on the card, and clearing it removes both", async (t) => {
  const home = homeSandbox(t)
  const card = await router().projectSetColor.handler({ input: { id: A, color: "teal" } } as never)
  assert.equal(card.color, "teal")
  assert.equal(readRegistry(home).projects[0]?.color, "teal")

  const cleared = await router().projectSetColor.handler({ input: { id: A, color: null } } as never)
  assert.equal("color" in cleared, false)
  assert.equal("color" in readRegistry(home).projects[0]!, false)
})

test("a color change is a registry write, which is what tells every open tab (projects-changed.ts)", async (t) => {
  homeSandbox(t)
  const heard: string[] = []
  const stop = onRegistryWrite((path) => heard.push(path))
  t.after(stop)
  await router().projectSetColor.handler({ input: { id: A, color: "pink" } } as never)
  assert.equal(heard.length, 1)
})

test("only a listed name is accepted, and the input takes nothing else", () => {
  const input = router().projectSetColor.input
  for (const color of PROJECT_COLORS) assert.equal(input.safeParse({ id: A, color }).success, true, color)
  assert.equal(input.safeParse({ id: A, color: null }).success, true)
  for (const color of ["red", "#ff0000", "", "Teal", undefined]) {
    assert.equal(input.safeParse({ id: A, color }).success, false, String(color))
  }
  assert.equal(input.safeParse({ id: A, color: "teal", hex: "#fff" }).success, false)
})

test("a stored name this build does not list reads as no color, not as an error", async (t) => {
  const home = homeSandbox(t)
  const registry = readRegistry(home)
  registry.projects[0]!.color = "chartreuse"
  writeRegistry(registry, home)
  const [card] = await router().projectsList.handler({} as never)
  assert.equal(card?.id, A)
  assert.equal("color" in card!, false)
})

test("coloring a project that is not registered is refused", async (t) => {
  homeSandbox(t)
  await assert.rejects(router().projectSetColor.handler({ input: { id: "not-a-project", color: "blue" } } as never), /No such project/)
})
