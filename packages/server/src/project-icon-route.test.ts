import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { createApp } from "./app.ts"
import type { AppContext } from "./context.ts"
import { iconRenditionDir } from "./icon-renditions.ts"
import { detectProjectIcon } from "./project-icon.ts"
import { clearProjectIcon, customIconPath, iconContentHash, readRegistry, registerProject, resolveProjectIcon, setProjectIcon } from "./project-registry.ts"
import { encodePng, rasterDimensions } from "./raster.ts"

// The icon route end to end: renditions, the content-hash version, and the caching headers that make a
// remounted or reloaded square draw from the browser's cache.

const A = "6f1e8b52-3c1d-4a39-9b9e-2f4c1c7d0a11"
const PORT = 49_183

/** A sandbox HOME the route reads: it resolves the registry and the cache from `homedir()`. */
function sandbox(t: { after: (fn: () => void) => void }): { home: string; dir: string } {
  const home = mkdtempSync(join(tmpdir(), "frizz-icon-route-"))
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

/** A square PNG of `size`, its colour picked by `seed` so two of them never share a hash. */
function logo(size: number, seed = 0): Buffer {
  const rgba = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) rgba.set([(i + seed) % 256, (i >> 8) % 256, seed % 256, 255], i * 4)
  return encodePng({ width: size, height: size, rgba })
}

function app(id = A) {
  const inert = new Proxy({}, { get: () => () => {} })
  const ctx = {
    bootId: "icon-route-boot",
    project: { id: "icon-route-project", dir: "/tmp/icon-route-project", stateDir: "/tmp/icon-route-state", cwdSlug: "-tmp-icon-route-project", name: "icon-route", label: "local/icon-route" },
    bus: inert, transcriptChange: inert, storage: inert, interactions: inert, board: inert, tailer: inert,
    dispatcher: inert, backendFor: () => inert, scheduler: inert, permissionController: inert,
    getSettings: () => ({}), setSettings: (settings: unknown) => settings, resetSettings: () => ({}),
  } as unknown as AppContext
  const served = createApp(ctx, { port: PORT })
  return (query: string, headers: Record<string, string> = {}) =>
    served.request(`http://127.0.0.1:${PORT}/_frizz/project-icon?id=${id}${query}`, {
      headers: { host: `127.0.0.1:${PORT}`, "sec-fetch-site": "same-origin", ...headers },
    })
}

test("a sized request for a big PNG gets a PNG exactly that size, made once and then read from the cache", async (t) => {
  const { home, dir } = sandbox(t)
  writeFileSync(join(dir, "logo.png"), logo(512))
  const get = app()

  // The rail's 40px square at 2x.
  const first = await get("&s=80")
  assert.equal(first.status, 200)
  assert.equal(first.headers.get("content-type"), "image/png")
  assert.deepEqual(rasterDimensions(Buffer.from(await first.arrayBuffer())), { width: 80, height: 80 })
  const hash = readRegistry(home).projects[0]!.iconHash!
  assert.deepEqual(readdirSync(iconRenditionDir(A, home)), [`${hash}-80.v1.png`])

  // The next request for that size is answered from the file, not by shrinking again.
  writeFileSync(join(iconRenditionDir(A, home), `${hash}-80.v1.png`), "from the cache")
  assert.equal(await (await get("&s=80")).text(), "from the cache")
  // And another size is its own copy beside it.
  assert.deepEqual(rasterDimensions(Buffer.from(await (await get("&s=28")).arrayBuffer())), { width: 28, height: 28 })
  assert.deepEqual(readdirSync(iconRenditionDir(A, home)).sort(), [`${hash}-28.v1.png`, `${hash}-80.v1.png`])
})

test("an icon the route cannot or need not shrink is served as it is", async (t) => {
  const { dir } = sandbox(t)
  const get = app()
  writeFileSync(join(dir, "logo.png"), logo(48))
  const small = await get("&s=96")
  assert.deepEqual(rasterDimensions(Buffer.from(await small.arrayBuffer())), { width: 48, height: 48 }, "never enlarged")
  writeFileSync(join(dir, "logo.png"), logo(512))
  // Past the largest copy kept, the original.
  assert.deepEqual(rasterDimensions(Buffer.from(await (await get("&s=300")).arrayBuffer())), { width: 512, height: 512 })
})

test("the URL version is the picture's hash, so it holds across rescans and moves when the picture does", async (t) => {
  const { home, dir } = sandbox(t)
  const file = join(dir, "logo.png")
  writeFileSync(file, logo(256, 1))
  const scannedAt = Date.parse("2026-10-21T09:00:00.000Z")
  resolveProjectIcon(A, (root) => detectProjectIcon(root)?.path, { home, now: () => scannedAt })
  const first = readRegistry(home).projects[0]!.iconHash
  assert.equal(first, iconContentHash(logo(256, 1)))

  // A rescan well after the window lands on the same file: the scan time moves, the version does not.
  resolveProjectIcon(A, (root) => detectProjectIcon(root)?.path, { home, now: () => scannedAt + 60 * 60 * 1000 })
  assert.equal(readRegistry(home).projects[0]!.iconHash, first)

  // The file edited in place, inside the window, so no rescan: the route notices from the bytes.
  writeFileSync(file, logo(256, 2))
  await app()("&s=64")
  assert.equal(readRegistry(home).projects[0]!.iconHash, iconContentHash(logo(256, 2)))
})

test("a current URL is served from the cache while it revalidates; a stale one, or a match, says so", async (t) => {
  const { home, dir } = sandbox(t)
  writeFileSync(join(dir, "logo.png"), logo(256))
  const get = app()
  const unversioned = await get("&s=64")
  assert.equal(unversioned.headers.get("cache-control"), "private, no-cache")
  const hash = readRegistry(home).projects[0]!.iconHash!

  const current = await get(`&v=${hash}&s=64`)
  assert.equal(current.headers.get("cache-control"), "private, max-age=300, stale-while-revalidate=2592000")
  const etag = current.headers.get("etag")!
  assert.equal(etag, `W/"${hash}-64.v1"`)
  assert.equal((await get(`&v=old&s=64`)).headers.get("cache-control"), "private, no-cache", "a version that is not the current picture")

  const revalidated = await get(`&v=${hash}&s=64`, { "if-none-match": etag })
  assert.equal(revalidated.status, 304)
  assert.equal(revalidated.headers.get("cache-control"), "private, max-age=300, stale-while-revalidate=2592000")
  assert.equal((await get(`&v=${hash}&s=96`, { "if-none-match": etag })).status, 200, "another size is other bytes")
})

test("an SVG is served whole, compressed for a client that accepts it", async (t) => {
  const { dir } = sandbox(t)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${'<rect width="8" height="8" fill="#e4572e"/>'.repeat(60)}</svg>`
  writeFileSync(join(dir, "logo.svg"), svg)
  const response = await app()("&s=96", { "accept-encoding": "br, gzip" })
  assert.equal(response.headers.get("content-type"), "image/svg+xml")
  assert.equal(response.headers.get("content-encoding"), "br")
  assert.equal(brotliDecompressSync(Buffer.from(await response.arrayBuffer())).toString(), svg)
})

test("an Icon Composer bundle is served as the SVG drawn from it, versioned by those bytes", async (t) => {
  const { dir } = sandbox(t)
  mkdirSync(join(dir, "ios", "App.xcodeproj"), { recursive: true })
  mkdirSync(join(dir, "ios", "App", "AppIcon.icon", "Assets"), { recursive: true })
  writeFileSync(join(dir, "ios", "App", "AppIcon.icon", "icon.json"), JSON.stringify({ fill: { solid: "srgb:1,0,0,1" }, groups: [{ layers: [{ "image-name": "mark.svg" }] }] }))
  writeFileSync(join(dir, "ios", "App", "AppIcon.icon", "Assets", "mark.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><circle r="9" fill="#00f"/></svg>`)
  const response = await app()("&s=96")
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "image/svg+xml")
  const body = Buffer.from(await response.arrayBuffer())
  assert.match(body.toString(), /fill="rgba\(255,0,0,1\)".*href="data:image\/svg\+xml;base64,/su)
  assert.equal(readRegistry().projects.find((project) => project.id === A)?.iconHash, iconContentHash(body))
})

test("a new icon replaces the old one's renditions rather than piling up beside them", async (t) => {
  const { home, dir } = sandbox(t)
  writeFileSync(join(dir, "logo.png"), logo(256, 1))
  const get = app()
  await get("&s=64")
  const upload = customIconPath(A, ".png", home)
  mkdirSync(dirname(upload), { recursive: true })
  writeFileSync(upload, logo(256, 2))
  setProjectIcon(A, upload, home)
  await get("&s=64")
  const hash = iconContentHash(logo(256, 2))
  assert.deepEqual(readdirSync(iconRenditionDir(A, home)), [`${hash}-64.v1.png`])
})

// A project with no icon answers 204, not 404: an <img> falls back to the monogram on either, but Chrome logs
// every 4xx an image gets as a console error, so each iconless project on a page with the project rail put
// one in devtools. An id nobody registered is still a 404.
test("a project with no icon answers 204 with no body, and an unknown id answers 404", async (t) => {
  const { home } = sandbox(t)
  const get = app()

  const none = await get("&s=80")
  assert.equal(none.status, 204)
  assert.equal((await none.arrayBuffer()).byteLength, 0)
  assert.equal(none.headers.get("cache-control"), "private, no-cache", "an icon committed later is found on the next load")
  assert.ok(readRegistry(home).projects.find((project) => project.id === A)?.iconScannedAt, "the request still ran the scan, so the card can say there is none")

  assert.equal((await app("0d6c5b1e-8f3a-4b7e-9c2d-1a2b3c4d5e6f")("&s=80")).status, 404, "an id nobody registered")
})

test("an icon picker tile gets a copy its own size, which never touches the icon's kept copies", async (t) => {
  const { home, dir } = sandbox(t)
  writeFileSync(join(dir, "logo.png"), logo(512, 3))
  mkdirSync(join(dir, "site", "public"), { recursive: true })
  writeFileSync(join(dir, "site", "public", "icon-512.png"), logo(512, 4))
  const get = app()
  await get("&s=80")
  const kept = readdirSync(iconRenditionDir(A, home))
  // A 36px tile at 2x: the scan's second pick, which is not the icon.
  const tile = await get(`&choice=${encodeURIComponent(join("site", "public", "icon-512.png"))}&s=72`)
  assert.equal(tile.status, 200)
  assert.equal(tile.headers.get("content-type"), "image/png")
  assert.deepEqual(rasterDimensions(Buffer.from(await tile.arrayBuffer())), { width: 72, height: 72 })
  assert.deepEqual(readdirSync(iconRenditionDir(A, home)), kept, "a tile's copy was kept, or cost the icon its own")
  // Without a size, the original, as before.
  assert.deepEqual(rasterDimensions(Buffer.from(await (await get(`&choice=logo.png`)).arrayBuffer())), { width: 512, height: 512 })
})

test("an HTML page carries its project's square, every way it is sent", async (t) => {
  const { home, dir } = sandbox(t)
  const inert = new Proxy({}, { get: () => () => {} })
  const served = createApp({
    bootId: "page-icon-boot", project: { id: A, dir, stateDir: join(home, "state"), cwdSlug: "-app", name: "app", label: "local/app" },
    bus: inert, transcriptChange: inert, storage: { registeredCheckoutPaths: () => [] }, interactions: inert, board: inert, tailer: inert,
    dispatcher: inert, backendFor: () => inert, scheduler: inert, permissionController: inert,
    getSettings: () => ({}), setSettings: (settings: unknown) => settings, resetSettings: () => ({}),
  } as unknown as AppContext, { port: PORT })
  const pages = { small: "<!doctype html><p>A page", compressed: `<!doctype html>${"<p>A page</p>".repeat(400)}`, streamed: `<!doctype html><!--${"x".repeat(9 * 1024 * 1024)}-->` }
  for (const [name, html] of Object.entries(pages)) writeFileSync(join(dir, `${name}.html`), html)
  const get = async (name: string, init: { method?: string; headers?: Record<string, string> } = {}) => {
    const response = await served.request(`http://127.0.0.1:${PORT}/_frizz/local-file?path=${encodeURIComponent(join(dir, `${name.split("&")[0]}.html`))}${name.endsWith("&feedback=1") ? "&feedback=1" : ""}`, {
      method: init.method, headers: { host: `127.0.0.1:${PORT}`, "sec-fetch-site": "same-origin", ...init.headers },
    })
    return { status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer()) }
  }
  const iconOf = (body: Buffer) => /\("data:([^;]+);base64,([^"]+)"\)<\/script>/u.exec(body.toString("latin1"))?.slice(1) ?? []
  const svgOf = (body: Buffer) => Buffer.from(iconOf(body)[1] ?? "", "base64").toString()

  const monogram = await get("small")
  assert.equal(iconOf(monogram.body)[0], "image/svg+xml")
  assert.match(svgOf(monogram.body), />A<\/text>/u, "a project with no icon is its letter, as on the rail")

  writeFileSync(join(dir, "logo.png"), logo(512))
  clearProjectIcon(A, home)
  for (const name of [...Object.keys(pages), "small&feedback=1", "compressed&feedback=1"]) {
    const [whole, head, ...encoded] = await Promise.all([get(name), get(name, { method: "HEAD" }), get(name, { headers: { "accept-encoding": "br" } }), get(name, { headers: { "accept-encoding": "gzip" } })])
    const [type, icon] = iconOf(whole.body)
    assert.equal(type, "image/png", name)
    assert.deepEqual(rasterDimensions(Buffer.from(icon!, "base64")), { width: 64, height: 64 }, name)
    for (const length of [whole, head].map((r) => r.headers.get("content-length"))) assert.ok(length === null || Number(length) === whole.body.length, `${name}: ${length} for ${whole.body.length}`)
    for (const { headers, body } of encoded) {
      const encoding = headers.get("content-encoding")
      assert.ok((encoding === "br" ? brotliDecompressSync(body) : encoding === "gzip" ? gunzipSync(body) : body).equals(whole.body), `${name}, ${encoding}`)
    }
    const etag = whole.headers.get("etag")!
    for (const other of [head, ...encoded]) assert.equal(other.headers.get("etag"), etag, name)
    assert.equal((await get(name, { headers: { "if-none-match": etag } })).status, 304, name)
  }
  assert.equal((await get("small", { headers: { "if-none-match": monogram.headers.get("etag")! } })).status, 200, "the same page with another icon is sent again")
})
