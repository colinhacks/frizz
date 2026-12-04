import { readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// ---- ANTHROPIC REFUSED THE NETWORK: the read side and the probe -----------------------------------
// When the request leaves from a network Anthropic does not serve (an unsupported region, a hosting
// network, a proxy or VPN it refuses), Claude Code writes ONE synthetic assistant record and stops.
// Verified shape (claude-code 2.1.330, real transcripts on 2026-12-04; the code checked in 2.1.336):
//
//   {"type":"assistant","message":{"model":"<synthetic>","stop_reason":"stop_sequence","content":[{"type":
//     "text","text":"API Error: Request blocked before it reached Anthropic's API (HTTP 403) · the network
//     this request came from isn't allowed: usually an unsupported region, or a VPN, proxy or hosting
//     network · signing in again won't change this · check your VPN or network and retry · …"}]},
//    "error":"invalid_request","apiError":"network_edge_blocked","apiErrorStatus":403,"isApiErrorMessage":true}
//
// The CLI raises it when a 403 comes back with no Anthropic `request-id` and Cloudflare's marks on it
// (`HMt` → `JRe(...) === "nonorigin_cf"` in 2.1.336): Anthropic's edge enforcing a region or network
// policy, or a Cloudflare gateway on this network. `apiError: "network_edge_blocked"` is the CLI's own
// code for exactly that, so it decides; the wording is the fallback for a record without it, and needs
// the 403 too, because `error:"invalid_request"` also rides ordinary 400s. A CLI that renames both
// degrades to today's plain rest, never to a false block. The same `claude` process takes the next turn
// fine once the network changes, so recovery is a plain continue, which the probe below times.

export interface NetworkBlockRecordLike {
  isApiErrorMessage?: boolean
  apiErrorStatus?: unknown
  apiError?: unknown
}

const BLOCKED_TEXT = /blocked before it reached Anthropic'?s API|network this request came from isn'?t allowed/i

export function isNetworkBlockRecord(rec: NetworkBlockRecordLike, text: string | undefined): boolean {
  if (rec.isApiErrorMessage !== true) return false
  if (rec.apiError === "network_edge_blocked") return true
  if (rec.apiErrorStatus !== 403) return false
  return text !== undefined && BLOCKED_TEXT.test(text)
}

// ---- THE MACHINE WENT OFFLINE: the same fault, another cause ----------------------------------------
// When the request never gets an answer at all (the Wi-Fi dropped, DNS fails, the laptop slept or left the
// café), Claude Code retries for a while and then writes the same kind of synthetic record, with no HTTP
// status. Verified shapes (real transcripts on this Mac, claude-code 2.1.317–2.1.334; the code checked in
// the pinned 2.1.336):
//
//   apiError "connection_failed":   "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
//                                   "API Error: Connection lost mid-response. The response above may be incomplete."
//   apiError "stream_idle_timeout": "API Error: The response stopped arriving. The response above may be incomplete."
//   apiError "computer_slept":      "API Error: Your computer went to sleep mid-response. The response above may be incomplete."
//
// Every one of them carries `error: "server_error"` and `apiErrorStatus` unset. The CLI's code alone
// decides, with no fallback to the wording: 2.1.336 writes the same "Connection lost mid-response" with NO
// code for a stream it aborted itself (an interrupt) or one cut for a reason it could not name, and a 5xx
// rides `server_error` too. A CLI that renames the codes degrades to today's plain rest, never to a
// continue nobody asked for. The recovery is the network block's: a plain continue once the probe below
// reaches the API, so both causes are one fault with one waker.
const OFFLINE_CODES = new Set(["connection_failed", "stream_idle_timeout", "computer_slept"])

export type NetworkFaultCause = "blocked" | "offline"

/** Which network fault this synthetic record reports: Anthropic refusing the network, or no network at all. */
export function networkFaultCause(rec: NetworkBlockRecordLike, text: string | undefined): NetworkFaultCause | undefined {
  if (isNetworkBlockRecord(rec, text)) return "blocked"
  if (rec.isApiErrorMessage !== true) return undefined
  return typeof rec.apiError === "string" && OFFLINE_CODES.has(rec.apiError) ? "offline" : undefined
}

// ---- One outage, however many records it writes ----------------------------------------------------
// Every refused turn writes its own block, and the continue that answers one clears it, so a thread the
// probe and `claude` disagree about (a proxy only one of them uses) would write a fresh block, with a
// fresh `at`, on every continue — and an age or a backoff measured from `at` would never run out. So the
// fold keeps the OUTAGE: `since` is its first block, `bounces` counts the blocks that answered one of
// Frizz's own continues (a human's retry is theirs to spend), and only a real answer from the model ends
// it. Both come from the transcript, so they hold across a restart.
export interface NetworkBlockFault {
  cause: NetworkFaultCause // what the newest record reported: refused, or never reached
  at: string // ISO8601 of the newest blocked record
  since: string // ISO8601 of the outage's first one
  bounces: number // Frizz's continues the network refused again
}

// An outage older than this is not resumed by itself: whatever the thread was doing a day ago is not
// something to restart unannounced. The card still offers Continue.
export const NETWORK_BLOCK_RESUME_MAX_AGE_MS = 24 * 60 * 60_000

// Continues refused before Frizz stops trying: past this the probe is evidently wrong about this machine's
// route, and another continue only adds an error to the chat. Their gaps double from a minute (1, 2, 4,
// 8m), so a network that drops again right after the probe still gets a fair second chance.
export const NETWORK_BLOCK_MAX_BOUNCES = 4

export function networkBlockIsStale(since: string, nowMs: number): boolean {
  const atMs = Date.parse(since)
  return !Number.isFinite(atMs) || nowMs - atMs > NETWORK_BLOCK_RESUME_MAX_AGE_MS
}

/** Will Frizz continue this thread by itself? The scheduler acts on it and the board's card says it, so
 *  the card can never promise a continue the scheduler has written off. */
export function networkBlockAutoResumes(block: Pick<NetworkBlockFault, "since" | "bounces">, nowMs: number): boolean {
  return block.bounces < NETWORK_BLOCK_MAX_BOUNCES && !networkBlockIsStale(block.since, nowMs)
}

/** The earliest instant the next continue may go: at once for the outage's first block, then a minute
 *  after the latest refusal, doubling. */
export function networkContinueNotBefore(block: Pick<NetworkBlockFault, "at" | "bounces">): number {
  const atMs = Date.parse(block.at)
  return block.bounces === 0 || !Number.isFinite(atMs) ? 0 : atMs + 60_000 * 2 ** (block.bounces - 1)
}

// ---- The probe ------------------------------------------------------------------------------------
// One unauthenticated request to the API, from this machine's network. A request that REACHED the API
// comes back from it — a 401 for the missing key, carrying Anthropic's `request-id` header — whatever the
// account. A blocked network is refused before that, so it has no `request-id`. Keying on the header
// rather than on the refusal's own body keeps the probe right whichever edge does the refusing.
// `undefined` is "could not tell" (offline, a timeout): the scheduler waits rather than guessing.
export const ANTHROPIC_PROBE_URL = "https://api.anthropic.com/v1/messages"

export async function probeAnthropicReachable(fetchImpl: typeof fetch = fetch, timeoutMs = 10_000): Promise<boolean | undefined> {
  try {
    const res = await fetchImpl(ANTHROPIC_PROBE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs),
    })
    // Drain the body so the connection is released; its contents are never read.
    await res.arrayBuffer().catch(() => undefined)
    if (res.headers.get("request-id")) return true
    return res.status === 403 ? false : undefined
  } catch {
    return undefined
  }
}

// How often the probe may actually go out while any thread stands blocked. The scheduler ticks far more
// often than this; between probes it reuses the last answer.
export const NETWORK_PROBE_INTERVAL_MS = 20_000

// `freshAfterMs` is the newest block the caller is deciding on: an answer measured before it says nothing
// about it (the network was fine until the block, by definition), so it is measured again. `observe` also
// says WHEN the answer was measured, which a queued continue is judged by (scheduler networkProbeFresh):
// a cache hit is not a new observation. Every caller is handed the NEWEST finished measurement, not only its
// own: when two probes overlap (two projects' schedulers) and the later one finishes first, the earlier
// one's answer is already out of date when it arrives. `latest()` reads it without probing.
export interface ProbeObservation {
  value: boolean | undefined
  startedAt: number
}

export function cachedProbe(probe: () => Promise<boolean | undefined>, intervalMs = NETWORK_PROBE_INTERVAL_MS, now: () => number = Date.now) {
  // Newer is by request ORDER, not by clock: two requests can start in the same millisecond.
  let requests = 0
  let last: (ProbeObservation & { request: number }) | undefined
  let inFlight: { startedAt: number; request: number; result: Promise<ProbeObservation> } | undefined
  const view = (o: ProbeObservation): ProbeObservation => ({ value: o.value, startedAt: o.startedAt })
  const observe = async (freshAfterMs = 0): Promise<ProbeObservation> => {
    if (last && last.startedAt > freshAfterMs && now() - last.startedAt < intervalMs) return view(last)
    if (inFlight && inFlight.startedAt > freshAfterMs) return inFlight.result
    const startedAt = now()
    const request = ++requests
    const result = probe().then((value) => {
      if (!last || request > last.request) last = { value, startedAt, request }
      return view(last)
    }).finally(() => { if (inFlight?.request === request) inFlight = undefined })
    inFlight = { startedAt, request, result }
    return result
  }
  return Object.assign(async (freshAfterMs = 0) => (await observe(freshAfterMs)).value, { observe, latest: () => last && view(last) })
}

// The one the server uses: shared by every project's scheduler.
export const sharedAnthropicProbe = cachedProbe(() => probeAnthropicReachable())

// ---- Whose route the probe measures --------------------------------------------------------------
// The probe goes out on the SERVER's direct route to the public API. A worker takes another route when
// Claude is told to: a proxy (`HTTPS_PROXY`, `HTTP_PROXY`; Node's fetch ignores them, so the probe does
// not follow) or a gateway (`ANTHROPIC_BASE_URL` on another host), from the environment it inherits or
// the `env` of a Claude settings file — user, project, local, then the managed file and its
// `managed-settings.d/` drop-ins, each layered over the one before. A `NO_PROXY` covering the API host
// sends Claude direct again. When the routes differ the probe answers for one the worker does not take,
// so nothing is promised or sent on its word and Continue is the way back. A cloud provider selected for
// Claude (Bedrock, Vertex, Foundry) is another endpoint altogether, so it differs too.
//
// Policy Claude reads from elsewhere (server-managed settings, an MDM profile, the Windows registry) is
// not read here. A route this misses costs at most NETWORK_BLOCK_MAX_BOUNCES refused continues, after
// which the card stops promising one (networkBlockAutoResumes).
const API_HOST = new URL(ANTHROPIC_PROBE_URL).hostname
const CLOUD_PROVIDER_VARS = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"] as const
const API_BASES = new Set([new URL(ANTHROPIC_PROBE_URL).origin, `${new URL(ANTHROPIC_PROBE_URL).origin}:443`])

function settingsEnv(file: string): Record<string, string> {
  try {
    const env = (JSON.parse(readFileSync(file, "utf8")) as { env?: unknown }).env
    if (!env || typeof env !== "object") return {}
    return Object.fromEntries(Object.entries(env as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"))
  } catch {
    return {}
  }
}

/** Claude Code's managed settings directory, by platform: the operator's machine-wide policy. */
export function managedSettingsDir(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode"
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode"
  return "/etc/claude-code"
}

/** `managed-settings.json`, then each visible `*.json` in `managed-settings.d/` alphabetically, as Claude
 *  Code merges them. */
function managedSettingsFiles(dir: string): string[] {
  let dropIns: string[] = []
  try {
    dropIns = readdirSync(join(dir, "managed-settings.d")).filter((f) => f.endsWith(".json") && !f.startsWith(".")).sort()
  } catch {}
  return [join(dir, "managed-settings.json"), ...dropIns.map((f) => join(dir, "managed-settings.d", f))]
}

/** Does a NO_PROXY list send `host:port` direct? Entries are hosts or domain suffixes (`.anthropic.com`,
 *  `anthropic.com`) and `*` is everything; an entry naming a port covers that port alone. */
export function noProxyCovers(list: string, host: string, port = 443): boolean {
  return list.split(/[\s,]+/).some((raw) => {
    const m = /^(.*?)(?::(\d+))?$/.exec(raw.trim().toLowerCase())
    const entry = m?.[1] ?? ""
    if (!entry) return false
    if (m?.[2] !== undefined && Number(m[2]) !== port) return false
    if (entry === "*") return true
    const bare = entry.replace(/^\*?\./, "")
    return host === bare || host.endsWith(`.${bare}`)
  })
}

/** Does Claude's route to the API differ from the probe's? */
export function claudeRouteDiffers(projectDir: string, env: NodeJS.ProcessEnv = process.env, managedDir = managedSettingsDir()): boolean {
  const userDir = env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude")
  const layers = [
    env as Record<string, string | undefined>,
    settingsEnv(join(userDir, "settings.json")),
    settingsEnv(join(projectDir, ".claude", "settings.json")),
    settingsEnv(join(projectDir, ".claude", "settings.local.json")),
    ...managedSettingsFiles(managedDir).map(settingsEnv),
  ]
  // Each variable by its exact NAME, a later layer replacing an earlier one, so `no_proxy` and `NO_PROXY`
  // stay two variables. Then the lookup an HTTPS request makes, lowercase first and an empty value
  // meaning none: https_proxy, HTTPS_PROXY, then http_proxy, HTTP_PROXY; no_proxy, then NO_PROXY.
  const value = (name: string): string | undefined => {
    let v: string | undefined
    for (const layer of layers) if (layer[name] !== undefined) v = layer[name]
    return v
  }
  const pick = (...names: string[]): string | undefined => {
    for (const name of names) {
      const v = value(name)
      if (v !== undefined) return v.trim()
    }
    return undefined
  }
  // A base URL is the probe's route only when it is written as the API's own origin and nothing else:
  // Claude appends `/v1/messages` to the text as written, so another port, a path prefix, or even a bare
  // `?` or `#` sends Messages to an endpoint the probe never asked.
  // A cloud provider (Bedrock, Vertex, Foundry) is another endpoint altogether. Read as claude-quota.ts
  // reads the same selectors: set, and not "0" or "false".
  if (CLOUD_PROVIDER_VARS.some((name) => { const v = pick(name); return v !== undefined && v !== "" && v !== "0" && v.toLowerCase() !== "false" })) return true
  const base = pick("ANTHROPIC_BASE_URL")
  if (base && !API_BASES.has(base.replace(/\/+$/, "").toLowerCase())) return true
  const proxy = pick("https_proxy", "HTTPS_PROXY") ?? pick("http_proxy", "HTTP_PROXY")
  if (!proxy) return false
  const noProxy = pick("no_proxy", "NO_PROXY")
  return !(noProxy && noProxyCovers(noProxy, API_HOST, 443))
}

// Read on every board build and scheduler tick, so cached per project for a probe interval. A `fresh` read
// (the delivery check) skips the cache and replaces it, so the next selection sees what delivery saw.
const routeVerdicts = new Map<string, { atMs: number; differs: boolean }>()
export function workerRouteUnverifiable(projectDir: string, nowMs = Date.now(), fresh = false, read: (dir: string) => boolean = claudeRouteDiffers): boolean {
  const hit = routeVerdicts.get(projectDir)
  if (!fresh && hit && nowMs - hit.atMs < NETWORK_PROBE_INTERVAL_MS) return hit.differs
  const differs = read(projectDir)
  routeVerdicts.set(projectDir, { atMs: nowMs, differs })
  return differs
}
