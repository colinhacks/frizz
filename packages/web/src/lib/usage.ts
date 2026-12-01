import { acpAgentIdFromModel, type AuthSnapshot, type OpencodeUsage, type ProviderQuota, type QuotaSnapshot } from "@frizz/shared"
import type { QueryClient } from "@tanstack/react-query"
import { rpc } from "../api/rpc.ts"

// WHICH PROVIDERS THE USAGE CARD SHOWS, AND WHAT IT SHOWS BEFORE THE FIRST READING (2026-12-01).
//
// The card (components/UsageCard.tsx) is the one reading of what each provider has left: the phone's
// Settings draws it in a Usage group, and the desktop's gauge beside the model chip opens it as its panel.
// It replaced two designs of one reading, the phone's list of Claude and Codex meters and the gauge's own
// breakdown, after the maintainer found the phone showing Codex, which they never use, and not OpenCode,
// which they do, and the list jumping when it loaded.
//
// A PROVIDER IS SHOWN BECAUSE IT IS USED, not because it is installed or signed in: a thread on a board
// this device has shown ran on it in the last 30 days, or it is the default for new threads. A Claude or
// Codex sign-in that is not used folds into an "Also signed in" line that opens. Use is remembered on the
// device, per provider, so a phone that opened one project's board still knows the other project's
// provider: the readings are the machine's, whichever board is showing.
//
// NOTHING MOVES WHEN A READING ARRIVES. Every reading the card draws is kept on the device as it lands, and
// a query starts from the kept one (`initialData`, dated so it is refetched at once), so the card opens at
// its full height with the last numbers and the fresh ones replace them in place. A provider with no kept
// reading draws a placeholder of the same shape. Opening Settings on a phone used to be the first thing
// to ask for a reading at all, and a Codex read can start a `codex app-server`, so the list grew a second
// later (the maintainer, 2026-12-01: "it used to layout shift even harder due to the usage section
// loading").

export type UsageProvider = "claude" | "codex" | "antigravity" | "opencode"

/** The order blocks are drawn in, whichever one the surface puts first. Fixed, so a provider becoming
 *  used adds a block and never reorders the ones already there. */
export const USAGE_ORDER: readonly UsageProvider[] = ["claude", "codex", "antigravity", "opencode"]

export const USAGE_LABEL: Record<UsageProvider, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", opencode: "OpenCode" }

const RECENT_MS = 30 * 24 * 3600_000
/** A kept limit reading older than this is not shown: its windows have rolled over since. */
const KEPT_QUOTA_MS = 24 * 3600_000

/** The provider whose usage a thread spends. An ACP thread on OpenCode's agent spends OpenCode's: the agent
 *  writes the same ledger the native backend does. Other ACP agents report nothing Frizz can read. */
export function usageProviderOf(backend: string | null | undefined, model?: string | null): UsageProvider | undefined {
  if (backend === "claude" || backend === "codex" || backend === "antigravity" || backend === "opencode") return backend
  if (backend === "acp" && acpAgentIdFromModel(model) === "opencode") return "opencode"
  return undefined
}

export type LastUsed = Partial<Record<UsageProvider, number>>

interface ThreadLike { backend?: string | null; model?: string | null; lastActivityAt?: string; spawnedAt?: string }

/** When each provider last ran a thread among these, in ms. */
export function lastUsedIn(threads: readonly ThreadLike[]): LastUsed {
  const out: LastUsed = {}
  for (const t of threads) {
    const provider = usageProviderOf(t.backend, t.model)
    if (!provider) continue
    const at = Date.parse(t.lastActivityAt ?? t.spawnedAt ?? "")
    if (Number.isFinite(at) && at > (out[provider] ?? 0)) out[provider] = at
  }
  return out
}

/**
 * The providers the card shows, in USAGE_ORDER, and the signed-in ones it folds away. `lead` goes first:
 * the desktop panel leads with the gauge's own provider.
 */
export function usageProviders({ lastUsed, defaultProvider, auth, lead, now }: {
  lastUsed: LastUsed
  defaultProvider: UsageProvider | undefined
  auth: AuthSnapshot | undefined
  lead?: UsageProvider
  now: number
}): { shown: UsageProvider[]; folded: UsageProvider[] } {
  const used = new Set<UsageProvider>()
  for (const p of USAGE_ORDER) if (now - (lastUsed[p] ?? 0) < RECENT_MS) used.add(p)
  if (defaultProvider) used.add(defaultProvider)
  if (lead) used.add(lead)
  const signedIn = (["claude", "codex"] as const).filter((p) => auth?.[p] === "authed")
  // A device that has seen no thread and no default yet shows what it is signed in to, not an empty card.
  if (used.size === 0) for (const p of signedIn) used.add(p)
  const shown = USAGE_ORDER.filter((p) => used.has(p))
  if (lead) shown.sort((a, b) => Number(b === lead) - Number(a === lead))
  return { shown, folded: signedIn.filter((p) => !used.has(p)) }
}

// ---- kept on the device ---------------------------------------------------------------------------------

const KEY = "frizz.usage.v1"

interface Kept<T> { at: number; value: T }
interface Saved {
  quota?: Kept<QuotaSnapshot>
  auth?: Kept<AuthSnapshot>
  antigravity?: Kept<ProviderQuota>
  /** Kept with the local day it was read on: "today" means nothing on another day. */
  opencode?: Kept<OpencodeUsage> & { day: string }
  lastUsed?: LastUsed
}

function load(): Saved {
  try {
    const raw = localStorage.getItem(KEY)
    const parsed = raw ? JSON.parse(raw) : undefined
    return parsed && typeof parsed === "object" ? parsed as Saved : {}
  } catch {
    return {}
  }
}

function save(change: (saved: Saved) => Saved): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(change(load())))
  } catch {
    // A private window or a full quota keeps nothing; the card then starts from its placeholder.
  }
}

function localDay(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

/** Provider use as this device last knew it, merged with what a board now shows. Written back only when it
 *  moves a provider's date forward, which a board does a few times a day. */
export function rememberUse(fresh: LastUsed): LastUsed {
  const kept = load().lastUsed ?? {}
  const merged: LastUsed = { ...kept }
  let moved = false
  for (const p of USAGE_ORDER) {
    const at = fresh[p]
    if (at && at > (merged[p] ?? 0)) { merged[p] = at; moved = true }
  }
  if (moved) save((s) => ({ ...s, lastUsed: merged }))
  return merged
}

function kept<T>(pick: (s: Saved) => Kept<T> | undefined, maxAgeMs: number): Kept<T> | undefined {
  const k = pick(load())
  return k && Date.now() - k.at < maxAgeMs ? k : undefined
}

// ---- the queries ----------------------------------------------------------------------------------------

// Every quota/auth request carries an abort deadline. Without one, a single response the server never
// finishes (a dev-server restart severing an in-flight request) leaves the fetch pending FOREVER:
// react-query stays "fetching" and never retries, and the reading freezes. The deadline turns that into an
// ordinary error the next poll recovers from, while `data` keeps the last good reading.
export const POLL_TIMEOUT_MS = 30_000

export function deadline(ms: number, signal?: AbortSignal): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms)
}

/** A query's options, starting from the device's kept reading, which is dated so it is refetched at once. */
function fromKept<T>(k: Kept<T> | undefined) {
  return { initialData: k?.value, initialDataUpdatedAt: k?.at }
}

export function quotaQuery() {
  return {
    queryKey: ["quota"] as const,
    queryFn: async ({ signal }: { signal?: AbortSignal }) => {
      const value = await rpc.quota(undefined, { signal: deadline(POLL_TIMEOUT_MS, signal) })
      keepQuota(value)
      return value
    },
    ...fromKept(kept((s) => s.quota, KEPT_QUOTA_MS)),
  }
}

/** Also called by a forced recheck, whose answer is written into the cache by hand. */
export function keepQuota(value: QuotaSnapshot): void {
  save((s) => ({ ...s, quota: { at: Date.now(), value } }))
}

export function authQuery() {
  return {
    queryKey: ["authStatus"] as const,
    queryFn: async ({ signal }: { signal?: AbortSignal }) => {
      const value = await rpc.authStatus(undefined, { signal: deadline(POLL_TIMEOUT_MS, signal) })
      save((s) => ({ ...s, auth: { at: Date.now(), value } }))
      return value
    },
    ...fromKept(kept((s) => s.auth, RECENT_MS)),
  }
}

export function antigravityQuery() {
  return {
    queryKey: ["antigravityQuota"] as const,
    queryFn: async ({ signal }: { signal?: AbortSignal }) => {
      const value = await rpc.antigravityQuota(undefined, { signal: deadline(POLL_TIMEOUT_MS, signal) })
      keepAntigravity(value)
      return value
    },
    ...fromKept(kept((s) => s.antigravity, KEPT_QUOTA_MS)),
  }
}

export function keepAntigravity(value: ProviderQuota): void {
  save((s) => ({ ...s, antigravity: { at: Date.now(), value } }))
}

export function opencodeQuery() {
  const k = load().opencode
  return {
    queryKey: ["opencodeUsage"] as const,
    queryFn: async ({ signal }: { signal?: AbortSignal }) => {
      const value = await rpc.opencodeUsage(undefined, { signal: deadline(POLL_TIMEOUT_MS, signal) })
      keepOpencode(value)
      return value
    },
    ...fromKept(k && k.day === localDay(Date.now()) ? k : undefined),
  }
}

export function keepOpencode(value: OpencodeUsage): void {
  const at = Date.now()
  save((s) => ({ ...s, opencode: { at, day: localDay(at), value } }))
}

/**
 * Asks for the readings the card will draw before anyone opens it: the phone board calls this as it opens,
 * so Settings finds them in the cache. Only what is cheap or used: Claude and Codex share one cached read,
 * and OpenCode's ledger is read only on a device that has seen it used.
 */
export function prefetchUsage(client: QueryClient): void {
  void client.prefetchQuery({ ...quotaQuery(), staleTime: 10_000 })
  void client.prefetchQuery({ ...authQuery(), staleTime: 30_000 })
  if (Date.now() - (load().lastUsed?.opencode ?? 0) < RECENT_MS) void client.prefetchQuery({ ...opencodeQuery(), staleTime: 10_000 })
}
