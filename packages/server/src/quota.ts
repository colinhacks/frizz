import type { AccountEmails, AccountList, QuotaSnapshot, ProviderQuota } from "@frizz/shared"
import { readCodexQuota } from "./backend/codex-quota.ts"
import { readClaudeQuota } from "./backend/claude-quota.ts"
import { log as frizzLog } from "./logging.ts"
import type { AccountHelper } from "./account-helper.ts"
import { readAccountEmails } from "./backend/auth-status.ts"

// The polled provider-quota snapshot the sidebar status bar renders. Codex comes from the app-server's
// live `account/rateLimits/read` (the rollout JSONL frizz tails is only its offline fallback, since a
// rollout cannot say which account wrote it). Claude reads the OAuth usage endpoint with the
// credential already on the machine, and starts Claude Code only to refresh a token that endpoint
// rejected — never for a machine that is signed out or offline (claude-quota.ts has the bound).
//
// FIXTURE SEAM: set FRIZZ_QUOTA_FIXTURE to one of the named states below to return deterministic data
// instead of touching the live sources. This lets the UI be exercised (and screenshotted) across all
// visual states without invoking a real provider CLI or reading real credentials.

async function fixture(name: string): Promise<QuotaSnapshot | undefined> {
  const hour = 3600
  const now = Math.floor(Date.now() / 1000)
  const claudeOk: ProviderQuota = {
    status: "ok",
    planType: "max",
    windows: [
      { key: "5h", label: "5h", usedPercent: 34, resetsAt: now + 2 * hour + 900 },
      { key: "weekly", label: "Weekly", usedPercent: 61, resetsAt: now + 3 * 24 * hour },
    ],
  }
  const codexOk: ProviderQuota = {
    status: "ok",
    planType: "pro",
    windows: [
      { key: "5h", label: "5h", usedPercent: 12, resetsAt: now + 4 * hour },
      { key: "weekly", label: "Weekly", usedPercent: 47, resetsAt: now + 5 * 24 * hour },
    ],
  }
  switch (name) {
    case "ok":
      return { claude: claudeOk, codex: codexOk }
    case "near-limit":
      return {
        claude: { ...claudeOk, windows: [
          { key: "5h", label: "5h", usedPercent: 92, resetsAt: now + 40 * 60 },
          { key: "weekly", label: "Weekly", usedPercent: 78, resetsAt: now + 2 * 24 * hour },
        ] },
        codex: { ...codexOk, windows: [
          { key: "5h", label: "5h", usedPercent: 99, resetsAt: now + 12 * 60 },
          { key: "weekly", label: "Weekly", usedPercent: 88, resetsAt: now + 6 * 24 * hour },
        ] },
      }
    case "claude-unavailable":
      return { claude: { status: "unavailable", windows: [], detail: "Not logged in to Claude" }, codex: codexOk }
    case "claude-endpoint-down":
      // The authed-but-provider-failing case (the user-reported "Usage endpoint unreachable"): the chip
      // is signed in yet has no window data, so the popover shows the failure detail + the recheck spinner.
      return { claude: { status: "unavailable", windows: [], detail: "Usage endpoint unreachable" }, codex: codexOk }
    case "codex-real":
      // REAL Codex quota (live app-server read, rollout tail as fallback), with Claude stubbed
      // unavailable so QA never invokes the user's Claude CLI. Proves the Codex path end-to-end in the UI.
      return { claude: { status: "unavailable", windows: [], detail: "Live call disabled for QA" }, codex: await readCodexQuota() }
    default:
      return undefined
  }
}

// `codexBin` must be the runtime Frizz dispatches with, never a bare `codex`: each live read starts a
// `codex app-server`, which refreshes the machine-wide ~/.codex/models_cache.json with ITS OWN version's
// catalogue. An older CLI on PATH, polled every ~20s, overwrote the pinned runtime's catalogue and made
// newer models (gpt-6-sol, gpt-6.1-sol) flicker out of the model picker.
//
// `force` names the ONE provider whose chip the operator just opened, and only that provider's reader
// skips its freshness window: a recheck of Codex must not spend Claude's rate-limited endpoint budget,
// and a recheck of Claude must not start a `codex app-server`. A bare `true` is Claude's, which is all
// it meant before Codex's reader had a window worth skipping.
// How long the quota RPC waits on the account helper's list before answering without it. The list is held
// for a minute and refreshed behind the answer after that, so only a cold first read can wait this long.
const ACCOUNTS_WAIT_MS = 5_000

/** Each provider's quota with the account helper's accounts beside it, when one is configured. Only the RPC
 *  asks for this: the scheduler reads quota every tick and has no use for them. `signedIn` is the account
 *  each provider's credential names, the same read the usage card's email comes from. */
export async function withHelperAccounts(snapshot: QuotaSnapshot, helper: AccountHelper | undefined, signedIn: AccountEmails = readAccountEmails()): Promise<QuotaSnapshot> {
  if (!helper) return snapshot
  const wait = <T>(work: Promise<T>) => Promise.race([work, new Promise<undefined>((resolve) => { setTimeout(resolve, ACCOUNTS_WAIT_MS) })])
  const [claude, codex] = await Promise.all([wait(helper.accounts("claude", signedIn.claude)), wait(helper.accounts("codex", signedIn.codex))])
  return {
    claude: claude ? { ...snapshot.claude, helperAccounts: withSignedInReading(claude, snapshot.claude, signedIn.claude) } : snapshot.claude,
    codex: codex ? { ...snapshot.codex, helperAccounts: withSignedInReading(codex, snapshot.codex, signedIn.codex) } : snapshot.codex,
  }
}

/** The account in use is the one the provider's own windows were just read for, so its row carries those
 *  readings: the helper's list is read at the helper's own time and held for a minute, and its number for
 *  the same account drifted a point from the gauge drawn above it (15% left over 14%). A window the
 *  provider's read did not report keeps the helper's reading.
 *
 *  Which row that is follows the credential, not the helper's word: an account labeled with the signed-in
 *  email is the one in use, and is marked active, so the tick sits beside the email the card heads with.
 *  Only a list with no such label falls back to the helper's `active`. A reading that does not name the
 *  signed-in account leaves the helper's reading in place. */
function withSignedInReading(list: AccountList, quota: ProviderQuota, signedIn: string | undefined): AccountList {
  const email = signedIn?.toLowerCase()
  const inUse = (email && list.accounts.find((a) => a.label.trim().toLowerCase() === email)?.id) ?? list.active
  if (inUse === undefined) return list
  const marked = inUse === list.active ? list : { ...list, active: inUse }
  // Only a reading taken for the signed-in account: a cached one can predate a switch, and would put the
  // previous account's numbers on this row (each reader tags its live reading; see ProviderQuota.account).
  if (quota.status !== "ok" || quota.windows.length === 0 || !email || quota.account?.toLowerCase() !== email) return marked
  const own = new Set(quota.windows.map((w) => w.key))
  return {
    ...marked,
    accounts: list.accounts.map((account) => account.id !== inUse ? account : {
      ...account,
      windows: [...quota.windows, ...account.windows.filter((w) => !own.has(w.key))],
    }),
  }
}

export async function readQuota(opts: { claudeBin?: string; codexBin?: string; force?: boolean | "claude" | "codex" } = {}): Promise<QuotaSnapshot> {
  // The fixture seam is a DEV/QA affordance only — never honor it in a production build, so an env var
  // leaking into a real deploy can't silently paint fabricated quota numbers.
  const fx = process.env.FRIZZ_QUOTA_FIXTURE
  if (fx && process.env.NODE_ENV !== "production") {
    const snap = await fixture(fx)
    if (snap) {
      frizzLog.warn("quota", `serving FIXTURE "${fx}" (FRIZZ_QUOTA_FIXTURE set; dev-only seam)`)
      return snap
    }
  }
  const force = opts.force === true ? "claude" : opts.force || undefined
  const [claude, codex] = await Promise.all([
    readClaudeQuota(opts.claudeBin, {}, { force: force === "claude" }),
    readCodexQuota(undefined, opts.codexBin, { force: force === "codex" }),
  ])
  return { claude, codex }
}
