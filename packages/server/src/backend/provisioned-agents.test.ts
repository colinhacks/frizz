// OpenCode and Antigravity out of the box (runtimes.ts, opencode-service.ts, antigravity-runtime.ts): which
// binary runs, and the download that brings Frizz's own copy down, against a LOCAL server that plays npm and
// Google's manifest with real gzipped tarballs. Nothing here reaches the network or the machine's runtimes.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, afterEach, before, beforeEach, test } from "node:test"
import { gzipSync } from "node:zlib"
import { resetDeferredRuntimes } from "../runtime-deferral.ts"
import { OPENCODE_VERSION, RUNTIMES_MODE_ENV, opencodePlatformKey, pinnedBinaryPath, runtimeCoordinates, shellWord } from "../runtimes.ts"
import { AntigravityBridge } from "./antigravity-bridge.ts"
import {
  antigravityCommand, antigravityPlatform, cachedAntigravity, ensureAntigravityBin, provisionAntigravity, readAntigravityManifest, refreshAntigravity,
  resolveAntigravityBin,
} from "./antigravity-runtime.ts"
import { ensureOpencodeBinary, opencodeNativeAvailable, resolveOpencode, resolveOpencodeBinary } from "./opencode-service.ts"

// --- a gzipped ustar writer, just enough for a one-file archive -------------------------------------

function header(name: string, size: number, mode: number): Buffer {
  const block = Buffer.alloc(512)
  block.write(name, 0, 100, "utf8")
  block.write(mode.toString(8).padStart(7, "0"), 100, 8, "latin1")
  block.write("0000000", 108, 8, "latin1")
  block.write("0000000", 116, 8, "latin1")
  block.write(size.toString(8).padStart(11, "0"), 124, 12, "latin1")
  block.write("00000000000", 136, 12, "latin1")
  block.write("        ", 148, 8, "latin1")
  block.write("0", 156, 1, "latin1")
  block.write("ustar\0", 257, 6, "latin1")
  block.write("00", 263, 2, "latin1")
  let sum = 0
  for (const byte of block) sum += byte
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "latin1")
  return block
}

function tarball(files: Array<{ name: string; data: string }>): Buffer {
  const parts: Buffer[] = []
  for (const file of files) {
    const data = Buffer.from(file.data)
    parts.push(header(file.name, data.length, 0o755), data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  parts.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(parts))
}

// --- one local server: npm's manifest and tarball routes, and Google's manifests -----------------------

let server: Server
let base = ""
const routes = new Map<string, { type: string; body: Buffer }>()
const hits: string[] = []

before(async () => {
  server = createServer((req, res) => {
    hits.push(req.url ?? "")
    const route = routes.get(req.url ?? "")
    if (!route) { res.statusCode = 404; res.end(); return }
    res.setHeader("content-type", route.type)
    res.setHeader("content-length", String(route.body.length))
    res.end(route.body)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`
})
after(() => server.close())

// The suite runs with provisioning off (scripts/run-tests.mjs), which is exactly what these tests lift,
// inside their own runtimes root, one at a time.
let mode: string | undefined
beforeEach(() => {
  mode = process.env[RUNTIMES_MODE_ENV]
  delete process.env[RUNTIMES_MODE_ENV]
  routes.clear()
  hits.length = 0
  resetDeferredRuntimes()
})
afterEach(() => {
  if (mode === undefined) delete process.env[RUNTIMES_MODE_ENV]
  else process.env[RUNTIMES_MODE_ENV] = mode
})

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "provisioned-agents-"))
}

/** A directory holding one fake `opencode` that prints `version`, or fails `--version` when it is undefined. */
function pathWithOpencode(version: string | undefined): string {
  const dir = scratch()
  const bin = join(dir, "opencode")
  writeFileSync(bin, version ? `#!/bin/sh\necho "opencode v${version}"\n` : "#!/bin/sh\nexit 3\n")
  chmodSync(bin, 0o755)
  return dir
}

function envFor(root: string, path: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { PATH: path, HOME: join(root, "home"), FRIZZ_RUNTIMES_DIR: join(root, "runtimes"), FRIZZ_RUNTIMES_REGISTRY: base, ...extra }
}

/** Serve OpenCode's pinned platform package for this machine, as npm would. */
function serveOpencode(bytes = tarball([{ name: "package/bin/opencode", data: "#!/bin/sh\necho 'opencode v2.4.6'\n" }]), integrity?: string): void {
  const coordinates = runtimeCoordinates("opencode")!
  const key = `${coordinates.pkg}@${coordinates.packageVersion}`
  routes.set(`/${coordinates.pkg.replace("/", "%2F")}/${coordinates.packageVersion}`, {
    type: "application/json",
    body: Buffer.from(JSON.stringify({ dist: { tarball: `${base}/tgz/${encodeURIComponent(key)}`, integrity: integrity ?? `sha512-${createHash("sha512").update(bytes).digest("base64")}` } })),
  })
  routes.set(`/tgz/${encodeURIComponent(key)}`, { type: "application/octet-stream", body: bytes })
}

// --- OpenCode: which one runs -----------------------------------------------------------------------

test("opencode: an adequate opencode on PATH wins over the pin, and FRIZZ_OPENCODE_BIN wins over both", async () => {
  const root = scratch()
  const path = pathWithOpencode("2.2.5")
  const resolved = await resolveOpencode(envFor(root, path))
  assert.equal(resolved.source, "path")
  assert.equal(resolved.source === "path" && resolved.version, "2.2.5")

  const own = join(scratch(), "my-opencode")
  writeFileSync(own, "#!/bin/sh\necho 'opencode v2.1.0'\n")
  chmodSync(own, 0o755)
  const overridden = await resolveOpencode(envFor(root, path, { FRIZZ_OPENCODE_BIN: own }))
  assert.equal(overridden.source, "override")
  assert.equal(overridden.source === "override" && overridden.bin, own)
  const missing = await resolveOpencode(envFor(root, path, { FRIZZ_OPENCODE_BIN: join(root, "nope") }))
  assert.equal(missing.source, "none", "an override that names nothing is not provisioned around")
  assert.equal(hits.length, 0, "resolving fetches nothing")
})

test("opencode: with none on PATH, or one below the minimum, the pin is the answer, not yet on disk", async () => {
  const root = scratch()
  const coordinates = runtimeCoordinates("opencode")!
  const where = pinnedBinaryPath("opencode", join(root, "runtimes"), coordinates)
  for (const path of [scratch(), pathWithOpencode("2.0.3")]) {
    const resolved = await resolveOpencode(envFor(root, path))
    assert.equal(resolved.source, "pinned")
    assert.ok(resolved.source === "pinned" && !resolved.onDisk && resolved.bin === where && resolved.version === OPENCODE_VERSION)
  }
  const offered = await opencodeNativeAvailable(envFor(root, scratch()))
  assert.deepEqual(offered, { available: true, version: OPENCODE_VERSION, provisioned: true })
  assert.equal(await resolveOpencodeBinary(envFor(root, scratch())), undefined, "a pin not on disk is nothing to run yet")
  assert.equal(hits.length, 0, "offering it fetches nothing")
})

test("opencode: an opencode on PATH whose version cannot be read does not fall through to the pin", async () => {
  const resolved = await resolveOpencode(envFor(scratch(), pathWithOpencode(undefined)))
  assert.equal(resolved.source, "none", "a slow or broken --version must not start a rival service from the pin")
})

test("opencode: with provisioning off (the suite's switch, on the process), there is no pin", async () => {
  process.env[RUNTIMES_MODE_ENV] = "path"
  const resolved = await resolveOpencode(envFor(scratch(), scratch()))
  assert.equal(resolved.source, "none")
  assert.equal((await opencodeNativeAvailable(envFor(scratch(), scratch()))).available, false)
})

test("opencode: the first need downloads the pin through the registry, checked, and the next finds it on disk", async () => {
  const root = scratch()
  serveOpencode()
  const env = envFor(root, scratch())
  const ready = await ensureOpencodeBinary(env)
  assert.equal(ready.source, "pinned")
  assert.equal(ready.bin, pinnedBinaryPath("opencode", join(root, "runtimes"), runtimeCoordinates("opencode")!))
  assert.match(readFileSync(ready.bin, "utf8"), /opencode v2\.4\.6/)
  assert.ok((statSync(ready.bin).mode & 0o111) !== 0, "the binary is executable")
  const fetched = hits.length
  const again = await resolveOpencode(env)
  assert.ok(again.source === "pinned" && again.onDisk)
  assert.equal(await resolveOpencodeBinary(env), ready.bin)
  await ensureOpencodeBinary(env)
  assert.equal(hits.length, fetched, "a pin on disk is not fetched again")
})

test("opencode: a tarball that does not match the registry's sha512 is refused, and nothing lands", async () => {
  const root = scratch()
  serveOpencode(undefined, `sha512-${createHash("sha512").update("something else").digest("base64")}`)
  const env = envFor(root, scratch())
  await assert.rejects(ensureOpencodeBinary(env), /integrity mismatch/)
  const resolved = await resolveOpencode(env)
  assert.ok(resolved.source === "pinned" && !resolved.onDisk)
})

test("opencode: the platform package names Windows `windows` and takes the baseline build on x64", () => {
  assert.equal(opencodePlatformKey("darwin", "arm64", false), "darwin-arm64")
  assert.equal(opencodePlatformKey("darwin", "x64", false), "darwin-x64-baseline")
  assert.equal(opencodePlatformKey("linux", "x64", true), "linux-x64-baseline-musl")
  assert.equal(opencodePlatformKey("linux", "arm64", true), "linux-arm64-musl")
  assert.equal(opencodePlatformKey("win32", "x64", false), "windows-x64-baseline")
  assert.equal(opencodePlatformKey("win32", "arm64", false), "windows-arm64")
  assert.deepEqual(runtimeCoordinates("opencode", "win32", "arm64", false), { pkg: "@opencode/cli-windows-arm64", packageVersion: OPENCODE_VERSION, label: OPENCODE_VERSION, binary: "opencode.exe" })
})

// --- Antigravity: Google's manifest, latest only ----------------------------------------------------

const AGY = "#!/bin/sh\necho 1.5.26\n"

function serveAntigravity(platform: string, version: string, opts: { sha512?: string; body?: Buffer; raw?: boolean } = {}): void {
  const body = opts.body ?? (opts.raw ? Buffer.from(AGY) : tarball([{ name: "antigravity", data: AGY.replace("1.5.26", version) }]))
  const file = opts.raw ? `/agy/${version}/cli.exe` : `/agy/${version}/cli.tar.gz`
  routes.set(file, { type: "application/octet-stream", body })
  routes.set(`/manifests/${platform}.json`, {
    type: "application/json",
    body: Buffer.from(JSON.stringify({ version, url: `${base}${file}`, sha512: opts.sha512 ?? createHash("sha512").update(body).digest("hex") })),
  })
}

test("antigravity: Google's platform names, as its installers build them", () => {
  assert.equal(antigravityPlatform("darwin", "arm64", false), "darwin_arm64")
  assert.equal(antigravityPlatform("darwin", "x64", false), "darwin_amd64")
  assert.equal(antigravityPlatform("linux", "x64", true), "linux_amd64_musl")
  assert.equal(antigravityPlatform("linux", "arm64", false), "linux_arm64")
  assert.equal(antigravityPlatform("win32", "x64", false), "windows_amd64")
  assert.equal(antigravityPlatform("freebsd", "x64", false), undefined)
})

test("antigravity: the manifest's build is fetched, checked against its sha512 and kept as <version>/agy", async () => {
  const root = scratch()
  serveAntigravity("darwin_arm64", "1.5.26")
  const provisioned = await provisionAntigravity({ root, manifestBase: `${base}/manifests`, platform: "darwin_arm64" })
  assert.equal(provisioned.label, "1.5.26")
  assert.equal(provisioned.bin, join(root, "antigravity", "1.5.26", process.platform === "win32" ? "agy.exe" : "agy"))
  assert.match(readFileSync(provisioned.bin, "utf8"), /1\.5\.26/)
  assert.deepEqual(cachedAntigravity(root), { bin: provisioned.bin, version: "1.5.26" })
  // Windows: the bare executable, copied as it came.
  serveAntigravity("windows_amd64", "1.5.27", { raw: true })
  const raw = await provisionAntigravity({ root, manifestBase: `${base}/manifests`, platform: "windows_amd64" })
  assert.equal(readFileSync(raw.bin, "utf8"), AGY)
  assert.equal(cachedAntigravity(root)?.version, "1.5.27", "the newest copy is the one used")
})

test("antigravity: a download that does not match the manifest's sha512 is refused, and nothing lands", async () => {
  const root = scratch()
  serveAntigravity("linux_amd64", "1.5.26", { sha512: "0".repeat(128) })
  await assert.rejects(provisionAntigravity({ root, manifestBase: `${base}/manifests`, platform: "linux_amd64" }), /integrity mismatch/)
  assert.equal(cachedAntigravity(root), undefined)
})

test("antigravity: a manifest Frizz cannot trust is refused before anything is downloaded", async () => {
  const bad = (manifest: unknown) => routes.set("/manifests/darwin_arm64.json", { type: "application/json", body: Buffer.from(JSON.stringify(manifest)) })
  const read = () => readAntigravityManifest(globalThis.fetch, `${base}/manifests`, "darwin_arm64")
  bad({ version: "../../etc", url: "https://x/y.tar.gz", sha512: "a".repeat(128) })
  await assert.rejects(read(), /no version/)
  bad({ version: "1.5.26", url: "http://example.com/y.tar.gz", sha512: "a".repeat(128) })
  await assert.rejects(read(), /no https download/)
  bad({ version: "1.5.26", url: "https://x/y.tar.gz", sha512: "abc" })
  await assert.rejects(read(), /no sha512/)
})

test("antigravity: the person's own agy wins; Frizz's copy only stands in for none, and the hint names its path", async () => {
  const root = scratch()
  serveAntigravity(antigravityPlatform()!, "1.5.26")
  const empty = scratch()
  const env = envFor(root, empty, { FRIZZ_ANTIGRAVITY_MANIFEST: `${base}/manifests` })
  assert.equal(resolveAntigravityBin(env), undefined)
  const fetched = await ensureAntigravityBin(env)
  assert.equal(fetched.source, "provisioned")
  assert.deepEqual(resolveAntigravityBin(env), fetched)
  assert.equal(antigravityCommand(fetched), shellWord(fetched.bin))
  assert.equal(shellWord("/Users/a b/agy"), "'/Users/a b/agy'")

  const own = scratch()
  writeFileSync(join(own, "agy"), "#!/bin/sh\n")
  chmodSync(join(own, "agy"), 0o755)
  const mine = resolveAntigravityBin(envFor(root, own))
  assert.equal(mine?.source, "path")
  assert.equal(antigravityCommand(mine), "agy")

  process.env[RUNTIMES_MODE_ENV] = "path"
  assert.equal(resolveAntigravityBin(env), undefined, "with provisioning off, only PATH counts")
})

test("antigravity: the daily refresh brings a newer build down beside the old one and retires it, and leaves a current one alone", async () => {
  const root = scratch()
  const platform = antigravityPlatform()!
  const env = envFor(root, scratch(), { FRIZZ_ANTIGRAVITY_MANIFEST: `${base}/manifests` })
  serveAntigravity(platform, "1.5.26")
  const first = await provisionAntigravity({ root: join(root, "runtimes"), manifestBase: `${base}/manifests`, platform })
  assert.equal(await refreshAntigravity(env, first.bin, { version: async () => "1.5.26" }), undefined, "nothing newer: nothing fetched")
  assert.equal(await refreshAntigravity(env, first.bin, { version: async () => "1.5.30" }), undefined, "agy updated itself past the manifest: nothing fetched")
  serveAntigravity(platform, "1.5.31")
  const next = await refreshAntigravity(env, first.bin, { version: async () => "1.5.26" })
  assert.equal(next?.label, "1.5.31")
  assert.equal(cachedAntigravity(join(root, "runtimes"))?.version, "1.5.31")
  assert.equal(existsSync(join(root, "runtimes", "antigravity", "1.5.26")), false, "the old copy, which no agent runs, is retired")
})

test("antigravity: the bridge offers a fetchable agy without starting anything, and lists no models until it is here", async () => {
  const root = scratch()
  const stateDir = join(root, "state")
  mkdirSync(stateDir, { recursive: true })
  const bridge = new AntigravityBridge({
    projectId: "p", stateDir, env: envFor(root, scratch()),
    spawn: () => { throw new Error("nothing may start") },
  })
  assert.equal(bridge.bin(), undefined)
  assert.equal(bridge.available(), true)
  assert.deepEqual(await bridge.models(root), { available: true, models: [] })
  process.env[RUNTIMES_MODE_ENV] = "path"
  assert.equal(bridge.available(), false, "with nothing to fetch, it is not offered")
  assert.equal((await bridge.models(root)).available, false)
  assert.equal(hits.length, 0)
})
