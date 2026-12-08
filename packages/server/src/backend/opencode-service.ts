import { execFile, spawn } from "node:child_process"
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { log } from "../logging.ts"
import { ensureDownloaded } from "../runtime-deferral.ts"
import { leaseRuntime } from "../runtime-lease.ts"
import {
  OPENCODE_VERSION, RUNTIMES_REGISTRY_ENV, pinnedBinaryPath, provisionRuntime, provisionedBinary, runtimeCoordinates,
  runtimesProvisioningOff, runtimesRoot, shellWord, sweepSuperseded, type RuntimeCoordinates,
} from "../runtimes.ts"
import { findOnPath } from "./acp-agents.ts"
import { asObject, asString } from "./opencode-types.ts"
import { inheritWorkerEnvironment } from "./worker-env.ts"

// Finding the person's OpenCode (ARCHITECTURE.md § OpenCode backend). Frizz connects to the managed
// background service OpenCode already runs for itself, the one its terminal and desktop clients share, and
// never runs a private one: the service holds the database and sweeps a restarted turn, and an
// unregistered server sharing that database does neither.
//
// `opencode service start` is called only when nothing healthy is registered, because it REPLACES a healthy
// service of another version. Frizz never stops or restarts the service: other clients are attached to it.
//
// WHICH OPENCODE (maintainer, 2026-12-08: OpenCode should work out of the box). `FRIZZ_OPENCODE_BIN` wins
// outright. Then the person's own `opencode` on PATH, whenever its version reads at or above the minimum.
// Only where there is none does Frizz use its own pinned copy (runtimes.ts OPENCODE_VERSION), fetched on
// the first OpenCode thread and never at boot. The order is forced by the shared service: OpenCode's own
// terminal and desktop clients replace a service of any other version (OpenCode's
// `parity/deviations/S03-never-replace.md`), so a Frizz pin beside the person's own `opencode` would have
// each restart the other's service and kill every running command in it. An `opencode` on PATH whose
// version cannot be read does not fall through to the pin, for the same reason: a slow `--version` under
// load must not start a rival service.

export const OPENCODE_MIN_VERSION = "2.0.27"
const START_WAIT_MS = 30_000

export interface OpencodeRegistration { id?: string; version?: string; url: string; pid?: number; password?: string }

/** Its `password` is a credential: never log this object, and never hand it to a worker. */
export function readOpencodeRegistration(env: NodeJS.ProcessEnv = process.env): OpencodeRegistration | undefined {
  let raw: unknown
  try { raw = JSON.parse(readFileSync(opencodeRegistrationPath(env), "utf8")) } catch { return undefined }
  const obj = asObject(raw)
  const url = asString(obj?.url)
  if (!obj || !url) return undefined
  return {
    url,
    ...(asString(obj.id) ? { id: obj.id as string } : {}),
    ...(asString(obj.version) ? { version: obj.version as string } : {}),
    ...(typeof obj.pid === "number" ? { pid: obj.pid } : {}),
    ...(asString(obj.password) ? { password: obj.password as string } : {}),
  }
}

export function opencodeRegistrationPath(env: NodeJS.ProcessEnv = process.env): string {
  const state = env.XDG_STATE_HOME?.trim() || join(env.HOME?.trim() || homedir(), ".local", "state")
  return join(state, "opencode", "service.json")
}

/** Dotted versions, numerically. A pre-release suffix reads as its base version. */
export function opencodeVersionAtLeast(version: string | undefined, min: string): boolean {
  if (!version) return false
  const parts = (v: string) => v.replace(/^v/, "").split(/[-+]/)[0]!.split(".").map((n) => Number.parseInt(n, 10) || 0)
  const a = parts(version)
  const b = parts(min)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d !== 0) return d > 0
  }
  return true
}


const versionCache = new Map<string, { mtimeMs: number; version: string | undefined }>()

/** `opencode --version`, cached per binary until it changes on disk, for the composer: it answers whether
 *  the native entry is offered without ever starting a service for someone who does not use OpenCode. */
export function opencodeBinaryVersion(bin: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  let mtimeMs = -1
  try { mtimeMs = statSync(bin).mtimeMs } catch { return Promise.resolve(undefined) }
  const cached = versionCache.get(bin)
  if (cached && cached.mtimeMs === mtimeMs) return Promise.resolve(cached.version)
  return new Promise((resolve) => {
    execFile(bin, ["--version"], { timeout: 20_000, env: inheritWorkerEnvironment(env) }, (err, stdout) => {
      const version = err ? undefined : /(\d+\.\d+\.\d+[\w.+-]*)/.exec(String(stdout))?.[1]
      versionCache.set(bin, { mtimeMs, version })
      resolve(version)
    })
  })
}

/** The OpenCode this machine runs, and where it came from. */
export type OpencodeResolution =
  /** `FRIZZ_OPENCODE_BIN`, or the person's own `opencode` on PATH: never provisioned around. */
  | { source: "override" | "path"; bin: string; version?: string }
  /** Frizz's pinned copy. `bin` is where it is, or where it will land on the first thread (`onDisk` false). */
  | { source: "pinned"; bin: string; version: string; onDisk: boolean; coordinates: RuntimeCoordinates; root: string }
  /** Nothing to run: `reason` says why, and `bin`/`version` name an `opencode` on PATH too old to use. */
  | { source: "none"; reason: string; bin?: string; version?: string }

/** Which OpenCode to run (see WHICH OPENCODE above). Reads `opencode --version` of a PATH copy, cached per
 *  binary; starts nothing else and fetches nothing. */
export async function resolveOpencode(env: NodeJS.ProcessEnv = process.env): Promise<OpencodeResolution> {
  const resolved = await resolveUnrecorded(env)
  if (resolved.source !== "none") lastCommand = resolved.source === "path" ? "opencode" : shellWord(resolved.bin)
  return resolved
}

async function resolveUnrecorded(env: NodeJS.ProcessEnv): Promise<OpencodeResolution> {
  const override = env.FRIZZ_OPENCODE_BIN?.trim()
  if (override) {
    if (!existsSync(override)) return { source: "none", reason: `OpenCode is not installed at ${override}, where FRIZZ_OPENCODE_BIN points.` }
    return { source: "override", bin: override, ...await versionOf(override, env) }
  }
  const onPath = findOnPath("opencode", env) ?? undefined
  let tooOld: string | undefined
  if (onPath) {
    const version = await opencodeBinaryVersion(onPath, env)
    if (!version) return { source: "none", bin: onPath, reason: `Could not read the version of ${onPath}.` }
    if (opencodeVersionAtLeast(version, OPENCODE_MIN_VERSION)) return { source: "path", bin: onPath, version }
    tooOld = version
  }
  const missing = onPath && tooOld ? `OpenCode ${tooOld} is older than ${OPENCODE_MIN_VERSION}.` : "OpenCode is not installed, or `opencode` is not on PATH."
  const old = onPath && tooOld ? { bin: onPath, version: tooOld } : {}
  // The test runner's switch: a suite never fetches a runtime, so it sees PATH alone, as before 2026-12-08.
  if (runtimesProvisioningOff(env)) return { source: "none", reason: missing, ...old }
  const coordinates = runtimeCoordinates("opencode")
  if (!coordinates) return { source: "none", reason: `${missing} Frizz has no OpenCode build for ${process.platform}-${process.arch}.`, ...old }
  const root = runtimesRoot(env)
  const provisioned = provisionedBinary("opencode", root, coordinates.label)
  return { source: "pinned", bin: provisioned ?? pinnedBinaryPath("opencode", root, coordinates), version: OPENCODE_VERSION, onDisk: provisioned !== undefined, coordinates, root }
}

async function versionOf(bin: string, env: NodeJS.ProcessEnv): Promise<{ version?: string }> {
  const version = await opencodeBinaryVersion(bin, env)
  return version ? { version } : {}
}

/** The OpenCode executable already on this machine, or undefined. Never fetches: a pin that has not come
 *  down yet is undefined here. */
export async function resolveOpencodeBinary(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const resolved = await resolveOpencode(env)
  if (resolved.source === "none") return undefined
  if (resolved.source === "pinned" && !resolved.onDisk) return undefined
  return resolved.bin
}

/**
 * The OpenCode executable to run, fetching Frizz's pinned copy first when that is the one and it is not
 * on disk yet. Callers that arrive together share one download, and the composer's toast reads its
 * progress (runtime-deferral.ts). Throws when there is nothing to run.
 */
export async function ensureOpencodeBinary(env: NodeJS.ProcessEnv = process.env): Promise<Exclude<OpencodeResolution, { source: "none" }>> {
  const resolved = await resolveOpencode(env)
  if (resolved.source === "none") throw new Error(resolved.reason)
  if (resolved.source !== "pinned" || resolved.onDisk) return resolved
  const { coordinates, root } = resolved
  await ensureDownloaded("opencode", async (onProgress, onDownload) => {
    const provisioned = await provisionRuntime("opencode", { root, coordinates, registry: env[RUNTIMES_REGISTRY_ENV], onProgress, onDownload })
    if (provisioned.fetched) log.info("opencode", `provisioned OpenCode ${provisioned.label} at ${provisioned.bin}`)
    // The pin this server names stays; an older one goes unless the service still runs out of it.
    sweepSuperseded("opencode", root, coordinates.label, { log: (level, message) => log[level]("opencode", message) })
  })
  const bin = provisionedBinary("opencode", root, coordinates.label)
  if (!bin) throw new Error(`OpenCode ${coordinates.label} was downloaded, but ${resolved.bin} is not there.`)
  return { ...resolved, bin, onDisk: true }
}

let lastCommand = "opencode"

/**
 * How to run this machine's OpenCode CLI in a terminal, for a hint such as `<it> auth login`: `opencode`,
 * or the full path of Frizz's copy, which is on nobody's PATH, quoted for a shell when it holds a space.
 * The OpenCode last resolved, which is the one a running thread's service came from.
 */
export function opencodeCommandHint(): string {
  return lastCommand
}

/** Whether this machine should offer the native backend: an adequate OpenCode is here, or Frizz can fetch
 *  one (`provisioned`, with `onDisk` false until the first thread brings it down). */
export async function opencodeNativeAvailable(env: NodeJS.ProcessEnv = process.env): Promise<{ available: boolean; version?: string; reason?: string; provisioned?: boolean }> {
  const resolved = await resolveOpencode(env)
  if (resolved.source === "none") return { available: false, ...(resolved.version ? { version: resolved.version } : {}), reason: resolved.reason }
  if (resolved.source === "pinned") return { available: true, version: resolved.version, provisioned: true }
  if (!resolved.version) return { available: false, reason: `Could not read the version of ${resolved.bin}.` }
  if (!opencodeVersionAtLeast(resolved.version, OPENCODE_MIN_VERSION)) return { available: false, version: resolved.version, reason: `OpenCode ${resolved.version} is older than ${OPENCODE_MIN_VERSION}.` }
  return { available: true, version: resolved.version }
}

function authHeader(reg: OpencodeRegistration): Record<string, string> {
  return reg.password ? { authorization: `Basic ${Buffer.from(`opencode:${reg.password}`).toString("base64")}` } : {}
}

/** Whether the registered service answers, and what it says it is. */
export async function probeOpencodeService(reg: OpencodeRegistration, timeoutMs = 3_000): Promise<{ version?: string } | undefined> {
  try {
    const res = await fetch(`${reg.url}/api/info`, { headers: authHeader(reg), signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return undefined
    const info = asObject(await res.json())
    return { ...(asString(info?.version) ? { version: info!.version as string } : {}) }
  } catch {
    return undefined
  }
}

export interface OpencodeDiscovery { registration: OpencodeRegistration; version?: string }

/** A healthy registered service, without starting one. */
export async function discoverOpencodeService(env: NodeJS.ProcessEnv = process.env): Promise<OpencodeDiscovery | undefined> {
  const registration = readOpencodeRegistration(env)
  if (!registration) return undefined
  const info = await probeOpencodeService(registration)
  return info ? { registration, ...(info.version ? { version: info.version } : {}) } : undefined
}

let starting: Promise<OpencodeDiscovery> | undefined

/** A healthy service, starting one only when none is registered or it stopped answering. Shared across
 *  the projects on this server, so two dispatches at once run `service start` once. */
export function ensureOpencodeService(env: NodeJS.ProcessEnv = process.env, opts: { waitMs?: number } = {}): Promise<OpencodeDiscovery> {
  if (starting) return starting
  starting = ensure(env, opts.waitMs ?? START_WAIT_MS).finally(() => { starting = undefined })
  return starting
}

async function ensure(env: NodeJS.ProcessEnv, waitMs: number): Promise<OpencodeDiscovery> {
  const existing = await discoverOpencodeService(env)
  if (existing) return checked(existing, env)
  const resolved = await ensureOpencodeBinary(env)
  const bin = resolved.bin
  // `service start` says why it failed on stderr (the managed port is fixed per machine, 49374 on 2.2.5, so
  // a service under another HOME holding it is the usual reason). That goes to a file rather than a pipe:
  // the server it starts may inherit the descriptor, and a pipe would break under it when Frizz exits.
  const errDir = mkdtempSync(join(tmpdir(), "frizz-opencode-start-"))
  const errPath = join(errDir, "stderr")
  const errFd = openSync(errPath, "w")
  let code: number | null = null
  try {
    await new Promise<void>((resolve, reject) => {
      // The service outlives this server, and the environment it starts with is what a session's shell falls
      // back on, so it takes the worker's filtered environment rather than Frizz's own control plane.
      // Frizz's own copy never updates itself: OpenCode's updater finds no install method for a binary in
      // Frizz's cache anyway, and this keeps it from asking. The pin moves with a Frizz release instead.
      const serviceEnv = resolved.source === "pinned" ? { ...inheritWorkerEnvironment(env), OPENCODE_DISABLE_AUTOUPDATE: "1" } : inheritWorkerEnvironment(env)
      const child = spawn(bin, ["service", "start"], { env: serviceEnv, stdio: ["ignore", "ignore", errFd], detached: true })
      child.once("error", (err) => reject(new Error(`Could not start OpenCode's service (${bin}): ${err.message}`)))
      child.once("exit", (exit) => { code = exit; resolve() })
      child.unref()
    })
  } finally {
    closeSync(errFd)
  }
  const reason = code ? opencodeStartError(readFileSync(errPath, "utf8")) : undefined
  rmSync(errDir, { recursive: true, force: true })
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    const found = await discoverOpencodeService(env)
    if (found) {
      // The service runs out of the pin's directory long after this server is gone, so it holds a lease
      // on it, and a later pin's sweep leaves that directory alone while the service lives.
      if (resolved.source === "pinned" && found.registration.pid) leaseRuntime(bin, "opencode-service", found.registration.pid)
      return checked(found, env)
    }
    if (reason) break
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(reason
    ? `\`opencode service start\` failed: ${reason}`
    : "`opencode service start` finished, but no healthy OpenCode service registered itself.")
}

/** The sentence worth showing from a failed `opencode service start`: its last `Error:` line that says
 *  something more than that a process exited. */
export function opencodeStartError(stderr: string): string | undefined {
  const lines = stderr.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("Error:")).map((l) => l.slice("Error:".length).trim())
  const useful = lines.filter((l) => l && !/^Server process exited with code/.test(l))
  const line = useful.at(-1) ?? lines.at(-1)
  return line ? line.slice(0, 400) : undefined
}

function checked(found: OpencodeDiscovery, env: NodeJS.ProcessEnv): OpencodeDiscovery {
  if (found.version && !opencodeVersionAtLeast(found.version, OPENCODE_MIN_VERSION)) {
    // Frizz never replaces a service someone else started, even with a newer copy of its own to hand.
    const upgrade = findOnPath("opencode", env) ? "Upgrade it with `opencode upgrade`" : "Upgrade the OpenCode that started it"
    throw new Error(`The running OpenCode service is ${found.version}; Frizz needs ${OPENCODE_MIN_VERSION} or newer. ${upgrade}, then retry.`)
  }
  return found
}
