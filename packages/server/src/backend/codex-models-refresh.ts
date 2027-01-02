import { defaultCodexHome } from "./codex.ts"
import { readCodexAuthState } from "./auth-status.ts"
import { withCodexAppServer } from "./codex-app-server-once.ts"
import { codexModelsState, forgetCodexModelsRead } from "./codex-models.ts"
import { isRuntimeDeferred } from "../runtime-deferral.ts"

// Keeps ~/.codex/models_cache.json written by the runtime Frizz launches, which is the only writer
// codex-models.ts trusts. Every Codex install on the machine rewrites that one file, and ours rewrote it
// only when a Codex thread ran: a machine that used another Codex last, or had just taken a Frizz release
// with a new pin, showed CODEX_MODELS_FALLBACK, and a new model reached it only with the next release.
//
// `model/list` is asked for what it does on the way, not for its rows. Measured on codex-cli 0.180.0
// (2026-12-27, 12 of 12): signed in to ChatGPT, it finds the file old or another version's, fetches
// OpenAI's served catalog, and has written the file by the time it replies, 0.4s to 0.9s end to end;
// `account/rateLimits/read` never touches it. The rows are the worse answer twice over. They carry no
// context windows. And when OpenAI cannot be reached (a 3s wait), or on an API key, they are the list
// compiled into the binary, with models OpenAI has since hidden and older defaults, and nothing in the
// reply says so. That list holds nothing a Frizz release did not bring, and the file is left alone, so
// the last good list, or the fallback, stands.
//
// In a module of its own because it starts a process, and the agent host, which loads codex-models.ts,
// may not (detached-processes.guard.test.ts).

/** A file of ours younger than this is left alone, whichever of our processes fetched it. */
const FRESH_MS = 15 * 60_000
/** The least time between two asks, so a runtime that cannot refresh the file is not started on every read. */
const RETRY_MS = 5 * 60_000
const ASK_TIMEOUT_MS = 12_000
/** How long a picker with nothing but the fallback to show waits for the first ask. */
const FIRST_WAIT_MS = 2_000

interface Ask {
  retryAt: number
  running?: Promise<void>
  finished: boolean
}
// Keyed as the file's readers are, by home and version; process-wide, because one server runs one pinned
// runtime for every project.
const asks = new Map<string, Ask>()

export interface RefreshCodexModelsOptions {
  codexHome?: string
  codexBin?: string
  /** The pinned runtime's version, as readCodexModels is asked with; undefined for an override binary. */
  codexVersion?: string
  now?: () => number
  timeoutMs?: number
  firstWaitMs?: number
}

/** Have our runtime write the file again when it is old or another Codex wrote it. The composer waits on
 *  the catalog, so this resolves at once whenever a list of ours is held, and otherwise waits for the
 *  first ask alone, briefly. NEVER rejects. */
export async function refreshCodexModels(options: RefreshCodexModelsOptions = {}): Promise<void> {
  const { codexHome = defaultCodexHome(), codexBin = "codex", codexVersion, now = Date.now, timeoutMs = ASK_TIMEOUT_MS, firstWaitMs = FIRST_WAIT_MS } = options
  const key = `${codexHome}\0${codexVersion}`
  let ask = asks.get(key)
  if (!ask) asks.set(key, (ask = { retryAt: 0, finished: false }))
  const { fetchedAt, held } = codexModelsState(codexHome, codexVersion, now())
  if (!ask.running) {
    if (fetchedAt !== undefined && now() - fetchedAt < FRESH_MS) return
    if (now() < ask.retryAt || isRuntimeDeferred("codex") || readCodexAuthState(codexHome) === "signed-out") return
    const started = ask
    started.retryAt = now() + RETRY_MS
    started.running = withCodexAppServer({ codexHome, codexBin, timeoutMs }, (request) => request("model/list", {}))
      .then(() => {
        forgetCodexModelsRead(codexHome, codexVersion)
        started.finished = true
        started.running = undefined
      })
  }
  if (held || ask.finished) return
  let timer: NodeJS.Timeout | undefined
  await Promise.race([ask.running, new Promise<void>((resolve) => { timer = setTimeout(resolve, firstWaitMs) })])
  clearTimeout(timer)
}

/** Test seam: forget every ask, so the next refresh may start one. */
export function resetCodexModelsAsks(): void {
  asks.clear()
}
