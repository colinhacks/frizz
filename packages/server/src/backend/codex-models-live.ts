import type { CodexModel } from "@frizz/shared"
import { codexEffort, defaultCodexHome } from "./codex.ts"
import { readCodexAuthState } from "./auth-status.ts"
import { withCodexAppServer } from "./codex-app-server-once.ts"
import { catalogueKey, setLiveCodexModels } from "./codex-models.ts"
import { isRuntimeDeferred } from "../runtime-deferral.ts"

// Source 1 of the Codex catalogue (codex-models.ts has both): the pinned runtime's own `model/list`. In a
// module of its own because it starts a process, and the agent host, which loads codex-models.ts, may not.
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
interface LiveRead {
  /** When a list last landed; undefined until one has. */
  at?: number
  retryAt: number
  inFlight?: Promise<void>
}
const reads = new Map<string, LiveRead>()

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
  let entry = reads.get(key)
  if (!entry) reads.set(key, (entry = { retryAt: 0 }))
  const held = entry
  if (!held.inFlight) {
    const fresh = held.at !== undefined && now() - held.at < LIVE_TTL_MS
    if (fresh || now() < held.retryAt) return Promise.resolve()
    if (isRuntimeDeferred("codex") || readCodexAuthState(codexHome) === "signed-out") return Promise.resolve()
    held.inFlight = queryCodexModelList(codexHome, runtime.codexBin ?? "codex")
      .catch(() => undefined)
      .then((models) => {
        if (models) {
          setLiveCodexModels(codexHome, runtime.codexVersion, models)
          held.at = now()
          held.retryAt = 0
        } else {
          held.retryAt = now() + LIVE_RETRY_MS
        }
      })
      .finally(() => { held.inFlight = undefined })
  }
  return held.at !== undefined ? Promise.resolve() : held.inFlight!
}

/** Test seam: forget when each runtime was last read, so the next refresh asks it. */
export function resetCodexModelsReads(): void {
  reads.clear()
}
