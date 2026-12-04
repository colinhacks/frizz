import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createApp } from "./app.ts"
import type { AppContext } from "./context.ts"
import { customIconPath, readRegistry, registerProject, setProjectIcon } from "./project-registry.ts"
import { encodePng } from "./raster.ts"
import { createRouter } from "./router.ts"

// The icon picker's list and its act: every image the scan found, the first being the one the project
// wears by itself, and wearing another by its path (ProjectChoices.tsx on the client).

const A = "5b0d9f3e-7c2a-4e61-8f3d-1a9e6c4b2d70"
const PORT = 49_187

/** A sandbox `$HOME` the router reads: its registry helpers default their `home` to `homedir()`. */
function sandbox(t: { after: (fn: () => void) => void }): { home: string; dir: string } {
  const home = mkdtempSync(join(tmpdir(), "frizz-icon-choices-"))
  mkdirSync(join(home, ".frizz"), { recursive: true })
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  t.after(() => {
    process.env.HOME = previous.HOME
    process.env.USERPROFILE = previous.USERPROFILE
    rmSync(home, { recursive: true, force: true })
  })
  const dir = join(home, "code", "app")
  mkdirSync(join(dir, ".frizz"), { recursive: true })
  writeFileSync(join(dir, ".frizz", ".id"), `${A}\n`)
  registerProject({ dir, id: A }, home)
  return { home, dir }
}

/** A square PNG of `size`, its color picked by `seed` so two of them never share a hash. */
function logo(size: number, seed = 0): Buffer {
  const rgba = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) rgba.set([(i + seed) % 256, (i >> 8) % 256, seed % 256, 255], i * 4)
  return encodePng({ width: size, height: size, rgba })
}

function router(home: string) {
  return createRouter({ project: { dir: home, stateDir: home, id: "own" }, storage: {}, board: {}, tailer: {} } as unknown as AppContext)
}

/** A project with a root logo (the scan's pick), a site icon, a second size of it, and a copy of the logo. */
function seed(dir: string): void {
  writeFileSync(join(dir, "logo.png"), logo(512, 1))
  mkdirSync(join(dir, "site", "public"), { recursive: true })
  writeFileSync(join(dir, "site", "public", "icon-512.png"), logo(512, 2))
  writeFileSync(join(dir, "site", "public", "icon-192.png"), logo(192, 3))
  mkdirSync(join(dir, "docs"), { recursive: true })
  writeFileSync(join(dir, "docs", "logo.png"), logo(512, 1))
}

test("the list offers each picture once, the scan's pick first and ticked", async (t) => {
  const { home, dir } = sandbox(t)
  seed(dir)
  const { choices, current } = await router(home).projectIconChoices.handler({ input: { id: A } })
  // The copy in docs/ is the root logo's bytes, and icon-192 is icon-512 at another size: one row each.
  assert.deepEqual(choices.map((choice) => choice.path), ["logo.png", join("site", "public", "icon-512.png")])
  assert.equal(current, "logo.png")
  assert.match(choices[0]!.reason, /^512×512, the project logo, in the project root$/u)
  assert.equal(choices[0]!.bytes, statSync(join(dir, "logo.png")).size)
})

test("wearing a runner-up keeps it by its path, and wearing the first hands the icon back to the scan", async (t) => {
  const { home, dir } = sandbox(t)
  seed(dir)
  // An upload on record, which a choice replaces.
  const upload = customIconPath(A, ".png", home)
  mkdirSync(join(upload, ".."), { recursive: true })
  writeFileSync(upload, logo(64, 9))
  setProjectIcon(A, upload, home)
  const rpc = router(home)
  assert.equal((await rpc.projectIconChoices.handler({ input: { id: A } })).current, null, "an upload is none of the scan's")

  const site = join("site", "public", "icon-512.png")
  const pinned = await rpc.projectIconUse.handler({ input: { id: A, path: site } })
  assert.equal(pinned.iconIsCustom, true)
  // Kept by its path in the project as registered (the registry holds the real path, past any link).
  assert.equal(readRegistry(home).projects[0]!.icon, join(readRegistry(home).projects[0]!.path, site))
  assert.equal((await rpc.projectIconChoices.handler({ input: { id: A } })).current, site)

  const back = await rpc.projectIconUse.handler({ input: { id: A, path: "logo.png" } })
  assert.equal(back.iconIsCustom, undefined)
  assert.equal(readRegistry(home).projects[0]!.iconSource, "detected")
  assert.equal((await rpc.projectIconChoices.handler({ input: { id: A } })).current, "logo.png")
})

test("a path the scan does not offer is refused, by the act and by the route", async (t) => {
  const { home, dir } = sandbox(t)
  seed(dir)
  writeFileSync(join(dir, "team-photo.png"), logo(256, 5))
  await assert.rejects(router(home).projectIconUse.handler({ input: { id: A, path: "team-photo.png" } }), /no longer in the project/u)
  await assert.rejects(router(home).projectIconUse.handler({ input: { id: A, path: "../../.frizz/registry.json" } }), /no longer in the project/u)

  const inert = new Proxy({}, { get: () => () => {} })
  const ctx = {
    bootId: "icon-choices-boot",
    project: { id: "icon-choices-project", dir: "/tmp/icon-choices-project", stateDir: "/tmp/icon-choices-state", cwdSlug: "-tmp-icon-choices-project", name: "icon-choices", label: "local/icon-choices" },
    bus: inert, transcriptChange: inert, storage: inert, interactions: inert, board: inert, tailer: inert,
    dispatcher: inert, backendFor: () => inert, scheduler: inert, permissionController: inert,
    getSettings: () => ({}), setSettings: (settings: unknown) => settings, resetSettings: () => ({}),
  } as unknown as AppContext
  const served = createApp(ctx, { port: PORT })
  const get = (choice: string) =>
    served.request(`http://127.0.0.1:${PORT}/_frizz/project-icon?id=${A}&choice=${encodeURIComponent(choice)}`, {
      headers: { host: `127.0.0.1:${PORT}`, "sec-fetch-site": "same-origin" },
    })
  const tile = await get(join("site", "public", "icon-512.png"))
  assert.equal(tile.status, 200)
  assert.equal(tile.headers.get("content-type"), "image/png")
  assert.deepEqual(Buffer.from(await tile.arrayBuffer()), logo(512, 2))
  assert.equal((await get("team-photo.png")).status, 404)
  assert.equal((await get("../../.frizz/registry.json")).status, 404)

  // A tile offered a moment ago and since swapped for a link to a file that is no image: refused, though
  // the name it was offered under still says `.png`.
  writeFileSync(join(dir, "notes.txt"), "not a picture\n")
  rmSync(join(dir, "site", "public", "icon-512.png"))
  symlinkSync(join("..", "..", "notes.txt"), join(dir, "site", "public", "icon-512.png"))
  assert.equal((await get(join("site", "public", "icon-512.png"))).status, 404)
})

test("an image linked in from outside the project is not picked, offered or worn", async (t) => {
  const { home, dir } = sandbox(t)
  // `public/favicon.png` in the repo, leading to a picture in the home directory, and a smaller icon
  // beside it that really is the project's. The link outranks it, so it was the pick, and the route
  // then refused it: the square drew the monogram.
  mkdirSync(join(dir, "public"), { recursive: true })
  writeFileSync(join(home, "elsewhere.png"), logo(512, 7))
  symlinkSync(join(home, "elsewhere.png"), join(dir, "public", "favicon.png"))
  writeFileSync(join(dir, "public", "icon.png"), logo(64, 8))
  const rpc = router(home)
  const { choices, current } = await rpc.projectIconChoices.handler({ input: { id: A } })
  assert.deepEqual(choices.map((choice) => choice.path), [join("public", "icon.png")])
  assert.equal(current, join("public", "icon.png"))
  await assert.rejects(rpc.projectIconUse.handler({ input: { id: A, path: join("public", "favicon.png") } }), /no longer in the project/u)
})

test("one picture at 1x, 2x and 3x in one folder is one row", async (t) => {
  const { home, dir } = sandbox(t)
  mkdirSync(join(dir, "public", "logo"), { recursive: true })
  writeFileSync(join(dir, "public", "logo", "logo-header.png"), logo(48, 1))
  writeFileSync(join(dir, "public", "logo", "logo-header@2x.png"), logo(96, 2))
  writeFileSync(join(dir, "public", "logo", "logo-header@3x.png"), logo(144, 3))
  const { choices } = await router(home).projectIconChoices.handler({ input: { id: A } })
  assert.deepEqual(choices.map((choice) => choice.path), [join("public", "logo", "logo-header@3x.png")])
})
