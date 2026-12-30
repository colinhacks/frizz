import { statSync } from "node:fs"
import { join } from "node:path"
import type { AccountList, HelperAccount, QuotaSnapshot, ProviderQuota, QuotaWindow } from "@frizz/shared"
import { claudeAccountFile, readClaudeAccountEmail, readCodexAccountEmail } from "./backend/auth-status.ts"
import { defaultCodexHome } from "./backend/codex.ts"
import { cachedCodexQuota, readCodexQuota } from "./backend/codex-quota.ts"
import { cachedClaudeQuota, readClaudeQuota } from "./backend/claude-quota.ts"
import { log as frizzLog } from "./logging.ts"
import type { AccountHelper, HelperProvider } from "./account-helper.ts"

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
    readAt: Date.now(),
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
    case "codex-blocked":
      return { claude: claudeOk, codex: { ...codexOk, codexRecovery: { observedAt: Date.now(), blocked: true } } }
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
    case "claude-5h-full":
      // The 5-hour window spent, as the reading reads while Claude refuses every request on it: the
      // gauge at 100%, and the scheduler's account wall (scheduler.ts THE WALL HOLD) on a stack.
      return {
        claude: { ...claudeOk, windows: [
          { key: "5h", label: "5h", usedPercent: 100, resetsAt: now + 2 * hour },
          { key: "weekly", label: "Weekly", usedPercent: 64, resetsAt: now + 3 * 24 * hour },
        ] },
        codex: codexOk,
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

// ONE READING PER ACCOUNT. With an account helper, the usage card shows the same quantity twice: the
// gauge, from Frizz's own read of the provider, and a row per account, from the helper's read, each
// taken on its own schedule. Read side by side they drifted a point apart (15% left over 14%), and right
// after a switch the gauge still held the old account's reading. A reading names its account (the
// readers stamp `account`, the helper gives `email`), so each one is filed under the account it was taken
// for, the newer of two readings of one window wins, and the gauge and that account's row draw the same
// number. A reading that names no account is left where it is: putting it on whichever row the helper
// calls in use painted a spent account's numbers on a fresh one after a switch (colinhacks/frizz#184).

/** The account a provider's CLI is signed in as, and when its account record last changed (ms). */
export interface SignedIn {
  email: string
  changedAt: number
}

function signedIn(provider: HelperProvider): SignedIn | undefined {
  if (provider === "antigravity") return undefined
  try {
    const file = provider === "claude" ? claudeAccountFile() : join(defaultCodexHome(), "auth.json")
    const email = provider === "claude" ? readClaudeAccountEmail(file) : readCodexAccountEmail()
    return email ? { email, changedAt: statSync(file).mtimeMs } : undefined
  } catch {
    return undefined
  }
}

/** Each provider's quota with the account helper's accounts beside it, when one is configured. Only the RPC
 *  asks for this: the scheduler reads quota every tick and has no use for them. */
export async function withHelperAccounts(
  snapshot: QuotaSnapshot,
  helper: AccountHelper | undefined,
  readSignedIn: (provider: HelperProvider) => SignedIn | undefined = signedIn,
  now: number = Date.now(),
): Promise<QuotaSnapshot> {
  if (!helper) return snapshot
  const wait = <T>(work: Promise<T>) => Promise.race([work, new Promise<undefined>((resolve) => { setTimeout(resolve, ACCOUNTS_WAIT_MS) })])
  const [claude, codex] = await Promise.all([wait(helper.accounts("claude")), wait(helper.accounts("codex"))])
  return {
    claude: claude ? oneReadingPerAccount(snapshot.claude, claude, readSignedIn("claude"), now) : snapshot.claude,
    codex: codex ? oneReadingPerAccount(snapshot.codex, codex, readSignedIn("codex"), now) : snapshot.codex,
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+$/
// Two readings of one window name reset instants a second or so apart (the endpoint and a session's
// headers round differently); a different window is hours away.
const SAME_RESET_S = 5 * 60

function emailOf(account: HelperAccount): string | undefined {
  const email = account.email ?? (EMAIL.test(account.label.trim()) ? account.label : undefined)
  return email?.trim().toLowerCase()
}

export function oneReadingPerAccount(quota: ProviderQuota, list: AccountList, signed: SignedIn | undefined, now: number): ProviderQuota {
  const find = (email: string | undefined) => (email ? list.accounts.find((a) => emailOf(a) === email.trim().toLowerCase()) : undefined)

  // IN USE. The helper names the account it last saw signed in; the CLI's own account record names the one
  // it is signed in as now. Each lags a switch the other made, so the one that changed last wins.
  let active = list.active
  const bySignIn = find(signed?.email)
  if (bySignIn && bySignIn.id !== active && (active === undefined || list.readAt === undefined || signed!.changedAt > list.readAt)) {
    active = bySignIn.id
  }

  // THE ACCOUNT IN USE HAS NO PLAN. The reader goes on serving its last good reading for a day, which is right
  // for an endpoint that is briefly down and wrong here: nothing on that account can run, whatever it had left.
  const refused = list.accounts.find((a) => a.id === active && a.problem === "no-plan")
  if (refused) return { status: "unavailable", windows: [], ...(refused.detail ? { detail: refused.detail } : {}), helperAccounts: { ...list, active } }

  const owner = quota.status === "ok" && quota.account ? find(quota.account) : undefined
  const current = (w: QuotaWindow) => w.resetsAt === undefined || w.resetsAt * 1000 > now
  if (!owner) {
    // Frizz has no reading of its own, as in the moment after a switch: the gauge shows the row's, not a blank
    // beside a list that has one.
    const row = quota.windows.length === 0 ? list.accounts.find((a) => a.id === active && a.state !== "error") : undefined
    const windows = row?.windows.filter(current) ?? []
    if (windows.length > 0) return { status: "ok", windows, helperAccounts: { ...list, active } }
    return { ...quota, helperAccounts: { ...list, active } }
  }

  // Numbers on an account the helper says it could not read are left from some earlier time it does not give, so
  // they only fill in for a window Frizz has no current reading of, and only while that window is still running.
  const rows = owner.state === "error"
    ? owner.windows.filter((w) => current(w) && !quota.windows.some((read) => read.key === w.key && current(read)))
    : owner.windows
  const merged = newestOf(rows, list.readAt, quota.windows, quota.readAt, now)
  // `error` is the helper saying it could not read this account. Frizz's own reading just did, so the row
  // draws that rather than "Unreadable" beside a gauge showing the number, as on a machine back online before
  // the helper has read again. The helper's other verdicts are not about reading, and stand. Only Frizz's own
  // windows count, and only those yet to reset: an `ok` row draws every window it carries, so one that has
  // since reset would draw its old number (a spent 5h as a red 0%) beside the live weekly.
  const readable = owner.state === "error" && quota.windows.some(current)
  const { detail: _unread, ...known } = owner
  // An account without a plan was read, and refused. Frizz's older reading of it is not one that succeeded since.
  const row: HelperAccount = owner.problem === "no-plan" ? owner : readable ? { ...known, state: "ok", windows: merged.filter(current) } : { ...owner, windows: merged }
  const accounts = list.accounts.map((a) => (a.id === owner.id ? row : a))
  const helperAccounts = { ...list, active, accounts }
  if (owner.id === active) return { ...quota, windows: quota.windows.map((w) => showing(w, merged.find((m) => m.key === w.key) ?? w)), helperAccounts }

  // The gauge's reading is another account's: it was taken before a switch the cache has not caught up
  // with. It has its own row now, and the gauge shows the account in use, from that account's own row
  // alone: a window, a number or a reset that row does not carry is missing, never the old reading's
  // (Pullfrog on #241: a's weekly drawn when b's row had only a 5h, a's reset under b's number).
  const inUse = accounts.find((a) => a.id === active)
  if (!inUse) return { ...quota, helperAccounts }
  if (inUse.windows.length === 0) return { status: "unavailable", windows: [], helperAccounts }
  const { account: _account, readAt: _readAt, ...rest } = quota
  return { ...rest, windows: inUse.windows, helperAccounts }
}

/** `w`, under its own key and label, showing this number and this reset, or no reset when there is none. */
function showing(w: QuotaWindow, { usedPercent, resetsAt }: Pick<QuotaWindow, "usedPercent" | "resetsAt">): QuotaWindow {
  const { resetsAt: _own, ...rest } = w
  return { ...rest, usedPercent, ...(resetsAt === undefined ? {} : { resetsAt }) }
}

/** One account's windows from two readings: each window's newer reading, and every window either has. */
function newestOf(rows: QuotaWindow[], rowsAt: number | undefined, gauge: QuotaWindow[], gaugeAt: number | undefined, now: number): QuotaWindow[] {
  const nowS = now / 1000
  const over = (w: QuotaWindow) => w.resetsAt !== undefined && w.resetsAt <= nowS
  const pick = (row: QuotaWindow, read: QuotaWindow): QuotaWindow => {
    // A reading of a window that has since reset describes nothing; a later reset is a later window.
    if (over(row) !== over(read)) return over(row) ? read : row
    if (row.resetsAt !== undefined && read.resetsAt !== undefined && Math.abs(row.resetsAt - read.resetsAt) > SAME_RESET_S) {
      return row.resetsAt > read.resetsAt ? row : read
    }
    return (read.readAt ?? gaugeAt ?? 0) >= (rowsAt ?? 0) ? read : row
  }
  const byKey = new Map(gauge.map((w) => [w.key, w]))
  const out = rows.map((row) => {
    const read = byKey.get(row.key)
    if (!read) return row
    const won = pick(row, read)
    const lost = won === row ? read : row
    // A reading that names no reset borrows the other's only while that reset is still ahead: a lapsed one would
    // date the fresh number to a window that has ended, so the row dropped it and the gauge counted down to the past.
    return showing(row, { usedPercent: won.usedPercent, resetsAt: won.resetsAt ?? (over(lost) ? undefined : lost.resetsAt) })
  })
  return [...out, ...gauge.filter((w) => !rows.some((row) => row.key === w.key))]
}

export async function cachedSpawnQuota(provider: "claude" | "codex"): Promise<ProviderQuota | undefined> {
  const fx = process.env.FRIZZ_QUOTA_FIXTURE
  if (fx && fx !== "codex-real" && process.env.NODE_ENV !== "production") return (await fixture(fx))?.[provider]
  return provider === "codex" ? cachedCodexQuota() : cachedClaudeQuota()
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
