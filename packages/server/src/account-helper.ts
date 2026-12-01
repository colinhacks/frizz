import { spawn } from "node:child_process"
import { homedir } from "node:os"
import { z } from "zod"
import { AccountList, HelperAccount, type LimitWindow } from "@frizz/shared"
import { readMachineConfig } from "./machine-config.ts"
import { log as frizzLog } from "./logging.ts"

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
//   ← {"protocol":1,"name":"…","providers":["claude","codex"],"ops":["accounts","handover"]}
//   → {"op":"accounts","protocol":1,"provider":"claude"}
//   ← {"active":"<id>","accounts":[{"id":"<id>","label":"…","state":"ok","windows":[…]}]}
//   → {"op":"handover","protocol":1,"provider":"claude","reason":{"kind":"limit","window":"weekly","at":"…"}}
//   ← {"outcome":"switched","active":{"id":"<id>","label":"…"}}
//    | {"outcome":"none","refusals":[{"id":"<id>","label":"…","reason":"…"}]}
//
// ONE INSTANCE PER SERVER, NOT PER PROJECT. Every project's scheduler sees the same limit hit on the same
// account, and two handovers for one wall would skip an account. So the handover state — the call in
// flight, the last switch, the last refusal — lives here, and every scheduler reads the same answer.

export const ACCOUNT_HELPER_PROTOCOL = 1
export const ACCOUNT_HELPER_CONFIG_KEY = "accountHelper"

export const AccountHelperConfig = z.object({
  command: z.array(z.string().min(1)).min(1),
  timeoutMs: z.number().int().positive().max(120_000).optional(),
})
export type AccountHelperConfig = z.infer<typeof AccountHelperConfig>

export type HelperProvider = "claude" | "codex"

const Describe = z.object({
  protocol: z.literal(ACCOUNT_HELPER_PROTOCOL),
  name: z.string().min(1),
  providers: z.array(z.string()),
  ops: z.array(z.string()),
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
 *  exit, a deadline, output over 1MB or output that is not JSON. Never passes a shell. */
export const runHelperCommand: RunHelper = (command, request, timeoutMs) =>
  new Promise((resolve, reject) => {
    const [bin, ...args] = command
    const child = spawn(bin!, args, { stdio: ["pipe", "pipe", "pipe"] })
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
      child.kill("SIGKILL")
      finish(() => reject(new Error(`timed out after ${timeoutMs}ms`)))
    }, timeoutMs)
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      out += chunk
      if (out.length > OUTPUT_CAP_BYTES) {
        child.kill("SIGKILL")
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
}

export interface AccountHelper {
  /** The helper's accounts for this provider, or undefined when there are none to show. Never throws. */
  accounts(provider: HelperProvider): Promise<AccountList | undefined>
  /** The switch made AFTER `faultAt`, if one was: the wall that thread hit was on the account it left. */
  switchedSince(provider: HelperProvider, faultAt: string): AccountSwitch | undefined
  /**
   * Ask the helper to hand over, in the background, so a slow helper never holds a scheduler tick; a
   * later `switchedSince` reads the outcome. True while that answer is still coming (this call started it,
   * or another did); false when nothing is asked: no helper, a recent refusal, or the hourly bound.
   */
  requestHandover(provider: HelperProvider, fault: { window: LimitWindow; at: string; model?: string }): boolean
  /** Settles once any background handover has finished. Tests and the end-to-end harness wait on it. */
  idle(): Promise<void>
}

export interface AccountHelperDeps {
  readConfig?: () => AccountHelperConfig | undefined
  run?: RunHelper
  now?: () => number
  log?: (message: string) => void
  /** Told about each switch, so a scheduler can look at its limited threads now rather than next tick. */
  onSwitch?: (provider: HelperProvider, change: AccountSwitch) => void
}

export function createAccountHelper(deps: AccountHelperDeps = {}): AccountHelper {
  const readConfig = deps.readConfig ?? (() => readMachineConfig(homedir(), ACCOUNT_HELPER_CONFIG_KEY, AccountHelperConfig))
  const run = deps.run ?? runHelperCommand
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((message: string) => frizzLog.info("account-helper", message))

  let described: { key: string; atMs: number; value: Describe | undefined } | undefined
  let describing: Promise<Describe | undefined> | undefined
  const lists = new Map<HelperProvider, { key: string; atMs: number; value: AccountList | undefined }>()
  const listing = new Map<HelperProvider, Promise<AccountList | undefined>>()
  const switches = new Map<HelperProvider, AccountSwitch>()
  const switchTimes = new Map<HelperProvider, number[]>()
  const refused = new Map<HelperProvider, number>()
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
    const next = (async () => {
      let value: AccountList | undefined
      try {
        const serves = await serving(provider, "accounts")
        if (serves) {
          const parsed = AccountsAnswer.safeParse(await call(serves.config, { op: "accounts", provider }))
          if (parsed.success) value = AccountList.parse({ helper: serves.info.name, ...parsed.data })
          else log(`accounts ${provider}: the answer does not match the protocol`)
        }
      } catch (error) {
        log(`accounts ${provider}: ${message(error)}`)
      }
      lists.set(provider, { key, atMs: now(), value })
      return value
    })().finally(() => {
      listing.delete(provider)
    })
    listing.set(provider, next)
    return current ? current.value : next
  }

  function switchedSince(provider: HelperProvider, faultAt: string): AccountSwitch | undefined {
    const faultAtMs = Date.parse(faultAt)
    const last = switches.get(provider)
    return last && Number.isFinite(faultAtMs) && last.atMs > faultAtMs ? last : undefined
  }

  function requestHandover(provider: HelperProvider, fault: { window: LimitWindow; at: string; model?: string }): boolean {
    if (!Number.isFinite(Date.parse(fault.at))) return false
    if (inflight.has(provider)) return true
    const t = now()
    const refusedAt = refused.get(provider)
    if (refusedAt !== undefined && t - refusedAt < NONE_COOLDOWN_MS) return false
    const recent = (switchTimes.get(provider) ?? []).filter((at) => t - at < 3600_000)
    switchTimes.set(provider, recent)
    if (recent.length >= MAX_SWITCHES_PER_HOUR) return false
    if (!readConfig()) return false
    const work = (async () => {
      const serves = await serving(provider, "handover")
      if (!serves) {
        // Nothing to ask, which is an answer: hold off like a refusal, so the scheduler stops waiting on it.
        refused.set(provider, now())
        return
      }
      const reason = { kind: "limit", window: fault.window, at: fault.at, ...(fault.model ? { model: fault.model } : {}) }
      const parsed = HandoverAnswer.safeParse(await call(serves.config, { op: "handover", provider, reason }))
      if (!parsed.success) {
        log(`handover ${provider}: the answer does not match the protocol`)
        refused.set(provider, now())
        return
      }
      if (parsed.data.outcome === "none") {
        const why = parsed.data.refusals.map((r) => `${r.label}: ${r.reason}`).join("; ")
        log(`handover ${provider}: no account can take over${why ? ` (${why})` : ""}`)
        refused.set(provider, now())
        return
      }
      const change: AccountSwitch = { atMs: now(), active: parsed.data.active }
      switches.set(provider, change)
      switchTimes.set(provider, [...(switchTimes.get(provider) ?? []), change.atMs])
      refused.delete(provider)
      lists.delete(provider)
      log(`handover ${provider}: switched to ${change.active.label} after a ${fault.window} limit at ${fault.at}`)
      deps.onSwitch?.(provider, change)
    })()
      .catch((error) => {
        log(`handover ${provider}: ${message(error)}`)
        refused.set(provider, now())
      })
      .finally(() => {
        inflight.delete(provider)
      })
    inflight.set(provider, work)
    return true
  }

  return {
    accounts,
    switchedSince,
    requestHandover,
    async idle() {
      while (inflight.size > 0) await Promise.all(inflight.values())
    },
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

let shared: AccountHelper | undefined
const switchListeners = new Set<(provider: HelperProvider, change: AccountSwitch) => void>()

/** The server's one helper, shared by the quota reader and every project's scheduler. */
export function accountHelper(): AccountHelper {
  shared ??= createAccountHelper({ onSwitch: (provider, change) => { for (const listener of switchListeners) listener(provider, change) } })
  return shared
}

/** Hear about each switch the shared helper makes. Returns the unsubscribe. */
export function onAccountSwitch(listener: (provider: HelperProvider, change: AccountSwitch) => void): () => void {
  switchListeners.add(listener)
  return () => switchListeners.delete(listener)
}
