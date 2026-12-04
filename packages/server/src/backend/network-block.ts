// ---- ANTHROPIC REFUSED THE NETWORK: the read side and the probe -----------------------------------
// When the request leaves from a network Anthropic does not serve (an unsupported region, most often, or
// a hosting network or proxy), Claude Code writes ONE synthetic assistant record and stops. Verified shape
// (claude-code 2.1.330, real transcripts on 2026-12-04):
//
//   {"type":"assistant","message":{"model":"<synthetic>","stop_reason":"stop_sequence","content":[{"type":
//     "text","text":"API Error: Request blocked before it reached Anthropic's API (HTTP 403) · the network
//     this request came from isn't allowed: usually an unsupported region, or a VPN, proxy or hosting
//     network · signing in again won't change this · check your VPN or network and retry · …"}]},
//    "error":"invalid_request","apiErrorStatus":403,"isApiErrorMessage":true}
//
// `error:"invalid_request"` also rides ordinary 400s, so the 403 is required and the text decides: the
// CLI words this case itself, from a 403 that never reached the API, which is exactly the fact we need.
// Turning on a VPN ends it at once, and the same `claude` process takes the next turn fine, so recovery is
// a plain continue once the network is allowed again — which the probe below tells the scheduler.

export interface NetworkBlockRecordLike {
  isApiErrorMessage?: boolean
  apiErrorStatus?: unknown
}

const BLOCKED_TEXT = /blocked before it reached Anthropic'?s API|network this request came from isn'?t allowed/i

export function isNetworkBlockRecord(rec: NetworkBlockRecordLike, text: string | undefined): boolean {
  if (rec.isApiErrorMessage !== true) return false
  if (rec.apiErrorStatus !== 403) return false
  return text !== undefined && BLOCKED_TEXT.test(text)
}

// A block older than this is not resumed by itself: whatever the thread was doing a day ago is not
// something to restart unannounced. The card still offers Retry.
export const NETWORK_BLOCK_RESUME_MAX_AGE_MS = 24 * 60 * 60_000

export function networkBlockIsStale(at: string, nowMs: number): boolean {
  const atMs = Date.parse(at)
  return !Number.isFinite(atMs) || nowMs - atMs > NETWORK_BLOCK_RESUME_MAX_AGE_MS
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
// about it (the network was fine until the block, by definition), so it is measured again.
export function cachedProbe(probe: () => Promise<boolean | undefined>, intervalMs = NETWORK_PROBE_INTERVAL_MS, now: () => number = Date.now) {
  let last: { startedAt: number; value: boolean | undefined } | undefined
  let inFlight: { startedAt: number; result: Promise<boolean | undefined> } | undefined
  return async (freshAfterMs = 0): Promise<boolean | undefined> => {
    if (last && last.startedAt > freshAfterMs && now() - last.startedAt < intervalMs) return last.value
    if (inFlight && inFlight.startedAt > freshAfterMs) return inFlight.result
    const startedAt = now()
    const result = probe().then((value) => {
      if (!last || startedAt >= last.startedAt) last = { startedAt, value }
      return value
    }).finally(() => { if (inFlight?.startedAt === startedAt) inFlight = undefined })
    inFlight = { startedAt, result }
    return result
  }
}

// The one the server uses: shared by every project's scheduler.
export const sharedAnthropicProbe = cachedProbe(() => probeAnthropicReachable())
