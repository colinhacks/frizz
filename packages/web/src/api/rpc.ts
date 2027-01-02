import { noteServerBootId } from "./boot.ts"
import { evictExpiredRemoteSession } from "./signOut.ts"
import { store, threadBySlug } from "../store.ts"
import { PROCEDURES, type Api, type ProcType, type RpcCallOpts } from "./contract.ts"
import { FRIZZ_ROUTE_PREFIX, RELAY_UNSENT_TEXTS, RPC_CALL_HEADER } from "@frizz/shared"
import { apiBase, isConsolePath, projectApiBase, projectSlug } from "../lib/base-path.ts"
import { boardAnswered, boardIsSaved } from "../lib/savedBoards.ts"
import { splitThreadKey, threadKey } from "../lib/threadKey.ts"

export type { Api, ProcType, RpcCallOpts } from "./contract.ts"
export { PROCEDURES } from "./contract.ts"

export const CONTROL_PLANE_RESTARTING_MESSAGE = "Frizz is updating and restarting. Your draft is preserved; wait until it is ready before sending or changing settings."

// A failure the caller may safely REPLAY, because the request provably took no effect: either the
// server refused it at a contention gate upstream of any side effect (`retryable` in the error
// envelope — see RetryableDeliveryError), or it was refused here before it ever reached the wire.
// The absence of this marker means AMBIGUOUS — the request may well have landed — so an unmarked
// failure must be surfaced, never re-sent.
export function isRetryableRpcError(error: unknown): boolean {
  return (error as { retryableRpc?: unknown } | null)?.retryableRpc === true
}

// The server wrote this follow-up into its delivery ledger before the failure and still holds it — as a
// failed bubble with Retry / Edit / Dismiss (`kept` in the envelope; server/src/router.ts
// keepFailedFollowUp). The words are no longer only the browser's to lose.
export function isKeptDeliveryError(error: unknown): boolean {
  return (error as { deliveryKept?: unknown } | null)?.deliveryKept === true
}

// The answer never came from the board: the relay, or the board's own supervisor, answered for it that it
// could not reach it (a non-JSON 502, 503 or 504), or the request never got an answer at all. A read
// marked so is worth asking again shortly, because a board's connection drops and comes back within
// seconds; one failure used to leave a query failed for good, under defaults that never retry
// (main.tsx), and the phone's Console said "Loading…" until a reload.
export function isUnreachableRpcError(error: unknown): boolean {
  return (error as { unreachableRpc?: unknown } | null)?.unreachableRpc === true
}

function markUnreachable<E>(error: E): E {
  if (error instanceof Error) Object.defineProperty(error, "unreachableRpc", { value: true, enumerable: false })
  return error
}

/**
 * A write the board never answered. It may have landed or not, so the message says so rather than calling it
 * failed: an update restart drops every request in flight and the relay answers a 504 for each, and a write
 * reported as failed had in fact gone through (2026-12-07). So the message says what is known.
 */
export const LOST_ANSWER_MESSAGE = "Lost connection before Frizz answered, so this may have gone through."

/** A write the relay refused before forwarding it (shared RELAY_UNSENT_TEXTS): it provably did not happen. */
export const UNSENT_MESSAGE = "Couldn't reach Frizz, so this didn't go through."

/** A Done or a snooze from a saved board's row, held back because the thread has moved on since (`heldFor`). */
const MOVED_ON_MESSAGE = "This thread has new activity, so it was left open."

/** A Wake now from a saved board's row, held back because the thread has been snoozed afresh since (`heldFor`). */
const SNOOZE_CHANGED_MESSAGE = "This thread's snooze has changed, so it was left snoozed."

/**
 * What answered instead of the board, when it said so in one short plain-text line: the relay's `The board did
 * not answer: the board disconnected` (packages/relay worker.ts `unavailable`), which named the cause and
 * was thrown away. An HTML error page from a proxy is left out.
 */
function plainReason(res: Response, body: string): string | null {
  if (!(res.headers.get("content-type") ?? "").startsWith("text/plain")) return null
  const line = body.trim().split("\n")[0]?.trim() ?? ""
  return line && line.length <= 200 ? line : null
}

/** Did the server refuse a call's input before running it? */
export function isRefusedInput(error: unknown): boolean {
  return (error as { refusedInput?: unknown } | null)?.refusedInput === true
}

function markRetryable(error: Error): Error {
  Object.defineProperty(error, "retryableRpc", { value: true, enumerable: false })
  return error
}

export function assertMutationAllowedDuringControlPlaneTransition(type: ProcType): void {
  if (type === "mutation" && store.controlPlaneState === "restarting") {
    // Nothing was sent, so this is the safest replay there is: a send caught by a build promotion
    // should wait the promotion out, not be handed back to the operator as a failure.
    throw markRetryable(new Error(CONTROL_PLANE_RESTARTING_MESSAGE))
  }
}

// Parse one RPC envelope without leaking a browser JSON SyntaxError into the UI. During local HMR the
// web bundle can update before the long-running server process; a brand-new route then returns Hono's
// plain-text 404 ("404 Not Found"), which `res.json()` misleadingly reported as "Unexpected
// non-whitespace character after JSON". Name that operational fix directly.
export async function parseRpcResponse(res: Response, name: string): Promise<unknown> {
  if (res.status === 401) evictExpiredRemoteSession()
  const body = await res.text()
  let json: { result?: unknown; error?: unknown; retryable?: unknown; kept?: unknown }
  try {
    json = JSON.parse(body) as { result?: unknown; error?: unknown; retryable?: unknown; kept?: unknown }
  } catch {
    if (res.status === 404 || res.status === 405) {
      throw new Error("Frizz server restart required — this control is newer than the running server")
    }
    // SAY THE STATUS. A non-JSON body is always something OTHER than the RPC answering, and which
    // something is the entire diagnosis — 403 is the local-origin gate refusing (a stale tab, a
    // host/origin mismatch), 5xx is the server failing, 200-with-HTML is a dev restart window serving
    // the SPA shell. Reporting all of them as "invalid response" sent one debugging session down the
    // wrong path entirely (2026-08-15: a 403 read as a schema problem and cost half an hour).
    if (res.status === 403) {
      throw new Error(`RPC ${name} was refused (403) — the page's origin does not match the server it is talking to. Reload from the URL frizz is actually serving.`)
    }
    const reason = plainReason(res, body)
    const status = `HTTP ${res.status}${reason ? `: ${reason}` : ""}`
    const unreachable = res.status === 502 || res.status === 503 || res.status === 504
    const mutation = (PROCEDURES as Record<string, ProcType | undefined>)[name] === "mutation"
    // The relay's offline and ownership answers come before it forwards anything, so a write that got one
    // never reached the board: safe to send again, and not a "may have gone through".
    const unsent = unreachable && reason !== null && RELAY_UNSENT_TEXTS.has(reason)
    if (unsent && mutation) throw markUnreachable(markRetryable(new Error(`${UNSENT_MESSAGE} (${status})`)))
    const error = new Error(unreachable && mutation ? `${LOST_ANSWER_MESSAGE} (${status})` : `RPC ${name} returned a non-JSON response (${status})`)
    throw unreachable ? markUnreachable(error) : error
  }
  if (!res.ok) {
    const error = new Error(typeof json.error === "string" ? json.error : `RPC ${name} failed`)
    if (json.kept === true) Object.defineProperty(error, "deliveryKept", { value: true, enumerable: false })
    if (res.status === 400) Object.defineProperty(error, "refusedInput", { value: true, enumerable: false })
    throw json.retryable === true ? markRetryable(error) : error
  }
  return json.result
}

// WHICH PROJECT A CALL IS FOR, and the one place that decides it.
//
// On a project's page the page says (`apiBase()`), as it always has. On the Console the page names no
// project, so the CALL must: a thread procedure names its thread by key (lib/threadKey.ts), and the key
// carries the project; a project procedure is made through `rpcFor(project)`. What the Console must never
// do is fall through to `apiBase()`, which there answers `/_frizz` — the project that LAUNCHED the server
// — so a call that forgot its project would read or write a stranger's state and look like it worked.
// Here that call throws instead.

/**
 * Procedures that read ONE project's state but name no thread in their input, so nothing in the call
 * says which project they are for (packages/server/src/router.ts reads `ctx.project`, its storage, its
 * settings or its roots for each). The Console must make them through `rpcFor`.
 *
 * `settingsGet`/`settingsSet`/`settingsReset` are deliberately NOT here: the keys the Console itself
 * reads (`notifications`, `projectRail`, the file opener) are machine-level (server/settings.ts), and any
 * project answers them the same way. The AGENT settings are per project, though, so the prompt box's
 * gear makes its calls through its scope's `rpcFor` (hooks/useSettingsAutosave.tsx).
 */
export const PROJECT_SCOPED_PROCEDURES: ReadonlySet<string> = new Set([
  "board",
  "dispatch",
  "repairThread",
  "openLocalFile",
  "localFileApps",
  "localMarkdown",
  "localFile",
  "resolveLocalPaths",
  "githubStatus",
  "githubList",
  "githubDispatchBatch",
  "claudeModels",
  "acpAgents",
  "acpAgentModels",
  "opencodeModels",
  "antigravityModels",
  "threadAccounts",
  // Names its threads in a list, not by a keyed `slug`, so the key cannot route it: All projects makes
  // one call per project through `rpcFor` (ConsoleSidebar.tsx useConsolePinReorder).
  "placePinnedThreads",
  // The project's outside sessions: the palette asks each project's through `rpcFor` (lib/sessionHistory.ts).
  "searchSessions",
  "openSession",
  // Each reads this project's board, or every board but this project's: neither has a meaning on All projects,
  // which asks each project's (lib/messageSearch.ts) and searches its own rows by name (lib/searchScopes.ts).
  "searchMessages",
  "searchThreads",
])

/** Machine-wide procedures whose input carries a REAL slug that is not this page's thread. */
const MACHINE_SLUG_PROCEDURES: ReadonlySet<string> = new Set(["threadLocate"])

export interface RoutedCall {
  base: string
  input: unknown
  /** The project the call was sent to by name — set on the Console's calls, and only there. */
  project?: string
}

/** Where `name` goes and with what input. Pure apart from reading the page's path; unit-tested. */
export function routeCall(name: string, input: unknown, project?: string, pathname?: string): RoutedCall {
  const onConsole = isConsolePath(pathname)
  const slug = input && typeof input === "object" ? (input as { slug?: unknown }).slug : undefined
  const parts = typeof slug === "string" ? splitThreadKey(slug) : null
  if (parts) {
    if (project && parts.project !== project) throw new Error(`RPC ${name}: ${slug} is not a thread of ${project}`)
    return { base: projectApiBase(parts.project), input: { ...(input as object), slug: parts.slug }, project: parts.project }
  }
  if (project) return { base: projectApiBase(project), input, project }
  if (onConsole) {
    if (typeof slug === "string" && !MACHINE_SLUG_PROCEDURES.has(name)) {
      throw new Error(`RPC ${name}: "${slug}" names no project, and the Console has none of its own`)
    }
    if (PROJECT_SCOPED_PROCEDURES.has(name)) throw new Error(`RPC ${name} needs a project on the Console`)
  }
  return { base: apiBase(pathname), input }
}

// A slug the server hands BACK names a thread in the project the call went to. On the Console it goes
// back out as a key, so whatever the caller does with it next — open a drawer, call again, key a cache —
// stays addressed to that project. Outputs are not validated by the server's RPC layer, so the shapes
// are named here one by one, beside the procedures that return them.
function rekeyOutput(name: string, result: unknown, project: string): unknown {
  if (!result || typeof result !== "object") return result
  const key = (slug: unknown) => (typeof slug === "string" && !splitThreadKey(slug) ? threadKey(project, slug) : slug)
  switch (name) {
    case "dispatch":
    case "editThreadLabels":
    case "forkThread":
    case "adoptThread":
    case "openSession":
    case "repairThread": {
      const r = result as { slug?: unknown }
      return { ...r, slug: key(r.slug) }
    }
    case "githubDispatchBatch": {
      const r = result as { dispatched?: { slug?: unknown }[] }
      return { ...r, dispatched: r.dispatched?.map((d) => ({ ...d, slug: key(d.slug) })) }
    }
    case "pendingInteractions":
    case "interactionGet":
    case "interactionResolve":
    case "interactionCancel": {
      const rekeyRecord = (record: { owner?: { threadSlug?: unknown } }) =>
        record?.owner ? { ...record, owner: { ...record.owner, threadSlug: key(record.owner.threadSlug) } } : record
      const r = result as { interactions?: { owner?: { threadSlug?: unknown } }[]; interaction?: { owner?: { threadSlug?: unknown } } }
      return {
        ...r,
        ...(r.interactions ? { interactions: r.interactions.map(rekeyRecord) } : {}),
        ...(r.interaction ? { interaction: rekeyRecord(r.interaction) } : {}),
      }
    }
    default:
      return result
  }
}

// THE READS EVERY QUEUE CARD MAKES FOR ITSELF. The Console mounts all its cards at once, 61 of them on the
// board this was measured on, and together they ask for about 340 of these through the six connections a
// browser gives one host. Queued behind them, the poll that adds each project the server has finished
// opening took 30s to come back, so a third of the Console arrived 40s after a restart (2026-11-09).
// Low, so that poll and a project's board take the next connection to come free.
const CARD_READS: ReadonlySet<string> = new Set([
  "threadTranscript",
  "threadSettledQuestions",
  "threadRegisteredDone",
  "threadProfileOptions",
  "mcpStatus",
  "resolveLocalPaths",
  "githubRefPreview",
])

/** The fetch priority of a query. Exported for its test. */
export function queryPriority(name: string): RequestPriority {
  return CARD_READS.has(name) ? "low" : "auto"
}

/**
 * A fetch that got no answer at all, the network gone under it, unless the caller aborted it. A write says it
 * may have landed (LOST_ANSWER_MESSAGE): the browser's own words, "Failed to fetch" or "Load failed", read as a
 * refusal.
 */
const unanswered = (type: ProcType, opts?: RpcCallOpts) => (error: unknown): never => {
  if (opts?.signal?.aborted || !(error instanceof TypeError)) throw error
  throw markUnreachable(type === "mutation" ? new Error(LOST_ANSWER_MESSAGE, { cause: error }) : error)
}

/**
 * The board on this page that a call acts on, as lib/savedBoards.ts names it, or null when the page shows none
 * of that project's: "" on a project's page, the project on the Console.
 */
function shownBoardOf(routed: RoutedCall): string | null {
  if (isConsolePath()) return routed.project ?? null
  return routed.project === undefined || routed.project === projectSlug() ? "" : null
}

/**
 * The writes that put a thread away on the strength of what its row shows. Sent off a saved board's row they
 * would put away whatever the thread has said or asked since, unread. Every other write says its own piece
 * (a message, an answer to one question by its id), and the server judges it as it always has.
 */
const PUTS_AWAY: ReadonlySet<string> = new Set(["completeThread", "snoozeAwaitingBackground", "setThreadSnooze"])

/** Waits for the live board in place of the saved one on screen, and throws when the write is not to be sent after all. */
async function heldFor(scope: string, name: string, { input, project }: RoutedCall): Promise<void> {
  const { slug = null, until } = (input ?? {}) as { slug?: string; until?: string | null }
  const row = slug !== null && isConsolePath() ? threadKey(project!, slug) : slug
  const rest = () => threadBySlug(store.board, row)?.lastAssistantAt
  const snooze = () => JSON.stringify(threadBySlug(store.board, row)?.snooze)
  const shown = { rest: rest(), snooze: snooze() }
  // Final, and not marked retryable: the composer would wait here all over again, and send long after the
  // reader gave up on it.
  if (!(await boardAnswered(scope))) throw new Error(UNSENT_MESSAGE)
  // Waking a thread hides nothing it said, so new activity is no reason to refuse it. Another snooze is.
  if (name === "setThreadSnooze" && until === null) {
    if (snooze() !== undefined && snooze() !== shown.snooze) throw new Error(SNOOZE_CHANGED_MESSAGE)
  } else if (PUTS_AWAY.has(name) && rest() !== shown.rest) throw new Error(MOVED_ON_MESSAGE)
}

let writing = 0

/** Writes sent and not yet answered, which a reload would cut off (lib/parking.ts). */
export function writesInFlight(): number {
  return writing
}

async function call(name: string, type: ProcType, rawInput?: unknown, opts?: RpcCallOpts, project?: string, fixedBase?: string): Promise<unknown> {
  // The old child may remain healthy while its durable owner is building a replacement. Do not let
  // a mutation race that handoff; local draft state remains editable and every query stays available.
  assertMutationAllowedDuringControlPlaneTransition(type)
  const routed: RoutedCall = fixedBase === undefined ? routeCall(name, rawInput, project) : { base: fixedBase, input: rawInput }
  const { base, input } = routed
  // Whether this is a Console call is decided NOW, not when the answer lands: a dispatch can take
  // seconds, and an operator who moved to a project's page meanwhile still started a thread in the
  // project the call went to. Read after the await, a bare slug came back and opened that page's
  // same-named thread instead (ARCHITECTURE.md § Switching projects: capture before the await).
  const rekey = routed.project !== undefined && isConsolePath()
  const finish = (result: unknown) => (rekey ? rekeyOutput(name, result, routed.project!) : result)
  if (type === "query") {
    const url = new URL(`${base}/rpc/${name}`, location.origin)
    if (input !== undefined) url.searchParams.set("input", JSON.stringify(input))
    // RPC_CALL_HEADER: the board's word that it asked, which a LAN board needs from a read (shared/routes.ts).
    const res = await fetch(url.toString(), { headers: { [RPC_CALL_HEADER]: "1" }, signal: opts?.signal, priority: queryPriority(name) }).catch(unanswered(type, opts))
    noteServerBootId(res.headers.get("x-frizz-boot")) // notice a server restart on any RPC roundtrip
    return finish(await parseRpcResponse(res, name).catch(unanswered(type, opts)))
  }
  const board = fixedBase === undefined ? shownBoardOf(routed) : null
  const send = async () => {
    // The board on screen is a kept one (lib/savedBoards.ts): nothing goes out until the server has answered for it.
    if (board !== null && boardIsSaved(board)) {
      await heldFor(board, name, routed)
      opts?.signal?.throwIfAborted()
      assertMutationAllowedDuringControlPlaneTransition(type)
    }
    return fetch(`${base}/rpc/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input ?? {}),
      signal: opts?.signal,
      ...(opts?.keepalive ? { keepalive: true } : {}),
    }).catch(unanswered(type, opts))
  }
  writing++
  const res = await send().finally(() => { writing-- })
  noteServerBootId(res.headers.get("x-frizz-boot"))
  // The answer can be cut off after its headers too, and the body read then fails the same way.
  return finish(await parseRpcResponse(res, name).catch(unanswered(type, opts)))
}

function rpcProxy(project?: string, fixedBase?: string): Api {
  return new Proxy({} as Api, {
    get(_target, name: string) {
      const type = (PROCEDURES as Record<string, ProcType | undefined>)[name]
      if (!type) return undefined
      return (input?: unknown, opts?: RpcCallOpts) => call(name, type, input, opts, project, fixedBase)
    },
  })
}

export const rpc = rpcProxy()

/**
 * The project that launched the server, whatever page is open: what `rpc` means on the Console, held fixed.
 * A Console settings write retried after the page opened a project still goes there
 * (hooks/useSettingsAutosave.tsx; Pullfrog on colinhacks/frizz#254).
 */
export const launchingRpc = rpcProxy(undefined, FRIZZ_ROUTE_PREFIX)

const projectRpcs = new Map<string, Api>()

/**
 * The API of ONE named project, from any page — how the Console makes a project procedure (the prompt
 * box's dispatch, a card's file reads). Undefined means "this page's project", which is plain `rpc`.
 */
export function rpcFor(project: string | undefined): Api {
  if (!project) return rpc
  let api = projectRpcs.get(project)
  if (!api) projectRpcs.set(project, (api = rpcProxy(project)))
  return api
}
