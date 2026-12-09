import { execFile } from "node:child_process"
import { copyFileSync, createReadStream, existsSync, readdirSync, renameSync, statSync } from "node:fs"
import { join } from "node:path"
import { ANTIGRAVITY_COMMAND } from "@frizz/shared"
import { log } from "../logging.ts"
import { ensureDownloaded } from "../runtime-deferral.ts"
import {
  extractNpmTarball, isMusl, provisionArtifact, provisionedBinary, runtimesProvisioningOff, runtimesRoot, shellWord, sweepSuperseded,
  type ProvisionArtifactOptions, type Provisioned,
} from "../runtimes.ts"
import { findOnPath } from "./acp-agents.ts"

// ANTIGRAVITY OUT OF THE BOX (maintainer, 2026-12-08). Where no `agy` is on PATH, Frizz downloads Google's
// own build on the first Antigravity thread, exactly as Google's install.sh does on the person's machine:
// it reads the platform's manifest (`{version, url, sha512}`), downloads `url` from Google's storage, checks
// the sha512, and keeps the binary under the runtimes root:
//
//   <cache>/runtimes/antigravity/<version>/agy
//
// Nothing is hosted or redistributed by Frizz. It does NOT run `agy install`, which edits the person's shell
// setup, and it does not put the copy on PATH: a hint that tells someone to run it names its full path.
//
// UNPINNED, ON PURPOSE. Google publishes no npm package and no version index, only a manifest naming the
// LATEST build, so there is no older build Frizz could ask for by name. The copy keeps itself current the way
// Google's own install does (`agy` updates its own executable in the background), and, because that was not
// verified for a copy outside `~/.local/bin`, Frizz also re-reads the manifest once a day while it uses the
// copy and brings a newer build down beside it (refresh below). The releaser holds no Antigravity pin.
//
// The Google sign-in is the person's, made in a terminal with this binary; Frizz never makes it or reads it.

export const ANTIGRAVITY_MANIFEST_BASE = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests"
/** Another manifest base, for a verification's own server. The sha512 check still applies. */
export const ANTIGRAVITY_MANIFEST_ENV = "FRIZZ_ANTIGRAVITY_MANIFEST"

const BINARY = process.platform === "win32" ? `${ANTIGRAVITY_COMMAND}.exe` : ANTIGRAVITY_COMMAND
const REFRESH_EVERY_MS = 24 * 60 * 60 * 1000

/** Google's name for a platform's manifest, as install.sh and install.ps1 build it. */
export function antigravityPlatform(platform: NodeJS.Platform = process.platform, arch: string = process.arch, musl: boolean = isMusl()): string | undefined {
  const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : undefined
  if (!cpu) return undefined
  if (platform === "darwin") return `darwin_${cpu}`
  if (platform === "win32") return `windows_${cpu}`
  if (platform === "linux") return `linux_${cpu}${musl ? "_musl" : ""}`
  return undefined
}

export interface AntigravityManifest { version: string; url: string; sha512: string }

/** Read and check the manifest: a version that is safe as a directory name, an https URL, a hex sha512. */
export async function readAntigravityManifest(fetchImpl: typeof globalThis.fetch, base: string, platform: string): Promise<AntigravityManifest> {
  const response = await fetchImpl(`${base}/${platform}.json`)
  if (!response.ok) throw new Error(`Antigravity's release manifest answered ${response.status}`)
  const raw = await response.json() as Partial<Record<keyof AntigravityManifest, unknown>>
  const { version, url, sha512 } = raw
  if (typeof version !== "string" || !/^\d+(\.\d+){1,3}$/u.test(version)) throw new Error("Antigravity's release manifest names no version Frizz reads")
  // https, or a loopback server of a verification's own (ANTIGRAVITY_MANIFEST_ENV). The sha512 guards either.
  if (typeof url !== "string" || !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])/u.test(url)) throw new Error("Antigravity's release manifest names no https download")
  if (typeof sha512 !== "string" || !/^[0-9a-f]{128}$/iu.test(sha512)) throw new Error("Antigravity's release manifest carries no sha512")
  return { version, url, sha512: sha512.toLowerCase() }
}

/** `1.5.26` before `1.5.30`, numerically. */
export function antigravityVersionNewer(candidate: string, than: string): boolean {
  const a = candidate.split(".").map(Number)
  const b = than.split(".").map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d !== 0) return d > 0
  }
  return false
}

/** The newest copy Frizz already holds under `root`, or undefined. */
export function cachedAntigravity(root: string): { bin: string; version: string } | undefined {
  let names: string[]
  try { names = readdirSync(join(root, "antigravity")) } catch { return undefined }
  let best: { bin: string; version: string } | undefined
  for (const name of names) {
    if (name.startsWith(".") || !/^\d+(\.\d+){1,3}$/u.test(name)) continue
    const bin = provisionedBinary("antigravity", root, name)
    if (bin && (!best || antigravityVersionNewer(name, best.version))) best = { bin, version: name }
  }
  return best
}

/** Whether Frizz can fetch `agy` on this machine when it has none. */
export function antigravityProvisionable(env: NodeJS.ProcessEnv = process.env): boolean {
  return !runtimesProvisioningOff(env) && antigravityPlatform() !== undefined
}

export interface ResolvedAntigravity {
  bin: string
  /** `path`: the person's own `agy`, which Frizz leaves alone. `provisioned`: Frizz's copy. */
  source: "path" | "provisioned"
}

/** The `agy` on this machine now: the person's own on PATH first, then Frizz's copy. Fetches nothing. */
export function resolveAntigravityBin(env: NodeJS.ProcessEnv = process.env): ResolvedAntigravity | undefined {
  const onPath = findOnPath(ANTIGRAVITY_COMMAND, env)
  if (onPath) return { bin: onPath, source: "path" }
  if (runtimesProvisioningOff(env)) return undefined
  const cached = cachedAntigravity(runtimesRoot(env))
  return cached ? { bin: cached.bin, source: "provisioned" } : undefined
}

export interface ProvisionAntigravityOptions extends Pick<ProvisionArtifactOptions, "fetch" | "onProgress" | "onDownload" | "stallReconnectMs" | "stallGiveUpMs" | "backoffMs" | "rename"> {
  root: string
  /** The manifest base URL (tests and mirrors). */
  manifestBase?: string
  platform?: string
}

/** Fetch the build Google's manifest names as latest into `<root>/antigravity/<version>/`, unless it is there. */
export async function provisionAntigravity(options: ProvisionAntigravityOptions): Promise<Provisioned> {
  const platform = options.platform ?? antigravityPlatform()
  if (!platform) throw new Error(`Google publishes no Antigravity CLI for ${process.platform}-${process.arch}`)
  const fetchImpl = options.fetch ?? globalThis.fetch
  const manifest = await readAntigravityManifest(fetchImpl, options.manifestBase ?? ANTIGRAVITY_MANIFEST_BASE, platform)
  const raw = new URL(manifest.url).pathname.endsWith(".exe")
  return provisionArtifact("antigravity", {
    ...options,
    label: manifest.version,
    named: `Antigravity ${manifest.version}`,
    binary: BINARY,
    // The registry's form of the same digest, so the download goes through the one checked path.
    source: async () => ({ url: manifest.url, integrity: `sha512-${Buffer.from(manifest.sha512, "hex").toString("base64")}`, pkg: manifest.url, packageVersion: manifest.version }),
    unpack: async (file, dir) => {
      const bin = join(dir, BINARY)
      // Windows is the bare executable; everywhere else a tar.gz holding one file, `antigravity`.
      if (raw) {
        copyFileSync(file, bin)
        return bin
      }
      await extractNpmTarball(createReadStream(file), dir, 0)
      const unpacked = join(dir, "antigravity")
      if (!existsSync(unpacked)) return undefined
      renameSync(unpacked, bin)
      return bin
    },
  })
}

function manifestBase(env: NodeJS.ProcessEnv): string {
  return env[ANTIGRAVITY_MANIFEST_ENV]?.trim() || ANTIGRAVITY_MANIFEST_BASE
}

/**
 * The `agy` to run, fetching Google's latest build first when this machine has none. Callers that arrive
 * together share one download, and the composer's toast reads its progress (runtime-deferral.ts). Throws
 * when there is no `agy` and Frizz cannot fetch one here.
 */
export async function ensureAntigravityBin(env: NodeJS.ProcessEnv = process.env): Promise<ResolvedAntigravity> {
  const found = resolveAntigravityBin(env)
  if (found) {
    if (found.source === "provisioned") refreshSoon(env, found.bin)
    return found
  }
  if (!antigravityProvisionable(env)) throw new Error(`\`${ANTIGRAVITY_COMMAND}\` is not on PATH, and Frizz cannot fetch it on ${process.platform}-${process.arch}`)
  const root = runtimesRoot(env)
  await ensureDownloaded("antigravity", async (onProgress, onDownload) => {
    const provisioned = await provisionAntigravity({ root, manifestBase: manifestBase(env), onProgress, onDownload })
    if (provisioned.fetched) log.info("antigravity", `downloaded Antigravity ${provisioned.label} to ${provisioned.bin}`)
    lastRefresh = Date.now()
  })
  const cached = cachedAntigravity(root)
  if (!cached) throw new Error("Antigravity was downloaded, but no copy is under the runtimes root")
  return { bin: cached.bin, source: "provisioned" }
}

let lastRefresh = 0
let refreshing: Promise<unknown> | undefined

/** Once a day, read the manifest and bring a newer build down beside the copy in use; the next open runs
 *  it, and the sweep retires the old one once no agent runs out of it. Never in the way of a thread. */
function refreshSoon(env: NodeJS.ProcessEnv, bin: string): void {
  if (refreshing || Date.now() - lastRefresh < REFRESH_EVERY_MS) return
  lastRefresh = Date.now()
  refreshing = refreshAntigravity(env, bin)
    .catch((err: unknown) => log.info("antigravity", `could not check for a newer Antigravity: ${err instanceof Error ? err.message : String(err)}`))
    .finally(() => { refreshing = undefined })
}

/** The refresh itself, exported for its test. Compares against what the copy says it is, since `agy` may
 *  have updated itself in place. */
export async function refreshAntigravity(env: NodeJS.ProcessEnv, bin: string, options: { fetch?: typeof globalThis.fetch; version?: (bin: string) => Promise<string | undefined> } = {}): Promise<Provisioned | undefined> {
  const platform = antigravityPlatform()
  if (!platform) return undefined
  const root = runtimesRoot(env)
  const manifest = await readAntigravityManifest(options.fetch ?? globalThis.fetch, manifestBase(env), platform)
  const running = await (options.version ?? antigravityBinaryVersion)(bin)
  if (running && !antigravityVersionNewer(manifest.version, running)) return undefined
  const provisioned = await provisionAntigravity({ root, manifestBase: manifestBase(env), platform, ...(options.fetch ? { fetch: options.fetch } : {}) })
  if (provisioned.fetched) log.info("antigravity", `downloaded Antigravity ${provisioned.label}; new threads run it`)
  sweepSuperseded("antigravity", root, provisioned.label, { log: (level, message) => log[level]("antigravity", message) })
  return provisioned
}

/** `agy --version`, cached per binary until it changes on disk. */
const versionCache = new Map<string, { mtimeMs: number; version: string | undefined }>()
export function antigravityBinaryVersion(bin: string): Promise<string | undefined> {
  let mtimeMs = -1
  try { mtimeMs = statSync(bin).mtimeMs } catch { return Promise.resolve(undefined) }
  const cached = versionCache.get(bin)
  if (cached && cached.mtimeMs === mtimeMs) return Promise.resolve(cached.version)
  return new Promise((resolve) => {
    execFile(bin, ["--version"], { timeout: 20_000 }, (err, stdout) => {
      const version = err ? undefined : /(\d+(?:\.\d+){1,3})/u.exec(String(stdout))?.[1]
      versionCache.set(bin, { mtimeMs, version })
      resolve(version)
    })
  })
}

/** How to run this `agy` in a terminal, for a sign-in hint: `agy` for the person's own, the full path of
 *  Frizz's copy (on nobody's PATH), quoted for a shell when it holds a space. */
export function antigravityCommand(resolved: ResolvedAntigravity | undefined): string {
  return !resolved || resolved.source === "path" ? ANTIGRAVITY_COMMAND : shellWord(resolved.bin)
}
