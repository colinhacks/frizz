import { spawn } from "node:child_process"
import { z } from "zod"
import type { OpencodeUsage } from "@frizz/shared"
import { resolveOpencodeBinary } from "./opencode-service.ts"
import { inheritWorkerEnvironment } from "./worker-env.ts"

// WHAT OPENCODE SPENT TODAY, FOR THE USAGE CARD (2026-12-01).
//
// OpenCode reports no limits Frizz can read: its free models share one machine-wide limit that only shows
// up as a `provider.free-limit` error on a turn, and a paid provider's limits belong to that provider. What
// it does keep is a ledger of every step's cost and tokens, which `opencode stats` sums over a range. So the
// card's OpenCode block reads today's total from it instead of a gauge: `--days 0` is today, in the
// machine's own time zone. It counts every OpenCode session on the machine, not only Frizz's threads, which
// is the honest reading for a bill.
//
// `stats` asks OpenCode's background service, the same one Frizz's threads run on, and answers in well under
// a second. A reading is held for a minute and the last good one is served for an hour behind a failure, so
// a card polled every 30s neither runs the CLI each time nor blanks when one run fails.

const STATS_TIMEOUT_MS = 10_000
const CACHE_MS = 60_000
const FAILURE_MS = 30_000
const KEPT_MS = 60 * 60_000

const Stats = z.object({
  sessions: z.number().optional(),
  cost: z.number().optional(),
  tokens: z.object({
    input: z.number().optional(),
    output: z.number().optional(),
    reasoning: z.number().optional(),
  }).partial().optional(),
})

export type RunStats = (bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<string>

function runStats(bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, stdio: ["ignore", "pipe", "ignore"] })
    let out = ""
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`no answer in ${Math.round(timeoutMs / 1000)}s`)) }, timeoutMs)
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { if (out.length < 2_000_000) out += chunk })
    child.on("error", (err) => { clearTimeout(timer); reject(err) })
    child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`it exited with code ${code}`)) })
  })
}

/** Today's totals from `opencode stats --json`. Tokens are what was sent and written (input, output and
 *  reasoning); cache reads are left out, because a long session re-reads its whole context every step and
 *  they would swamp the number with tokens that cost a tenth as much. */
export function opencodeUsageFromStats(printed: string): OpencodeUsage {
  const stats = Stats.parse(JSON.parse(printed))
  const t = stats.tokens ?? {}
  return {
    status: "ok",
    cost: stats.cost ?? 0,
    tokens: (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0),
    sessions: stats.sessions ?? 0,
  }
}

export class OpencodeUsageReader {
  private read: Promise<OpencodeUsage> | undefined
  private cache: { at: number; value: OpencodeUsage } | undefined
  private failure: { at: number; value: OpencodeUsage } | undefined

  constructor(private readonly options: { env?: NodeJS.ProcessEnv; run?: RunStats; now?: () => number } = {}) {}

  private now(): number { return this.options.now?.() ?? Date.now() }

  /** Never a throw: a reading that cannot be had is "unavailable" with the reason. */
  usage(opts: { force?: boolean } = {}): Promise<OpencodeUsage> {
    const now = this.now()
    if (this.cache && !opts.force && now - this.cache.at < CACHE_MS) return Promise.resolve(this.cache.value)
    if (this.failure && !opts.force && now - this.failure.at < FAILURE_MS) return Promise.resolve(this.kept() ?? this.failure.value)
    if (this.read) return this.read
    const read = this.readNow().then((value) => {
      if (value.status === "ok") { this.cache = { at: this.now(), value }; this.failure = undefined; return value }
      this.failure = { at: this.now(), value }
      return this.kept() ?? value
    }).finally(() => { this.read = undefined })
    this.read = read
    return read
  }

  private kept(): OpencodeUsage | undefined {
    return this.cache && this.now() - this.cache.at < KEPT_MS ? this.cache.value : undefined
  }

  private async readNow(): Promise<OpencodeUsage> {
    const env = this.options.env ?? process.env
    // Frizz's own copy counts once it is on disk; a reading never fetches it.
    const bin = await resolveOpencodeBinary(env)
    if (!bin) return { status: "unavailable", detail: "OpenCode is not installed" }
    let printed: string
    try {
      printed = await (this.options.run ?? runStats)(bin, ["stats", "--days", "0", "--json"], inheritWorkerEnvironment(env), STATS_TIMEOUT_MS)
    } catch (err) {
      return { status: "unavailable", detail: `OpenCode did not report its usage: ${(err as Error).message}` }
    }
    try {
      return opencodeUsageFromStats(printed)
    } catch {
      return { status: "unavailable", detail: "OpenCode reported its usage in a shape Frizz does not read" }
    }
  }
}

let shared: OpencodeUsageReader | undefined
/** One reader for the server: the usage is the machine's, whichever project asks. */
export function sharedOpencodeUsageReader(): OpencodeUsageReader {
  return (shared ??= new OpencodeUsageReader())
}
