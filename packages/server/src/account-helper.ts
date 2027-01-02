import { spawn } from "node:child_process"
import { z } from "zod"
import { isAbsolute } from "node:path"
import { AccountList, HelperAccount, type ProviderQuota, type UseAccountResult } from "@frizz/shared"
import { readMachineConfig } from "./machine-config.ts"
import { inheritWorkerEnvironment } from "./backend/worker-env.ts"
import type { LimitFault } from "./backend/types.ts"
import { log as frizzLog } from "./logging.ts"
import { forgetClaudeQuota } from "./backend/claude-quota.ts"
import { forgetCodexQuota } from "./backend/codex-quota.ts"

// THE ACCOUNT HELPER — how Frizz works with an operator's own account manager without knowing which one.
//
// An operator with more than one account (a personal one and a work one, say) may keep a tool that knows
// them all and signs the CLI in as one of them. Such a tool writes the signed-in account to the stores the
// CLIs already read (the Keychain, `~/.claude/.credentials.json`, `~/.codex/auth.json`), so Frizz needs no
// credential from it and gets none. What Frizz lacks without this file is a way to SHOW those accounts
// beside its quota reading, and to ASK the tool to move to another of them when a thread hits a usage
// limit, rather than leaving the thread stopped on an account the operator would have switched away from.
//
// The contract is a command, in the shape of git's and docker's credential helpers: the operator names
// it in the MACHINE config (`<data>/config.json`, key `accountHelper`), never in a project file, because
// a cloned repository must not be able to name a program for Frizz to run. Each request is one run of it:
// one JSON object on stdin, one on stdout, a deadline, and nothing kept between runs. A helper that is
// missing, slow, failing or answering in the wrong shape leaves Frizz exactly where it is without one.
//
//   → {"op":"describe","protocol":1}
//   ← {"protocol":1,"name":"…","providers":["claude","codex"],"ops":["accounts","handover","use"],
//      "handoverReasons":["limit","plan"]}
//   → {"op":"accounts","protocol":1,"provider":"claude"}
//   ← {"active":"<id>","accounts":[{"id":"<id>","label":"…","email":"…","state":"ok","windows":[…]}]}
//   → {"op":"handover","protocol":1,"provider":"claude","reason":{"kind":"limit","window":"weekly","at":"…"}}
//   ← {"outcome":"switched","active":{"id":"<id>","label":"…"}}
//    | {"outcome":"none","refusals":[{"id":"<id>","label":"…","reason":"…"}]}
//   → {"op":"use","protocol":1,"provider":"claude","id":"<id>"}
//   ← {"outcome":"switched","active":{"id":"<id>","label":"…"}} | {"outcome":"none","reason":"…"}
//   → {"op":"session","protocol":1,"provider":"claude","id":"<id>"}
//   ← {"outcome":"ready","account":{"id":"<id>","label":"…"},"credentialDir":"/abs/dir"}
//    | {"outcome":"none","reason":"…"}
//
// `use` is the human's own pick, "Use this account" on the usage card, offered only by a helper whose `ops`
// lists it. A handover's reason is {"kind":"plan","at":"…"} when the provider refused the account because
// its plan ended, sent only to a helper that lists "plan" in `handoverReasons`: an older one knows limits
// alone, and may read a kind it does not know as a limit that will reset.
//
// A THREAD ON AN ACCOUNT OF ITS OWN (`session`, 2027-01-01). Every other thread runs on whichever account the
// helper has signed in. One started on a named account stays on it, so each start of its process asks the
// helper for a directory holding that account's sign-in, and Claude Code reads its sign-in there instead
// (worker-env.ts onNamedAccount). Frizz never opens the directory. Offering a choice of account is opt-in, by
// the operator writing `"threadAccounts": true` beside the command. The key only offers: a thread already on a
// named account keeps it with the key gone, because the alternative is moving it to another account unasked.
//
// An account's `email` is optional and is the one thing Frizz matches on: it is how Frizz's own reading of
// the provider, taken for whichever account the CLI was signed in as, finds that account's row
// (quota.ts). A `label` that is an email address stands in when there is none.
//
// ONE INSTANCE PER SERVER, NOT PER PROJECT. Every project's scheduler sees the same limit hit on the same
// account, and two handovers for one wall would skip an account. So the handover state — the call in
// flight, the last switch, the last refusal — lives here, and every scheduler reads the same answer.

export const ACCOUNT_HELPER_PROTOCOL = 1
export const ACCOUNT_HELPER_CONFIG_KEY = "accountHelper"

export const AccountHelperConfig = z.object({
  command: z.array(z.string().min(1)).min(1),
  timeoutMs: z.number().int().positive().max(120_000).optional(),
  /** Offer a choice of account when a Claude thread starts. Off unless the operator turns it on. */
  threadAccounts: z.boolean().optional(),
})
export type AccountHelperConfig = z.infer<typeof AccountHelperConfig>

export type HelperProvider = "claude" | "codex" | "antigravity"

// Only a directory name, never an executable, arbitrary path, environment, or credential.
const AntigravityProfile = z.object({
  appDataDir: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,95}$/i).nullable(),
}).strict()

const Describe = z.object({
  protocol: z.literal(ACCOUNT_HELPER_PROTOCOL),
  name: z.string().min(1),
  providers: z.array(z.string()),
  ops: z.array(z.string()),
  handoverReasons: z.array(z.string()).optional(), // absent is limits alone, from before there were others
})
type Describe = z.infer<typeof Describe>

const AccountsAnswer = z.object({ active: z.string().optional(), accounts: z.array(HelperAccount) })

const HandoverAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("switched"), active: z.object({ id: z.string().min(1), label: z.string() }) }),
  z.object({
    outcome: z.literal("none"),
    refusals: z.array(z.object({ id: z.string(), label: z.string(), reason: z.string() })).default([]),
  }),
])
export type HandoverAnswer = z.infer<typeof HandoverAnswer>

const SessionAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("ready"), account: z.object({ id: z.string().min(1), label: z.string() }), credentialDir: z.string().refine((dir) => isAbsolute(dir), "must be an absolute path") }),
  z.object({ outcome: z.literal("none"), reason: z.string() }),
])

/** The account a thread was started on, as its row keeps it: the helper's id, and the name people know it by
 *  (its email when the helper gives one), which is also what its usage reports are filed under. */
export interface ThreadAccount {
  id: string
  name: string
}

/** The helper could not sign the thread's account in. Its message is whole as it stands, so nothing wraps it. */
export class AccountSignInError extends Error {}

/** The account a thread was started on, or undefined for one that runs on whichever account is signed in. */
export function threadAccountOf(row: { account_id?: string | null; account_name?: string | null } | undefined | null): ThreadAccount | undefined {
  return row?.account_id ? { id: row.account_id, name: row.account_name || row.account_id } : undefined
}

export const THREAD_ACCOUNTS_OFF = "Choosing a thread's account is off. Turn it on with \"threadAccounts\": true beside the account helper's command in Frizz's config.json."

const UseAnswer = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("switched"), active: z.object({ id: z.string().min(1), label: z.string() }) }),
  z.object({ outcome: z.literal("none"), reason: z.string().min(1) }),
])

// A helper may read quota over the network for every account it knows, so its list is held for a minute,
// which is also the cadence the gauge polls at. `describe` changes only when the helper does.
const ACCOUNTS_TTL_MS = 60_000
const DESCRIBE_TTL_MS = 10 * 60_000
const DEFAULT_TIMEOUT_MS = 30_000
// After a helper says no account can take over, nothing asks again for five minutes: every limited thread
// on every project would otherwise ask on every 10s tick, each run a round of network reads.
const NONE_COOLDOWN_MS = 5 * 60_000
// THE LOOP BOUND. A thread moved to an account that turns out to be spent hits the wall again, and the
// new fault asks again. A helper whose readings are stale could answer "switched" every time, so at most
// this many switches per provider per hour come from Frizz; past it, threads wait out their windows.
const MAX_SWITCHES_PER_HOUR = 4
const OUTPUT_CAP_BYTES = 1024 * 1024

export type RunHelper = (command: string[], request: Record<string, unknown>, timeoutMs: number) => Promise<unknown>

/** One run of the helper: the request on stdin, the answer parsed from stdout. Rejects on a non-zero
 *  exit, a deadline, output over 1MB or output that is not JSON. Never passes a shell.
 *
 *  The helper gets what a worker gets (inheritWorkerEnvironment): the operator's environment without
 *  Frizz's own `FRIZZ_` control-plane variables. On POSIX it leads its own process group, so the
 *  deadline ends whatever it started too (a `curl` per account, say), not just the helper itself. */
export const runHelperCommand: RunHelper = (command, request, timeoutMs) =>
  new Promise((resolve, reject) => {
    const [bin, ...args] = command
    const group = process.platform !== "win32"
    const child = spawn(bin!, args, { stdio: ["pipe", "pipe", "pipe"], env: inheritWorkerEnvironment(), detached: group, windowsHide: true })
    const kill = () => {
      if (group && child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL")
          return
        } catch {
          // ESRCH: the group is already gone. Fall through for the helper itself.
        }
      }
      child.kill("SIGKILL")
    }
    let out = ""
    let err = ""
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const timer = setTimeout(() => {
      kill()
      finish(() => reject(new Error(`timed out after ${timeoutMs}ms`)))
    }, timeoutMs)
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      out += chunk
      if (out.length > OUTPUT_CAP_BYTES) {
        kill()
        finish(() => reject(new Error("answered with more than 1MB")))
      }
    })
    child.stderr.on("data", (chunk: string) => {
      if (err.length < 8192) err += chunk
    })
    child.on("error", (error) => finish(() => reject(error)))
    child.on("close", (code) => {
      finish(() => {
        if (code !== 0) return reject(new Error(`exited ${code}${err.trim() ? `: ${err.trim().split("\n").at(-1)}` : ""}`))
        try {
          resolve(JSON.parse(out))
        } catch {
          reject(new Error("answered with something other than JSON"))
        }
      })
    })
    // A helper that exits without reading stdin is allowed; its EPIPE is not an error of ours.
    child.stdin.on("error", () => {})
    child.stdin.end(`${JSON.stringify(request)}\n`)
  })

export interface AccountSwitch {
  atMs: number
  active: { id: string; label: string }
  /** The wall this switch answered: its window and model, and the reset clock when the provider named one.
   *  Absent when the human picked the account, which answers whatever wall the threads were stopped on. */
  wall?: string
  reset?: string
}

type FaultWall = Pick<LimitFault, "window" | "at" | "resetClock" | "resetAt" | "model" | "antigravityProfile">
export type HandoverFault = FaultWall

// WHICH ACCOUNT A FAULT CAME FROM. Frizz cannot see it, and a process signed in before a switch can hit
// the old account's wall after it: a request already in flight, or a Codex turn that keeps its app-server
// until it goes idle. Asking again for that fault would move the helper off an account with room. So a
// switch answers a later fault on the WALL it left: the same window and model, and the same reset the
// provider named (its clock, or for a dated weekly reset its instant). Two accounts rarely reset at the same minute, and when they do the scheduler lets
// each thread take one switch once, so a coincidence costs one resume. A fault with no reset clock falls
// back to a short grace after the switch.
function wallOf(fault: FaultWall): string {
  return `${fault.window}:${fault.model ?? ""}`
}
function resetOf(fault: FaultWall): string | undefined {
  const c = fault.resetClock
  return c ? `${c.hour}:${c.minute}:${c.timeZone}` : fault.resetAt
}
// Ten minutes, not two: a process signed in as the old account hits its wall on its NEXT request, which
// waits for the tool call in flight, and a test suite or a build runs for minutes. A wrong answer costs one
// resume, since the scheduler lets each thread take a switch once.
const SWITCH_GRACE_MS = 10 * 60_000

export interface AccountHelper {
  /** The helper's accounts for this provider, or undefined when there are none to show. Never throws. */
  accounts(provider: HelperProvider): Promise<AccountList | undefined>
  /** Read fresh at launch. null selects the default profile; undefined is no helper, not a switch. */
  antigravityProfile?(previous?: string): Promise<string | null | undefined>
  /**
   * The switch that answers this fault, if one does: a switch made after the fault, or one that answered
   * the same wall. A thread whose process was still signed in as the old account can hit that account's
   * wall after the switch, and asking again would move the helper off an account that has room.
   */
  switchedSince(provider: HelperProvider, fault: FaultWall): AccountSwitch | undefined
  /**
   * Ask the helper to hand over, in the background, so a slow helper never holds a scheduler tick; a
   * later `switchedSince` reads the outcome. True while that answer is still coming (this call started it,
   * or another did); false when nothing is asked: no helper, a recent refusal, or the hourly bound.
   */
  requestHandover(provider: HelperProvider, fault: HandoverFault): boolean
  /** The accounts a new Claude thread may be started on, or undefined when the choice is not offered: the
   *  operator has not turned it on, or the helper cannot sign one process in. Never throws. */
  threadAccounts?(): Promise<AccountList | undefined>
  /** The account somebody named, by id, email or label. Throws with the reason when it cannot be used. */
  threadAccount?(named: string): Promise<ThreadAccount>
  /** The directory holding this account's sign-in, asked at every start of its process. Throws with the
   *  helper's reason: a thread whose account cannot be signed in does not start on another one. */
  credentialDir?(account: ThreadAccount): Promise<string>
  /** This account's usage as the helper last read it, or undefined. Never throws. */
  accountQuota?(account: ThreadAccount): Promise<ProviderQuota | undefined>
  /** Make the account the human picked active. Waits for the helper, and for a handover already under way.
   *  Neither the hourly bound nor a recent refusal applies: those bound Frizz asking by itself. Never throws. */
  use(provider: HelperProvider, id: string): Promise<UseAccountResult>
  /** Settles once any background handover has finished. Tests and the end-to-end harness wait on it. */
  idle(): Promise<void>
}

export interface AccountHelperDeps {
  /** The server's own home, whose machine config names the helper. Never defaulted to homedir(): a
   *  sandboxed server must not run the operator's real helper (machine-config.ts says why). */
  home?: string
  /** Replaces the machine-config read. With neither this nor `home`, there is no helper. */
  readConfig?: () => AccountHelperConfig | undefined
  run?: RunHelper
  now?: () => number
  log?: (message: string) => void
  /** Told about each switch, so a scheduler can look at its limited threads now rather than next tick.
   *  A promise it returns is awaited, inside the handover `idle()` waits on. */
  onSwitch?: (provider: HelperProvider, change: AccountSwitch) => unknown
}

export function createAccountHelper(deps: AccountHelperDeps = {}): AccountHelper {
  const home = deps.home
  const readConfig = deps.readConfig
    ?? (home === undefined ? () => undefined : () => readMachineConfig(home, ACCOUNT_HELPER_CONFIG_KEY, AccountHelperConfig))
  const run = deps.run ?? runHelperCommand
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((message: string) => frizzLog.info("account-helper", message))

  let described: { key: string; atMs: number; value: Describe | undefined } | undefined
  let describing: Promise<Describe | undefined> | undefined
  const lists = new Map<HelperProvider, { key: string; atMs: number; value: AccountList | undefined }>()
  const listing = new Map<HelperProvider, Promise<AccountList | undefined>>()
  // Bumped by every switch, so a list that was being read across one is not kept: it may name the old account.
  const listEpochs = new Map<HelperProvider, number>()
  const switches = new Map<HelperProvider, AccountSwitch>()
  const switchTimes = new Map<HelperProvider, number[]>()
  const refused = new Map<string, number>()
  const inflight = new Map<HelperProvider, Promise<void>>()

  const configKey = (config: AccountHelperConfig) => JSON.stringify(config.command)

  async function call(config: AccountHelperConfig, request: Record<string, unknown>): Promise<unknown> {
    return run(config.command, { ...request, protocol: ACCOUNT_HELPER_PROTOCOL }, config.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  }

  async function describe(config: AccountHelperConfig): Promise<Describe | undefined> {
    const key = configKey(config)
    if (described && described.key === key && now() - described.atMs < DESCRIBE_TTL_MS) return described.value
    if (describing) return describing
    describing = (async () => {
      let value: Describe | undefined
      try {
        const parsed = Describe.safeParse(await call(config, { op: "describe" }))
        if (parsed.success) value = parsed.data
        else log(`describe: the answer is not protocol ${ACCOUNT_HELPER_PROTOCOL}`)
      } catch (error) {
        log(`describe: ${message(error)}`)
      }
      described = { key, atMs: now(), value }
      return value
    })().finally(() => {
      describing = undefined
    })
    return describing
  }

  /** The config and the helper's description when it serves `op` for `provider`, else undefined. */
  async function serving(provider: HelperProvider, op: string): Promise<{ config: AccountHelperConfig; info: Describe } | undefined> {
    const config = readConfig()
    if (!config) return undefined
    const info = await describe(config)
    if (!info || !info.providers.includes(provider) || !info.ops.includes(op)) return undefined
    return { config, info }
  }

  async function accounts(provider: HelperProvider): Promise<AccountList | undefined> {
    const config = readConfig()
    if (!config) return undefined
    const key = configKey(config)
    const held = lists.get(provider)
    const current = held && held.key === key ? held : undefined
    if (current && now() - current.atMs < ACCOUNTS_TTL_MS) return current.value
    // Past its minute, the held answer is still the one to show: the refresh runs behind it, so only a
    // cold first read ever waits on the helper.
    const pending = listing.get(provider)
    if (pending) return current ? current.value : pending
    const epoch = listEpochs.get(provider) ?? 0
    const next = (async () => {
      let value: AccountList | undefined
      try {
        const serves = await serving(provider, "accounts")
        if (serves) {
          const parsed = AccountsAnswer.safeParse(await call(serves.config, { op: "accounts", provider }))
          if (parsed.success) value = AccountList.parse({ helper: serves.info.name, ...parsed.data, readAt: now(), ...(serves.info.ops.includes("use") ? { canUse: true } : {}) })
          else log(`accounts ${provider}: the answer does not match the protocol`)
        }
      } catch (error) {
        log(`accounts ${provider}: ${message(error)}`)
      }
      if ((listEpochs.get(provider) ?? 0) !== epoch) return accounts(provider)
      lists.set(provider, { key, atMs: now(), value })
      return value
    })().finally(() => {
      if (listing.get(provider) === next) listing.delete(provider)
    })
    listing.set(provider, next)
    return current ? current.value : next
  }

  function forgetList(provider: HelperProvider): void {
    listEpochs.set(provider, (listEpochs.get(provider) ?? 0) + 1)
    lists.delete(provider)
    listing.delete(provider)
  }

  // WHAT A REFUSAL HOLDS BACK. One for the selected Antigravity profile must not delay an older profile's
  // waiting threads, and a helper that cannot answer a plan stop must still be asked about a limit.
  function askKey(provider: HelperProvider, fault: HandoverFault): string {
    if (provider === "antigravity" && fault.antigravityProfile) return `${provider}:${fault.antigravityProfile}`
    return fault.window === "plan" ? `${provider}:plan` : provider
  }

  function switchedSince(provider: HelperProvider, fault: FaultWall): AccountSwitch | undefined {
    const faultAtMs = Date.parse(fault.at)
    const last = switches.get(provider)
    if (!last || !Number.isFinite(faultAtMs)) return undefined
    if (provider === "antigravity" && fault.antigravityProfile === last.active.id) return undefined
    if (last.atMs > faultAtMs) return last
    if (provider === "antigravity") return undefined
    if (last.wall !== undefined && wallOf(fault) !== last.wall) return undefined
    const reset = resetOf(fault)
    if (reset !== undefined && last.reset !== undefined) return reset === last.reset ? last : undefined
    return faultAtMs - last.atMs <= SWITCH_GRACE_MS ? last : undefined
  }

  function requestHandover(provider: HelperProvider, fault: HandoverFault): boolean {
    if (!Number.isFinite(Date.parse(fault.at))) return false
    if (inflight.has(provider)) return true
    const t = now()
    const key = askKey(provider, fault)
    const refusedAt = refused.get(key)
    if (refusedAt !== undefined && t - refusedAt < NONE_COOLDOWN_MS) return false
    const recent = (switchTimes.get(provider) ?? []).filter((at) => t - at < 3600_000)
    switchTimes.set(provider, recent)
    if (recent.length >= MAX_SWITCHES_PER_HOUR) return false
    if (!readConfig()) return false
    const work = (async () => {
      const serves = await serving(provider, "handover")
      const kind = fault.window === "plan" ? "plan" : "limit"
      if (!serves || !(serves.info.handoverReasons ?? ["limit"]).includes(kind)) {
        // Nothing to ask, which is an answer: hold off like a refusal, so the scheduler stops waiting on it.
        refused.set(key, now())
        return
      }
      const reason = kind === "plan"
        ? { kind, at: fault.at }
        : { kind, window: fault.window, at: fault.at, ...(fault.model ? { model: fault.model } : {}) }
      // An old agy process can hit its limit AFTER the operator selected another profile.
      // Compare the actual profiles, not the order of those two timestamps. A standby with
      // room is never enough: both the launch selection and the active pool entry must agree.
      let answer: unknown
      if (provider === "antigravity" && fault.antigravityProfile && serves.info.ops.includes("profile") && serves.info.ops.includes("accounts")) {
        const profile = AntigravityProfile.parse(await call(serves.config, { op: "profile", provider }))
        const id = profile.appDataDir ?? "default"
        const pool = AccountsAnswer.parse(await call(serves.config, { op: "accounts", provider }))
        const selected = pool.accounts.find((a) => a.id === id && a.id === pool.active && a.state === "ok")
        answer = selected && id !== fault.antigravityProfile
          ? { outcome: "switched", active: { id, label: selected.label } }
          : { outcome: "none" }
      } else {
        answer = await call(serves.config, { op: "handover", provider, reason })
      }
      const parsed = HandoverAnswer.safeParse(answer)
      if (!parsed.success) {
        log(`handover ${provider}: the answer does not match the protocol`)
        refused.set(key, now())
        return
      }
      if (parsed.data.outcome === "none") {
        const why = parsed.data.refusals.map((r) => `${r.label}: ${r.reason}`).join("; ")
        log(`handover ${provider}: no account can take over${why ? ` (${why})` : ""}`)
        refused.set(key, now())
        return
      }
      const reset = resetOf(fault)
      const change: AccountSwitch = { atMs: now(), active: parsed.data.active, wall: wallOf(fault), ...(reset ? { reset } : {}) }
      switches.set(provider, change)
      switchTimes.set(provider, [...(switchTimes.get(provider) ?? []), change.atMs])
      refused.delete(key)
      forgetList(provider)
      log(`handover ${provider}: switched to ${change.active.label} after ${fault.window === "plan" ? "its plan was refused" : `a ${fault.window} limit`} at ${fault.at}`)
      await deps.onSwitch?.(provider, change)
    })()
      .catch((error) => {
        log(`handover ${provider}: ${message(error)}`)
        refused.set(key, now())
      })
      .finally(() => {
        inflight.delete(provider)
      })
    inflight.set(provider, work)
    return true
  }

  // Two threads starting on one account at once share one run of the helper.
  const sessions = new Map<string, Promise<string>>()

  async function threadAccounts(): Promise<AccountList | undefined> {
    if (readConfig()?.threadAccounts !== true) return undefined
    if (!(await serving("claude", "session"))) return undefined
    return accounts("claude")
  }

  async function use(provider: HelperProvider, id: string): Promise<UseAccountResult> {
    // Another switch under way decides which account is active first; this pick then has the last word.
    while (inflight.has(provider)) await inflight.get(provider)
    let result: UseAccountResult = { outcome: "none", reason: "No account helper can switch this provider" }
    const work = (async () => {
      const serves = await serving(provider, "use")
      if (!serves) return
      try {
        const parsed = UseAnswer.safeParse(await call(serves.config, { op: "use", provider, id }))
        if (!parsed.success) {
          log(`use ${provider}: the answer does not match the protocol`)
          result = { outcome: "none", reason: `${serves.info.name} gave an answer Frizz could not read` }
        } else if (parsed.data.outcome === "none") {
          log(`use ${provider}: ${parsed.data.reason}`)
          result = parsed.data
        } else {
          const change: AccountSwitch = { atMs: now(), active: parsed.data.active }
          switches.set(provider, change)
          for (const key of [...refused.keys()]) if (key === provider || key.startsWith(`${provider}:`)) refused.delete(key)
          log(`use ${provider}: switched to ${change.active.label}, picked by hand`)
          forgetList(provider)
          await deps.onSwitch?.(provider, change)
          result = { outcome: "switched", label: change.active.label }
        }
      } catch (error) {
        log(`use ${provider}: ${message(error)}`)
        result = { outcome: "none", reason: `${serves.info.name} failed: ${message(error)}` }
      }
      // Refused or not, the helper has just looked at this account, so its next list says what it found.
      forgetList(provider)
    })().finally(() => {
      inflight.delete(provider)
    })
    inflight.set(provider, work)
    await work
    return result
  }

  return {
    use,
    threadAccounts,
    async threadAccount(named) {
      const list = await threadAccounts()
      if (!list) {
        if (readConfig()?.threadAccounts !== true) throw new Error(THREAD_ACCOUNTS_OFF)
        throw new Error("The account helper cannot start a thread on a named account")
      }
      const wanted = named.trim().toLowerCase()
      const names = (a: HelperAccount) => [a.email, a.label].map((n) => n?.trim().toLowerCase())
      const byId = list.accounts.filter((a) => a.id === named.trim())
      const found = byId.length ? byId : list.accounts.filter((a) => names(a).includes(wanted))
      if (found.length === 1) return { id: found[0]!.id, name: accountName(found[0]!) }
      if (found.length > 1) throw new Error(`More than one account is called ${named.trim()}. Name it by id: ${found.map((a) => a.id).join(", ")}`)
      throw new Error(`No account is called ${named.trim()}. ${list.helper} has ${list.accounts.map(accountName).join(", ") || "none"}`)
    },
    credentialDir(account) {
      const pending = sessions.get(account.id)
      if (pending) return pending
      const work = (async () => {
        // Asked straight out, without the `describe` the other operations check first: that answer is held
        // for ten minutes, and one failed read of it must not keep a thread from starting for as long.
        const config = readConfig()
        if (!config) throw new Error("no account helper is configured")
        const answer = SessionAnswer.safeParse(await call(config, { op: "session", provider: "claude", id: account.id }))
        if (!answer.success) throw new Error("the account helper's answer does not match the protocol")
        if (answer.data.outcome === "none") throw new Error(answer.data.reason)
        // Another account's sign-in must never stand in for the one the thread was put on.
        if (answer.data.account.id !== account.id) throw new Error("the account helper answered for another account")
        return answer.data.credentialDir
      })()
        .catch((error) => { throw new AccountSignInError(`Could not sign in as ${account.name}: ${message(error)}`) })
        .finally(() => sessions.delete(account.id))
      sessions.set(account.id, work)
      return work
    },
    async accountQuota(account) {
      const list = await accounts("claude")
      const row = list?.accounts.find((a) => a.id === account.id)
      // `error` is the helper saying it could not read this account, so its numbers are from some earlier time.
      if (!list || !row || row.state === "error" || !row.windows.length) return undefined
      return { status: "ok", windows: row.windows, account: account.name, ...(list.readAt === undefined ? {} : { readAt: list.readAt }) }
    },
    async antigravityProfile(previous) {
      const serves = await serving("antigravity", "profile")
      if (!serves) return undefined
      const answer = AntigravityProfile.safeParse(await call(serves.config, { op: "profile", provider: "antigravity" }))
      if (!answer.success) throw new Error("Account helper returned an invalid Antigravity profile")
      // The default directory is also what an empty pool reports. Before handing a named
      // profile's conversation to it, confirm the selection without the gauge's minute-old cache.
      if (previous && answer.data.appDataDir === null) {
        const pool = AccountsAnswer.parse(await call(serves.config, { op: "accounts", provider: "antigravity" }))
        if (pool.active !== "default" || !pool.accounts.some((a) => a.id === pool.active)) return undefined
      }
      return answer.data.appDataDir
    },
    accounts,
    switchedSince,
    requestHandover,
    async idle() {
      while (inflight.size > 0) await Promise.all(inflight.values())
    },
  }
}

/** What people call the account: its email when the helper gives one, else its label. */
export function accountName(account: Pick<HelperAccount, "id" | "label" | "email">): string {
  return account.email?.trim() || account.label.trim() || account.id
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// One helper per home: the server has one, and a test process that builds contexts on several sandbox
// homes gets one for each, reading that home's machine config.
const shared = new Map<string, AccountHelper>()
const switchListeners = new Map<string, Set<(provider: HelperProvider, change: AccountSwitch) => void>>()

/** The server's one helper, shared by the quota reader and every project's scheduler. */
export function accountHelper(home: string): AccountHelper {
  let helper = shared.get(home)
  if (!helper) {
    helper = createAccountHelper({
      home,
      onSwitch: async (provider, change) => {
        // The gauge's cached reading is the account this switch left, and the helper may have signed the
        // new one in through the credential alone, before anything the reading is stamped or keyed with
        // moved (forgetClaudeQuota says why). Dropped before the listeners, because the scheduler they
        // kick reads the quota at once.
        if (provider === "claude") await forgetClaudeQuota()
        else if (provider === "codex") forgetCodexQuota()
        for (const listener of switchListeners.get(home) ?? []) listener(provider, change)
      },
    })
    shared.set(home, helper)
  }
  return helper
}

/** Hear about each switch the shared helper for this home makes. Returns the unsubscribe. */
export function onAccountSwitch(home: string, listener: (provider: HelperProvider, change: AccountSwitch) => void): () => void {
  let listeners = switchListeners.get(home)
  if (!listeners) switchListeners.set(home, listeners = new Set())
  listeners.add(listener)
  return () => listeners.delete(listener)
}
