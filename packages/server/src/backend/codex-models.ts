import { join } from "node:path"
import { readFileSync } from "node:fs"
import { CODEX_MODELS_FALLBACK, type CodexModel } from "@frizz/shared"
import { codexEffort, defaultCodexHome } from "./codex.ts"
import { readCodexAuthState } from "./auth-status.ts"
import { withCodexAppServer } from "./codex-app-server-once.ts"
import { isRuntimeDeferred } from "../runtime-deferral.ts"

export { CODEX_MODELS_FALLBACK } from "@frizz/shared"

// The Codex model catalogue + PER-MODEL reasoning-effort options. Two live breakages proved a curated
// primary list untenable: (1) a bare `gpt-5.6` id → Codex 400s (the real ids are
// gpt-5.6-sol/terra/luna); (2) the effort set is PER-MODEL (sol/terra → low..ultra, luna → …max,
// 5.5 → …xhigh). Two sources, best first:
//
//   1. LIVE — the pinned runtime's own `model/list`, asked of a short-lived app-server (refreshCodexModels).
//      It is what that runtime would offer its own user: OpenAI's served catalogue for this account and
//      this client version when Codex can reach it, else the list compiled into the binary.
//   2. FILE — ~/.codex/models_cache.json, trusted only when the runtime Frizz launches wrote it, because
//      every Codex install shares this one file. Measured 2026-12-11: the file had last been written a
//      week earlier by a Codex 0.171.0 the operator ran outside Frizz, none of the pins Frizz had run since
//      (0.174.0 to 0.177.1) had rewritten it, and the picker sat on CODEX_MODELS_FALLBACK — a new model
//      reached it only with a Frizz release that re-mirrored that list. The file still supplies the
//      context-window pair, which `model/list` does not carry.
//
// Schema (codex-cli 0.144.1): { fetched_at, etag, client_version, models: Model[] }. Each Model:
//   slug (the `-m` id) · display_name · visibility ("list"|"hide" — offer only "list") · priority (int,
//   sort ASC; 1 = default) · default_reasoning_level (e.g. "medium") · supported_reasoning_levels:
//   [{effort, description}]. supported_in_api is IGNORED for selection: Frizz launches Codex app-server,
//   not the Responses API, so an api=false-but-listed model like gpt-5.3-codex-spark is still selectable.

function cachePath(codexHome: string): string {
  return join(codexHome, "models_cache.json")
}

// Map one raw cache entry → CodexModel, or undefined to SKIP it (hidden, or missing the fields a
// selectable model needs). Defensive against every field being the wrong type — a malformed entry is
// dropped, never allowed to throw.
function toCodexModel(raw: unknown): { model: CodexModel; priority: number } | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const m = raw as Record<string, unknown>
  if (m.visibility !== "list") return undefined // "hide" (e.g. codex-auto-review) is never offered
  const slug = typeof m.slug === "string" ? m.slug : ""
  if (!slug) return undefined
  const levels = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []
  const efforts = levels
    .map((l) => (l && typeof l === "object" ? (l as Record<string, unknown>).effort : undefined))
    .filter((e): e is string => typeof e === "string" && e.length > 0)
  if (efforts.length === 0) return undefined // a model with no reasoning levels can't be dispatched coherently
  const displayName = typeof m.display_name === "string" && m.display_name ? m.display_name : slug
  const def = typeof m.default_reasoning_level === "string" ? m.default_reasoning_level : ""
  // The default effort MUST be one the model actually supports (so the dropdown can select it); fall
  // back to the first supported level when the cache's default is absent/unsupported.
  const defaultEffort = def && efforts.includes(def) ? def : efforts[0]!
  const priority = typeof m.priority === "number" && Number.isFinite(m.priority) ? m.priority : Number.MAX_SAFE_INTEGER
  // The window pair (`context_window` / `max_context_window`) feeds the Settings "Context window"
  // presets. Carried only when the cache has a usable number — a missing or junk field leaves the key
  // off rather than inventing a 0 the drawer would then offer as a preset.
  const window = (key: string): number | undefined => {
    const v = m[key]
    return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : undefined
  }
  const contextWindow = window("context_window")
  const maxContextWindow = window("max_context_window")
  return {
    model: {
      slug,
      displayName,
      defaultEffort,
      efforts,
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxContextWindow === undefined ? {} : { maxContextWindow }),
    },
    priority,
  }
}

// Parse the raw cache JSON → the listed models ordered by priority ascending (1 = codex's default).
// PURE + total: any shape surprise (not JSON, no models array, all entries dropped) → the fallback, so
// a caller never sees an empty list and never catches a throw. Exported for a direct fixture unit test.
export function parseCodexModelsCache(
  raw: string,
  expectedClientVersion?: string,
  previousModels: readonly CodexModel[] = CODEX_MODELS_FALLBACK,
): CodexModel[] {
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch {
    return [...previousModels]
  }
  const record = doc && typeof doc === "object" ? doc as Record<string, unknown> : undefined
  // Every Codex surface on the machine writes this ONE file. An older Codex app or editor can replace
  // the pinned runtime's richer catalogue with its own smaller one at any moment; separate browser
  // tabs then snapshot different lists and a model selected in one reads "unavailable" in the other.
  // `client_version` makes the writer explicit. Trust only the exact runtime Frizz launches, retaining
  // its last good list across foreign writes; a newer writer is no safer because it may advertise a
  // model whose minimum client is above Frizz's pin.
  if (expectedClientVersion && record?.client_version !== expectedClientVersion) return [...previousModels]
  const models = record?.models
  if (!Array.isArray(models)) return [...previousModels]
  const parsed = models
    .map(toCodexModel)
    .filter((x): x is { model: CodexModel; priority: number } => x !== undefined)
    .sort((a, b) => a.priority - b.priority)
    .map((x) => x.model)
  return parsed.length ? parsed : [...previousModels]
}

// Short read-through memo so repeated RPC calls don't re-open the file every time, while still tracking
// Codex's own periodic refreshes. Keyed on the resolved cache path AND runtime version so distinct
// CODEX_HOMEs and clients never collide. TTL is short — the file is small and changes rarely, so a few
// seconds of staleness is fine.
const TTL_MS = 5_000
const memo = new Map<string, { at: number; models: CodexModel[] }>()
const trusted = new Map<string, CodexModel[]>()

function catalogueKey(codexHome: string, clientVersion: string | undefined): string {
  return `${cachePath(codexHome)}\0${clientVersion}`
}

// The selectable Codex models for the picker and for every check of a chosen model (RPC-facing, and
// synchronous on purpose: dispatch validation, the board and the preferences all read it inline). The
// pinned runtime's live list once refreshCodexModels has read one, else the cache file, else
// CODEX_MODELS_FALLBACK. NEVER throws.
export function readCodexModels(
  codexHome = defaultCodexHome(),
  expectedClientVersion?: string,
  nowMs = Date.now(), // injectable clock: the live-reader retention contract is tested without a 5s sleep
): CodexModel[] {
  const fromFile = readCachedCodexModels(codexHome, expectedClientVersion, nowMs)
  const held = live.get(catalogueKey(codexHome, expectedClientVersion))?.models
  if (!held) return fromFile
  return held.map((model) => {
    const cached = fromFile.find((candidate) => candidate.slug === model.slug)
    return {
      ...model,
      ...(cached?.contextWindow === undefined ? {} : { contextWindow: cached.contextWindow }),
      ...(cached?.maxContextWindow === undefined ? {} : { maxContextWindow: cached.maxContextWindow }),
    }
  })
}

function readCachedCodexModels(codexHome: string, expectedClientVersion: string | undefined, nowMs: number): CodexModel[] {
  const path = cachePath(codexHome)
  const key = catalogueKey(codexHome, expectedClientVersion)
  const hit = memo.get(key)
  if (hit && nowMs - hit.at < TTL_MS) return hit.models
  let models: CodexModel[]
  try {
    const raw = readFileSync(path, "utf8")
    models = parseCodexModelsCache(raw, expectedClientVersion, trusted.get(key))
    let writer: unknown
    try { writer = (JSON.parse(raw) as Record<string, unknown>).client_version } catch { /* parsed above */ }
    if (writer === expectedClientVersion) trusted.set(key, models)
  } catch {
    models = trusted.get(key) ?? CODEX_MODELS_FALLBACK // absent / unreadable cache
  }
  memo.set(key, { at: nowMs, models })
  return models
}

// ---- source 1: the pinned runtime's `model/list` ----
//
// Verified against codex-cli 0.175.0, 0.177.1 and 0.178.0. Request `{ includeHidden?, cursor?, limit? }`; reply
// `{ data: Model[], nextCursor }`, each Model carrying `model` (the `-m` id; `id` is the same string),
// `displayName`, `hidden`, `isDefault`, `defaultReasoningEffort` and `supportedReasoningEfforts:
// [{ reasoningEffort, description }]`, and no context window. Signed out, or with OpenAI unreachable, it
// answers from the list compiled into the binary in ~60ms; signed in, the served catalogue in a few seconds.

/** Map `model/list` rows → CodexModel, default first. PURE and total: a row of the wrong shape, or a
 *  hidden one, is dropped; nothing usable → undefined. Exported for a fixture unit test. */
export function parseCodexModelList(rows: readonly unknown[]): CodexModel[] | undefined {
  const parsed: { model: CodexModel; isDefault: boolean }[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue
    const m = raw as Record<string, unknown>
    if (m.hidden === true) continue
    const slug = typeof m.model === "string" && m.model ? m.model : typeof m.id === "string" ? m.id : ""
    if (!slug) continue
    const levels = Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : []
    const efforts = levels
      .map((l) => (l && typeof l === "object" ? (l as Record<string, unknown>).reasoningEffort : undefined))
      // Only a level Frizz passes on: codexEffort drops one it does not know, so offering it would run the
      // model at its default instead of what was picked. gpt-6.3-astra brought one (`persistent`, 2026-12-12).
      .filter((e): e is string => typeof e === "string" && codexEffort(e) !== undefined)
    if (efforts.length === 0) continue // as in the file: no reasoning levels, no coherent dispatch
    const def = typeof m.defaultReasoningEffort === "string" ? m.defaultReasoningEffort : ""
    const displayName = typeof m.displayName === "string" && m.displayName ? m.displayName : slug
    parsed.push({ model: { slug, displayName, defaultEffort: efforts.includes(def) ? def : efforts[0]!, efforts }, isDefault: m.isDefault === true })
  }
  // Index 0 is what every reader takes as Codex's default; the reply lists it first today, and the
  // stable sort keeps the rest in the runtime's order.
  parsed.sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
  return parsed.length ? parsed.map((x) => x.model) : undefined
}

const LIVE_TIMEOUT_MS = 12_000
const LIVE_MAX_PAGES = 10

/** Ask one short-lived app-server for every page of `model/list`. Resolves undefined on any failure. */
export function queryCodexModelList(codexHome: string, codexBin: string, timeoutMs = LIVE_TIMEOUT_MS): Promise<CodexModel[] | undefined> {
  return withCodexAppServer({ codexHome, codexBin, timeoutMs }, async (request) => {
    const rows: unknown[] = []
    let cursor: string | undefined
    for (let page = 0; page < LIVE_MAX_PAGES; page++) {
      const result = await request("model/list", { includeHidden: false, ...(cursor ? { cursor } : {}) })
      const reply = result && typeof result === "object" ? result as Record<string, unknown> : undefined
      if (!Array.isArray(reply?.data)) return undefined
      rows.push(...reply.data)
      cursor = typeof reply.nextCursor === "string" && reply.nextCursor ? reply.nextCursor : undefined
      if (!cursor) break
    }
    return parseCodexModelList(rows)
  })
}

// HOW OFTEN THAT PROCESS MAY START. A good list is held for LIVE_TTL_MS and served at once while a stale
// one is re-read behind it, so only the first picker after boot ever waits; a failed read is not retried
// for LIVE_RETRY_MS. A deferred runtime (runtime-deferral.ts) or a positively signed-out Codex is never
// started for this: the file and the fallback answer them, as before. Keyed like the file memo, by cache
// path and runtime version; process-wide, because one server runs one pinned runtime for every project.
const LIVE_TTL_MS = 15 * 60_000
const LIVE_RETRY_MS = 5 * 60_000
interface LiveCatalogue {
  models?: CodexModel[]
  at: number
  retryAt: number
  inFlight?: Promise<void>
}
const live = new Map<string, LiveCatalogue>()

export interface CodexModelsRuntime {
  codexHome?: string
  codexBin?: string
  /** The pinned runtime's version, as readCodexModels is asked with; undefined for an override binary. */
  codexVersion?: string
  now?: () => number
}

/** Bring the live list up to date. Resolves at once when one is held (re-reading a stale one in the
 *  background) and waits for the read only when none has landed yet. NEVER rejects. */
export function refreshCodexModels(runtime: CodexModelsRuntime = {}): Promise<void> {
  const codexHome = runtime.codexHome ?? defaultCodexHome()
  const now = runtime.now ?? Date.now
  const key = catalogueKey(codexHome, runtime.codexVersion)
  let entry = live.get(key)
  if (!entry) live.set(key, (entry = { at: 0, retryAt: 0 }))
  const held = entry
  if (!held.inFlight) {
    const fresh = held.models !== undefined && now() - held.at < LIVE_TTL_MS
    if (fresh || now() < held.retryAt) return Promise.resolve()
    if (isRuntimeDeferred("codex") || readCodexAuthState(codexHome) === "signed-out") return Promise.resolve()
    held.inFlight = queryCodexModelList(codexHome, runtime.codexBin ?? "codex")
      .catch(() => undefined)
      .then((models) => {
        if (models) {
          held.models = models
          held.at = now()
          held.retryAt = 0
        } else {
          held.retryAt = now() + LIVE_RETRY_MS
        }
      })
      .finally(() => { held.inFlight = undefined })
  }
  return held.models ? Promise.resolve() : held.inFlight!
}

/** Test seam: forget every live list and every memoised file read. */
export function resetCodexModelsCache(): void {
  live.clear()
  memo.clear()
  trusted.clear()
}
