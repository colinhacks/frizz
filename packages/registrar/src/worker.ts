import {
  handleClaim,
  reject,
  sweepExpiredClaims,
  type ClaimRecord,
  type ClaimStore,
  type GithubIdentity,
  type GithubVerifier,
} from "./claim-handler.ts"
import { createCloudflareApi } from "./cloudflare.ts"
import { d1ClaimStore, d1HourlyBudget, dropSpentBudgets, ensureSchema, importFromKv, recountClaims, RegistrarBusy, withClaimLock, type D1Database } from "./claim-db.ts"
import { claimLeaseExpired, FRIZZ_GITHUB_APP_CLIENT_ID, isAnonymousClaimName, isKeysOwnAnonymousName, verifyClaim } from "@frizz/shared"

/**
 * The registration Worker for `<name>.frizz.sh`.
 *
 * It runs during signup and never again — it is not on the data plane, so a board that is already
 * running keeps working whether or not this is up. Protecting that property is worth more than any
 * other choice here: nothing in Frizz should ever have to reach this to stay reachable.
 */

/**
 * Structural only, so this package needs no `@cloudflare/workers-types`.
 *
 * A real `KVNamespace` satisfies this. Declaring only the methods actually used keeps the registrar
 * typecheckable by the repo's ordinary Node tsconfig, which knows nothing about workerd.
 */
export interface KvNamespace {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
  delete(key: string): Promise<void>
  list(options?: { prefix?: string; cursor?: string }): Promise<{
    keys: Array<{ name: string }>
    list_complete: boolean
    cursor?: string
  }>
}

/**
 * Ask GitHub who a token belongs to, then forget the token.
 *
 * Only the numeric id is kept. A login can be renamed and reused by someone else, so binding a name
 * to one would let the limit be laundered through a rename.
 *
 * ONLY FRIZZ'S OWN GITHUB SIGN-IN IS ACCEPTED: a user token GitHub reports, in `X-OAuth-Client-Id` on
 * that same `/user` answer, as issued to Frizz's GitHub App, "Frizz Agent Console". It is the token the
 * board already holds for its GitHub reads, and its powers are the App's read-only permissions. A `gh`
 * CLI token (what a Frizz from before 2026-10-08 sends), a personal access token, or a token from any
 * other app is refused as "foreign", whoever it belongs to. So is anything GitHub does not tie to an
 * app at all. That also means a token some other app collected cannot claim in its owner's name.
 *
 * Until 2026-11-07 only a zero-scope OAuth token was accepted, so that a hijacked registrar collected
 * nothing worth stealing (a compromised build collected `gh` tokens from 2026-09-21 to 2026-10-08).
 * The maintainer dropped that rule (2026-11-07): this Worker deploys from the same workflow, with the
 * same token and the same approval, as the relay, and a hijacked relay already has full control of
 * every board that serves through it. What still protects the token: it goes to GitHub's `/user` once,
 * only the numeric id is kept, and it is never stored or logged.
 */
export function githubVerifier(
  // Wrapped, not passed bare: workerd throws "Illegal invocation" for a `fetch` called off its global.
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  apiOrigin = "https://api.github.com",
  appClientId: string = FRIZZ_GITHUB_APP_CLIENT_ID,
  timeoutMs = GITHUB_TIMEOUT_MS
): (token: string) => Promise<GithubIdentity | null | "foreign"> {
  return async (token) => {
    // Anything else cannot be a GitHub token, and must never reach a request header.
    if (token.length > MAX_GITHUB_TOKEN_LENGTH || !/^[A-Za-z0-9_]+$/.test(token)) return null
    try {
      const response = await fetchImpl(`${apiOrigin}/user`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          // GitHub rejects an API request with no user agent.
          "user-agent": "frizz-registrar",
        },
        // A redirect is never followed: it would carry the token's request somewhere else.
        redirect: "manual",
        // Asked before the claim takes the registry's lock (fetch, below), so a GitHub that hangs holds up
        // only the claim that asked it; this bounds how long that one waits.
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) return null
      if (response.headers.get("x-oauth-client-id") !== appClientId) return "foreign"
      const user = (await response.json()) as { id?: unknown; login?: unknown; created_at?: unknown }
      if (typeof user.id !== "number" || typeof user.login !== "string") return null
      // No readable creation date is no account at all, never one old enough: the age gate fails closed.
      const createdAt = typeof user.created_at === "string" ? Date.parse(user.created_at) : Number.NaN
      if (Number.isNaN(createdAt)) return null
      return { id: user.id, login: user.login, createdAt }
    } catch {
      return null
    }
  }
}

/** How long GitHub has to answer `/user` before the claim is told GitHub did not recognise it. */
const GITHUB_TIMEOUT_MS = 10_000

/** A real token is far shorter (a `ghu_` token is 40 characters). Keeps an absurd value out of a header. */
const MAX_GITHUB_TOKEN_LENGTH = 512

const isPlausibleGithubToken = (token: string): boolean => token.length > 0 && token.length <= MAX_GITHUB_TOKEN_LENGTH && /^[A-Za-z0-9_]+$/.test(token)

/** SHA-256 hex digest of a public key, so `GET /claim/<name>` verifies ownership without leaking the raw key. */
async function sha256Hex(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")
}

/** Parse a positive integer env override, failing safely to `fallback` if absent or non-numeric. */
function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/**
 * A hybrid claim is about 7.5 KB, nearly all of it the ML-DSA-65 key (1952 bytes) and signature (3309
 * bytes) in base64url. Anything far past that is refused before it is parsed. A board keeps its claims
 * under the 8,192 this was before the hybrid (claim.test.ts holds it there), so a registrar not yet
 * deployed still reads them.
 */
const MAX_CLAIM_BODY_BYTES = 16_384

/** The body as text, or null once it passes `limit` bytes; whatever is left is never read. */
async function readAtMost(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? "0") > limit) return null
  if (!request.body) return ""
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    let next: ReadableStreamReadResult<Uint8Array>
    try {
      next = await reader.read()
    } catch {
      return ""
    }
    if (next.done) break
    size += next.value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(next.value)
  }
  const joined = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    joined.set(chunk, at)
    at += chunk.byteLength
  }
  return new TextDecoder().decode(joined)
}

/**
 * The address a budget is kept against. An IPv6 address is cut to its /64, the block one host or one
 * customer is handed, so rotating through it — 2^64 addresses — is one budget, not 2^64 of them.
 */
export function budgetAddress(address: string): string {
  if (!address.includes(":")) return address
  const [head = "", tail = ""] = address.toLowerCase().split("::")
  const left = head ? head.split(":") : []
  const right = address.includes("::") ? (tail ? tail.split(":") : []) : []
  const groups = address.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left
  if (groups.length < 4 || groups.slice(0, 4).some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return address
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`
}

export interface RegistrarEnv {
  /** Zone-scoped Cloudflare token. NEVER leaves this Worker. */
  CF_API_TOKEN: string
  CF_ACCOUNT_ID: string
  CF_ZONE_ID: string
  /** The apex names hang off, e.g. `frizz.sh`. */
  FRIZZ_ZONE: string
  /** "0" turns the GitHub gate OFF. Anything else, including absent, leaves it ON. */
  REQUIRE_GITHUB?: string
  /** Overrides the built-in name ceiling, so a plan upgrade needs no deploy. */
  MAX_NAMES?: string
  /** "tunnel" restores per-name Cloudflare tunnels. Anything else, including absent, means relay. */
  CLOUD_MODE?: string
  /** Overrides NEW_NAMES_PER_HOUR, the ceiling on new names across every network, so raising it needs no deploy. */
  NEW_NAMES_PER_HOUR?: string
  /** The copy of each `claim:<name>` row the relay reads, and the store before 2026-11-12. */
  CLAIMS: KvNamespace
  /** The registry itself (claim-db.ts). Absent, the registrar takes no claims rather than racing in KV. */
  CLAIMS_DB?: D1Database
}

/** A GitHub account younger than this cannot claim, which blunts throwaway-account squatting. */
const MIN_GITHUB_ACCOUNT_AGE_MS = 30 * 24 * 60 * 60_000

/**
 * New ANONYMOUS names one network address may mint per hour.
 *
 * Anonymous claims have no GitHub gate, so this is their entire cost. Generous on purpose: a person
 * setting up every machine they own in one sitting stays far under it, while the loop that would mint
 * keys until the namespace ceiling stopped all signups hits it on its tenth iteration. Renewals are
 * never counted — the handler consults the budget only when creating.
 */
const ANONYMOUS_CLAIMS_PER_HOUR = 10

/**
 * GitHub lookups one network address may set off per hour, for first claims of CUSTOM names.
 *
 * Every such claim sends GitHub one `/user` request, and a loop of generated keys with made-up tokens
 * would otherwise turn this Worker into a cheap way to hammer GitHub from Cloudflare's addresses. A
 * person claims one name per account, so ten an hour never touches them.
 */
const GITHUB_LOOKUPS_PER_HOUR = 10

/** Global hourly ceiling on outbound GitHub `/user` lookups across all networks (blunts IPv6 /48 rotation). */
const GLOBAL_GITHUB_LOOKUPS_PER_HOUR = 600

/**
 * New names of any kind, across every network, per hour.
 *
 * The per-network budgets above cost a single address something, and nothing at all to someone with many:
 * a cloud account hands out IPv6 /64s by the thousand. This is the ceiling over all of them, so a flood of
 * names stops at a number we chose rather than at the namespace's end. Ordinary signups never come near
 * it, and a renewal never counts, so a board already serving keeps its name whatever the hour looks like.
 */
const NEW_NAMES_PER_HOUR = 300

/** The hourly budgets a claim can spend, counted exactly in D1 (claim-db.ts). */
export function claimBudgets(db: D1Database, address: string, env: Pick<RegistrarEnv, "NEW_NAMES_PER_HOUR"> = {}, now: () => number = Date.now) {
  return {
    anonymousBudget: d1HourlyBudget(db, `anonrl:${address}`, ANONYMOUS_CLAIMS_PER_HOUR, now),
    githubBudget: d1HourlyBudget(db, `ghrl:${address}`, GITHUB_LOOKUPS_PER_HOUR, now),
    globalGithubBudget: d1HourlyBudget(db, "ghrl:global", GLOBAL_GITHUB_LOOKUPS_PER_HOUR, now),
    newNameBudget: d1HourlyBudget(db, "new-names", parsePositiveInt(env.NEW_NAMES_PER_HOUR, NEW_NAMES_PER_HOUR), now),
  }
}

/**
 * How many names the zone may hold.
 *
 * The free plan caps a zone at 200 DNS RECORDS and one name costs one, so the ceiling is shared with
 * every infrastructure record — the apex, www, the registrar's own hostname. Stopping short of it
 * leaves room for those to be added without a claim having already eaten the last slot.
 *
 * Raise this after upgrading the zone to Pro, which lifts the record cap to 3,500.
 */
const MAX_NAMES = 180

/**
 * Relay mode has no per-name DNS record, so the zone's 200-record cap no longer bounds the namespace.
 * The ceiling stays only as a blunt guard against a runaway, at a level no real launch would reach.
 *
 * A million, not the hundred thousand it was until 2026-11-12. NEW_NAMES_PER_HOUR now bounds how fast the
 * namespace can fill, and at that rate a hundred thousand was two weeks of someone claiming from many
 * networks, after which every new board was refused. A million rows is well inside one D1 database.
 */
const MAX_NAMES_RELAY = 1_000_000

/**
 * Names one sweep releases, and how many are released per D1 lock acquisition so the 30s lock lease
 * never expires mid-sweep and live claims are not starved behind a full batch.
 */
const SWEEP_LIMIT = 100
const SWEEP_BATCH = 10

/**
 * The registry as KV held it until 2026-11-12: one small JSON row per name, plus its indexes. Still how
 * GET /claim/<name> reads a name, since `claim:` rows are what the relay serves from, and what tests drive
 * the handler with. Claims themselves go through d1ClaimStore.
 */
export function kvClaimStore(kv: KvNamespace): ClaimStore {
  return {
    async read(name) {
      const raw = await kv.get(`claim:${name}`)
      if (!raw) return null
      try {
        return JSON.parse(raw) as ClaimRecord
      } catch {
        // A row we cannot parse is treated as absent rather than fatal. The name then behaves as
        // unclaimed, which is recoverable; throwing would make one bad row a permanent 500 for a
        // hostname nobody can release.
        return null
      }
    },
    async write(name, record) {
      await kv.put(`claim:${name}`, JSON.stringify(record))
    },
    async remove(name) {
      await kv.delete(`claim:${name}`)
    },
    async readGithubOwner(githubId) {
      return kv.get(`gh:${githubId}`)
    },
    async writeGithubOwner(githubId, name) {
      await kv.put(`gh:${githubId}`, name)
    },
    async removeGithubOwner(githubId) {
      await kv.delete(`gh:${githubId}`)
    },
    async readOwner(pubkey) {
      return kv.get(`owner:${pubkey}`)
    },
    async writeOwner(pubkey, name) {
      await kv.put(`owner:${pubkey}`, name)
    },
    async removeOwner(pubkey) {
      await kv.delete(`owner:${pubkey}`)
    },
    async readRetired(name) {
      return kv.get(`retired:${name}`)
    },
    async writeRetired(name, pubkey) {
      // No expiry: a random name is never handed to another key.
      await kv.put(`retired:${name}`, pubkey)
    },
    async list() {
      // KV pages its listing, and a page boundary is invisible from one call. Following the cursor is
      // what stops the sweeper from silently only ever seeing the first 1,000 names.
      const names: string[] = []
      let cursor: string | undefined
      for (;;) {
        const page = await kv.list({ prefix: "claim:", ...(cursor ? { cursor } : {}) })
        for (const key of page.keys) names.push(key.name.slice("claim:".length))
        if (page.list_complete || !page.cursor) return names
        cursor = page.cursor
      }
    },
  }
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  })

function claimDeps(
  env: RegistrarEnv,
  db: D1Database,
  budgets: { anonymousBudget?: () => Promise<boolean>; githubBudget?: () => Promise<boolean>; newNameBudget?: () => Promise<boolean> } = {},
  github: GithubVerifier = githubVerifier()
) {
  return {
    ...budgets,
    // RELAY by default: a claim records the name and nothing else, because the relay serves every
    // name off one wildcard record. `CLOUD_MODE=tunnel` restores per-name tunnel provisioning for one
    // release, so the old path can be turned back on without a rebuild.
    ...(env.CLOUD_MODE === "tunnel"
      ? {
          api: createCloudflareApi({
            token: env.CF_API_TOKEN,
            accountId: env.CF_ACCOUNT_ID,
            zoneId: env.CF_ZONE_ID,
          }),
        }
      : {}),
    store: d1ClaimStore(db, env.CLAIMS),
    zone: env.FRIZZ_ZONE,
    now: () => Date.now(),
    // ON unless explicitly disabled. A gate that defaults off is a gate that ships off by accident.
    maxNames: parsePositiveInt(env.MAX_NAMES, env.CLOUD_MODE === "tunnel" ? MAX_NAMES : MAX_NAMES_RELAY),
    ...(env.REQUIRE_GITHUB === "0" ? {} : { github, minAccountAgeMs: MIN_GITHUB_ACCOUNT_AGE_MS }),
  }
}

/** Everything a claim or a sweep does, one at a time, after the one-time copy out of KV. */
async function underLock<T>(env: RegistrarEnv & { CLAIMS_DB: D1Database }, work: () => Promise<T>): Promise<T> {
  return withClaimLock(env.CLAIMS_DB, async () => {
    await importFromKv(env.CLAIMS_DB, env.CLAIMS)
    return work()
  })
}

/** What a Worker's second argument provides, structurally: keep a promise running after the response. */
interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void
}

export default {
  /**
   * Return lapsed names to the pool.
   *
   * Without this the two capped resources — 200 DNS records in the zone, 1,000 tunnels in the account
   * — fill up with names nobody uses any more, and new signups stop for a reason nothing points at.
   * The claim path releases a lapsed name on demand, but only when somebody asks for that exact name.
   */
  async scheduled(_event: unknown, env: RegistrarEnv): Promise<void> {
    if (!env.CLAIMS_DB) throw new Error("the registrar has no CLAIMS_DB binding, so it cannot sweep")
    const db = env.CLAIMS_DB
    const released: string[] = []
    const failed: string[] = []
    let remaining = 0
    const deps = claimDeps(env, db)
    // Sweep in small locked batches so the 30s D1 lock lease never expires mid-sweep and concurrent
    // claims/renewals can interleave cleanly between batches.
    for (let swept = 0; swept < SWEEP_LIMIT; swept += SWEEP_BATCH) {
      const batchSize = Math.min(SWEEP_BATCH, SWEEP_LIMIT - swept)
      const step = await underLock({ ...env, CLAIMS_DB: db }, () => sweepExpiredClaims(deps, batchSize))
      released.push(...step.released)
      failed.push(...step.failed)
      remaining = step.remaining
      if (step.released.length === 0 || remaining === 0) break
    }
    const taken = await underLock({ ...env, CLAIMS_DB: db }, async () => {
      await dropSpentBudgets(db, Date.now())
      // Counted afresh once a day, so the number new claims read can never drift for long.
      return recountClaims(db)
    })
    const result = { released, failed, remaining }
    // The only regular look at how full the namespace is. Nothing else would notice it filling until
    // a claim failed, which is exactly the surprise the ceiling should never be.
    const ceiling = deps.maxNames ?? Infinity
    if (taken >= ceiling * 0.8) {
      console.warn(`namespace is ${taken}/${ceiling} full — upgrade the zone before it stops accepting names`)
    }
    // Worker logs are the only place a sweep is visible, so say what happened even when it is nothing.
    console.log(
      `swept ${result.released.length} expired name(s)` +
        `${result.failed.length ? `, ${result.failed.length} failed: ${result.failed.join(", ")}` : ""}` +
        `${result.remaining ? `, ${result.remaining} left for the next run` : ""}` +
        `; ${taken}/${ceiling} names in use`
    )
  },

  async fetch(request: Request, env: RegistrarEnv, ctx?: ExecutionContextLike): Promise<Response> {
    const url = new URL(request.url)
    // Who owns a name, for workers-drift, which holds nothing that can read KV. Returns a SHA-256 hash
    // of the owning public key (never the raw key, from which a board's 64 derived random names could be
    // precomputed) and an hour-rounded renewal timestamp.
    const lookup = /^\/claim\/([a-z0-9-]{3,63})$/.exec(url.pathname)
    if (lookup) {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } })
      const record = await kvClaimStore(env.CLAIMS).read(lookup[1]!)
      if (!record) return json(404, { error: "not-found" })
      return json(200, {
        pubkeyHash: await sha256Hex(record.pubkey),
        // Whether a hybrid claim has bound an ML-DSA key to the name yet: how far the migration has got.
        postQuantum: typeof record.pq === "string",
        renewedAt: Math.floor(record.renewedAt / 3_600_000) * 3_600_000,
      })
    }
    if (url.pathname !== "/claim") return json(404, { error: "not-found" })
    if (request.method !== "POST") {
      return new Response(null, { status: 405, headers: { allow: "POST" } })
    }
    // JSON ONLY, so no web page can send a claim. A cross-site POST with no preflight may carry only a
    // plain-text, form or multipart body, so without this any page a person opened could sign claims with
    // keys of its own from their browser, spending their network's hourly budget and adding to the hour's
    // names. A page that sets this type is asked about it first, and nothing here answers that question.
    const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase()
    if (type !== "application/json") return json(415, { error: "malformed", message: "a claim is sent as application/json" })

    // A body that is not JSON is the claimant's mistake, not a crash. The handler validates
    // everything past this point, including that the thing parsed is shaped like a claim at all.
    // Counted as it streams, so a chunked body with no length cannot make this read all of it first.
    const text = await readAtMost(request, MAX_CLAIM_BODY_BYTES)
    if (text === null) return json(413, { error: "malformed", message: "the request body was not a claim" })
    let body: unknown = null
    try {
      body = JSON.parse(text)
    } catch {}

    // Without the database there is no lock, and claims racing in KV is what the database is for: refuse.
    if (!env.CLAIMS_DB) return json(503, { error: "registrar-busy", message: "the registrar is not taking claims right now — try again later" })
    const db = env.CLAIMS_DB

    // EVERYTHING THAT NEEDS NO REGISTRY HAPPENS BEFORE THE LOCK. Claims take the lock one at a time, so
    // whatever a claim does while holding it, every other claim waits for. An unsigned or malformed body
    // never reaches it, and neither does GitHub: a claim carrying a token is asked about there first, and
    // the answer is handed in. Asked inside, a stream of made-up tokens from many networks would have kept
    // the lock busy with GitHub's round trips, and renewals behind it would have been told the registrar
    // was busy.
    const now = Date.now()
    const verdict = await verifyClaim(body, now)
    if (!verdict.ok) {
      const refused = reject(verdict.reason)
      return json(refused.status, refused.body)
    }

    // Read-only D1 pre-flight BEFORE acquiring the global write lock: an unauthenticated caller sending
    // validly signed tokenless custom claims (or non-derived anonymous names) must be rejected here without
    // starving the single D1 lock row or burning D1 write quota.
    await ensureSchema(db)
    const token = verdict.payload.github
    const imported = (await db.prepare("SELECT value FROM meta WHERE key = 'kv-imported'").first<{ value: string }>()) !== null
    if (imported && token === undefined) {
      const { name, pubkey } = verdict.payload
      const rowRaw = (await db.prepare("SELECT record FROM claims WHERE name = ?1").bind(name).first<{ record: string }>())?.record
      let existing: ClaimRecord | null = null
      if (rowRaw) {
        try { existing = JSON.parse(rowRaw) as ClaimRecord } catch {}
      }
      const anonymous = isAnonymousClaimName(name) && existing?.githubId === undefined
      if (!anonymous && env.REQUIRE_GITHUB !== "0") {
        if (!existing) {
          const refused = reject("github-required")
          return json(refused.status, refused.body)
        }
        if (existing.pubkey !== pubkey) {
          const refused = existing.githubId === undefined && !claimLeaseExpired(existing.renewedAt, now)
            ? reject("name-taken", 409)
            : reject("github-required")
          return json(refused.status, refused.body)
        }
      } else if (anonymous) {
        const retiredHolder = existing ? null : (await db.prepare("SELECT pubkey FROM retired WHERE name = ?1").bind(name).first<{ pubkey: string }>())?.pubkey ?? null
        const holder = existing?.pubkey ?? retiredHolder
        if (holder && holder !== pubkey) {
          const refused = reject("name-taken", 409)
          return json(refused.status, refused.body)
        }
        if (!holder && !(await isKeysOwnAnonymousName(pubkey, name))) {
          const refused = reject("bad-version")
          return json(refused.status, refused.body)
        }
      }
    }

    // The budget key is the connecting address, which Cloudflare stamps on every request it fronts.
    // Absent (a direct hit on the Worker in a test) the budget still exists under one shared key,
    // because an absent header must never mean an absent limit.
    const address = budgetAddress(request.headers.get("cf-connecting-ip") ?? "unknown")
    const { githubBudget, globalGithubBudget, ...budgets } = claimBudgets(db, address, env)
    const ask = githubVerifier()
    let github: GithubVerifier = ask
    if (token !== undefined && env.REQUIRE_GITHUB !== "0") {
      // Reject syntactically impossible tokens before touching D1 budgets or GitHub.
      if (!isPlausibleGithubToken(token)) {
        const refused = reject("github-rejected")
        return json(refused.status, refused.body)
      }
      // Spent here rather than when the handler finds it needs GitHub: the lookup happens here. Only a
      // first claim of a custom name, or taking one back, carries a token at all (claimName, src/registrar-client.ts).
      if (!(await githubBudget()) || !(await globalGithubBudget())) {
        const refused = reject("too-many-claims", 429)
        return json(refused.status, refused.body)
      }
      const answer = await ask(token)
      github = async (asked) => (asked === token ? answer : ask(asked))
    }

    const work = underLock({ ...env, CLAIMS_DB: db }, () => handleClaim(body, claimDeps(env, db, budgets, github))).catch((error: unknown) => {
      if (error instanceof RegistrarBusy) return { status: 503 as const, body: { error: "registrar-busy", message: "the registrar is busy with other claims — try again in a minute" } }
      throw error
    })
    // A claimant that hangs up mid-claim must not stop it half-written, or leave the lock held until its
    // lease runs out: the claim runs to its end whether or not anyone is still waiting for the answer.
    ctx?.waitUntil(work.catch(() => {}))
    const outcome = await work
    return json(outcome.status, outcome.body)
  },
}
