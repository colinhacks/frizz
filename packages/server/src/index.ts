export type { AppRouter } from "./router.ts"

import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { readFileSync, existsSync, statSync } from "node:fs"
import { dirname, join, resolve, extname, posix, sep } from "node:path"
import { DEFAULT_PORT, FRIZZ_ROUTE_PREFIX, RPC_CALL_HEADER } from "@frizz/shared"
import {
ContextStartupError,
  createContext,
  projectContextCleanups,
  initGithub,
  type AppContext,
  type ContextOptions,
  type ContextStartupFence,
  type ContextStartupPhase,
} from "./context.ts"
import { createApp, type AppOptions } from "./app.ts"
import { compress, compressMax, etagMatches, negotiateEncoding, shouldCompress, type ContentEncoding } from "./compression.ts"
import { STABLE_UPDATE_STABILIZE_MS } from "./dev-supervisor.ts"
import { accountLogins } from "./backend/account-login.ts"
import { createAppSocketServer, makeTranscriptReader } from "./app-socket.ts"
import { catchUpTranscriptFold, warmTranscriptFold } from "./transcript.ts"
import {
  createRetryableCleanup,
  createShutdownBarrier,
  DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS,
  type ShutdownBarrier,
  type ShutdownBarrierOptions,
  type ShutdownDiagnostic,
} from "./shutdown.ts"
import type { RestartRunner } from "./stop-request.ts"
import { openableFileRoots, projectLaunchTarget, resolveProject, type Project, projectFromRegistryEntry } from "./project.ts"
import { resolveWatchableLocalFile } from "./local-file.ts"
import { registeredWorktreeRoots } from "./worktree-changes.ts"
import { watchLocalFile } from "./local-file-watch.ts"
import {
  acquireProjectLaunchOwner,
  currentProcessGeneration,
  projectLaunchTokenProof,
  registerProjectLaunchDelegate,
  removeProjectStatus,
  writeProjectStatus,
  type ProjectLaunchDelegateLease,
  type ProjectLaunchLease,
  type ProcessGeneration,
} from "./project-launch.ts"
import { serverAddressPathForStateDir } from "./frizz-paths.ts"
import { CALLER_HEADER } from "./audit.ts"
import {
  documentScriptPolicy,
  DOCUMENT_ISOLATION_HEADERS,
  PARKED_PAGE,
  PARKED_PAGE_HEADERS,
  isTrustedLocalHttpRequest,
  isTrustedLocalWebSocketRequest,
  missingOriginAllowed,
  safeSameOriginTarget,
  VOUCHED_HEADER,
} from "./local-origin.ts"
import { pageKeyHolds } from "./page-key.ts"
import { refuseOrigin } from "./supervisor-pages.ts"
import { auditRemoteRefusal, callerAccess, isRemoteCaller } from "./remote-gate.ts"
import { remoteRefusedMessage } from "./remote-refusal.ts"
import { remoteProjectDirs, remoteReadablePath } from "./remote-reads.ts"
import { fileShareDirectory, serveShare, sharesPathForStateDir } from "./share-links.ts"
import { shareTokenOf } from "./share-route.ts"
import { pidIsAlive } from "./project-identity.ts"
import { createBootProgressPublisher, watchBootOpenNow, type BootRuntime } from "./boot-progress.ts"
import { log as frizzLog } from "./logging.ts"
import { CLAUDE_CODE_VERSION, CODEX_VERSION, claudeFloatEnabled, describeRuntime, resolveRuntimes, RUNTIMES_REGISTRY_ENV, runtimesRoot, shouldDeferRuntimes, type ResolvedRuntime, type ResolvedRuntimes, type ResolveRuntimesOptions } from "./runtimes.ts"
import { createClaudeFloat, type ClaudeFloat } from "./claude-float.ts"
import { startKeepAwake } from "./keep-awake.ts"
import { runtimeVersionDir } from "./runtime-lease.ts"
import { readClaudeModels } from "./backend/claude-models.ts"
import { createTenantMap } from "./tenants.ts"
import { Emitter } from "./bus.ts"
import { openFrizzDatabase, type FrizzDatabase, type OpenFrizzDatabaseOptions } from "./frizz-db.ts"
import { startTenantPrime, type TenantPrimeRun } from "./tenant-prime.ts"
import { startTranscriptWarm, type TranscriptWarm } from "./transcript-warm.ts"
import { findProjectBySegment, listProjects, registryPath } from "./project-registry.ts"
import { announceProjectListChanges } from "./projects-changed.ts"
import { backfillRegistry, ensureHomeProject } from "./project-registry.ts"
import { claimProjectServing, projectServedElsewhere } from "./project-serving.ts"
import { deleteProjectState, stopClosedProjectAppServer, stopProjectWorkers } from "./project-teardown.ts"
import { answerThrows, dropOnThrow } from "./raw-listener.ts"

export const SERVER_SHUTDOWN_TIMEOUT_MS = 4_000
export const SERVER_FORCE_EXIT_MS = 5_000

export type ServerStartupPhase =
  | "launch ownership"
  | "runtimes"
  | "database"
  | "context"
  | "GitHub initialization"
  | "application"
  | "application socket"
  | "board producer"
  | "tailer producer"
  | "permission producer"
  | "delivery confirmer"
  | "profile producer"
  | "wake scheduler"
  | "Vite"
  | "HTTP server"
  | "HTTP listen"
  | "status publication"
  | "signal handlers"

type HttpServer = ReturnType<typeof createServer>
type AppSocketServer = ReturnType<typeof createAppSocketServer>

/** Everything one project serves: its HTTP app and its live transport. */
interface TenantSurfaces {
  app: ReturnType<typeof createApp>
  appSocket: AppSocketServer
}
type ViteServer = import("vite").ViteDevServer

/** Dependency seam for deterministic startup-rollback tests. Production callers must not set it. */
export interface StartServerRuntime {
  /** The unified database (frizz-db.ts); a rollback test substitutes an in-memory one. */
  openDatabase(options: OpenFrizzDatabaseOptions): FrizzDatabase
  /** The pinned Claude Code and Codex (runtimes.ts); a fixture substitutes stand-ins without a download. */
  resolveRuntimes(options: ResolveRuntimesOptions): Promise<ResolvedRuntimes>
  createContext(options: ContextOptions): AppContext | Promise<AppContext>| Promise<AppContext>
  initGithub(ctx: AppContext): Promise<void>
  createApp(ctx: AppContext, options: AppOptions): ReturnType<typeof createApp>
  createAppSocket(options: Parameters<typeof createAppSocketServer>[0]): AppSocketServer
  createVite(options: {
    root: string
    server: { middlewareMode: true; hmr: { port: number } }
    appType: "custom"
  }): Promise<ViteServer>
  createHttpServer(listener: (req: IncomingMessage, res: ServerResponse) => void): HttpServer
  currentProcessGeneration(): ProcessGeneration
  writeStatus(path: string, value: Record<string, unknown>): void
  removeStatus(
    path: string,
    expected: { pid: number; processStart: string; publisherToken: string; ownerToken: string },
  ): boolean
  afterPhase?(phase: ServerStartupPhase): void | Promise<void>
  /**
   * Sub-phase reporter for the "context" phase. `createContext` is a single server phase but does
   * most of the boot work inside it, so a boot-timing harness that only sees server phases reads a
   * multi-second opaque block. Purely observational — never affects construction or rollback.
   */
  afterContextPhase?(phase: ContextStartupPhase): void
  shutdownDeadline?: ShutdownBarrierOptions["deadline"]
}

const defaultStartServerRuntime: StartServerRuntime = {
  openDatabase: openFrizzDatabase,
  resolveRuntimes,
  createContext,
  initGithub,
  createApp,
  createAppSocket: createAppSocketServer,
  createVite: async (options) => {
    const { createServer: createVite } = await import("vite")
    return createVite(options)
  },
  createHttpServer: (listener) => createServer(listener),
  currentProcessGeneration,
  writeStatus: writeProjectStatus,
  removeStatus: removeProjectStatus,
}

export interface ServerShutdownFence {
  /** True until every live resource is drained, exact status is retired, and ownership is released. */
  readonly ownershipRetained: boolean
  /** Current authoritative cleanup attempt. It rejects while the ownership fence must remain. */
  whenSafe(): Promise<void>
  /** Retry idempotent cleanup after a diagnosed failure, then release the retained fence on success. */
  recover(): Promise<void>
}

export class ServerStartupError extends Error {
  readonly phase: ServerStartupPhase
  readonly startupError: unknown
  readonly cleanupError: unknown
  readonly diagnostics: readonly ShutdownDiagnostic[]
  readonly fence: ServerShutdownFence

  constructor(options: {
    phase: ServerStartupPhase
    startupError: unknown
    cleanupError?: unknown
    diagnostics: readonly ShutdownDiagnostic[]
    fence: ServerShutdownFence
  }) {
    const startupMessage = options.startupError instanceof Error ? options.startupError.message : String(options.startupError)
    const cleanupMessage = options.cleanupError instanceof Error ? `; rollback failed: ${options.cleanupError.message}` : ""
    super(`Frizz server startup failed during ${options.phase}: ${startupMessage}${cleanupMessage}`, {
      cause: options.startupError,
    })
    this.name = "ServerStartupError"
    this.phase = options.phase
    this.startupError = options.startupError
    this.cleanupError = options.cleanupError
    this.diagnostics = [...options.diagnostics]
    this.fence = options.fence
  }
}

export interface StartOptions {
  dev?: boolean
  port?: number
  claudeBin?: string // injectable dispatch executable (used by tests / a stand-in); skips provisioning
  codexBin?: string // same seam for the Codex app-server executable
  // The dev supervisor owns signals itself and asks the child to close explicitly. Standalone/prod
  // callers keep the historical signal behavior by leaving this enabled.
  installSignalHandlers?: boolean
  // A supervised generation is a launch validator, not an API-only fallback: broken Vite config or
  // startup must fail before the child announces ready so the old parent watcher can await a fix.
  requireDevWeb?: boolean
  /** Verified immutable web artifact for stable mode; avoids reading web/dist from the checkout. */
  webDistDir?: string
  shutdownTimeoutMs?: number
  shutdownDiagnostic?: (event: ShutdownDiagnostic) => void
  /** Internal: a supervisor-verified pinned project and its delegated owner token. */
  project?: Project
  launchOwnerToken?: string
  /** Internal: the machine-wide owner's token under the stable launcher; see AppOptions.machineToken. */
  machineOwnerToken?: string
  /** Internal token-bound path used by a supervised child to ask its durable owner to stop. */
  requestOwnerStop?: (restart?: RestartRunner) => void
  /** Internal deterministic fixture seam; never configured by production launchers. */
  runtime?: Partial<StartServerRuntime>
}

export interface StartedServer {
  httpServer: HttpServer
  ctx: AppContext
  port: number
  close(): Promise<void>
  readonly shutdownFence: ServerShutdownFence
}

// Everything Frizz serves is under the reserved prefix now, so this is one test instead of a list
// that had to grow with every new route — and a prefixed request that missed the old allowlist fell
// through to the SPA shell with a 200, i.e. a blank page rather than an error.
const firstValue = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value

const isApiUrl = (url: string) => url === FRIZZ_ROUTE_PREFIX || url.startsWith(`${FRIZZ_ROUTE_PREFIX}/`)

/**
 * The liveness record this process publishes: pid, owner tokens and the PORT.
 *
 * Written for the LAUNCHING project only — it is a record of a launch, not of a board, and the tokens
 * in it belong to the launch lease. So it is also the one file a worker in any OTHER open project can
 * read the port out of, which is why the path is handed to every tenant's context rather than being
 * rebuilt from whichever project happens to be asking.
 */
const serverLockPathFor = (project: Project): string => join(project.stateDir, "server.lock")

/** Who currently holds the machine address, if the file is there and readable. */
function readServerAddressHolder(path: string): { pid: number; port: number } | undefined {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as { pid?: unknown; port?: unknown }
    if (typeof value?.pid !== "number") return undefined
    return { pid: value.pid, port: typeof value.port === "number" ? value.port : -1 }
  } catch {
    return undefined
  }
}

/**
 * Split `/_frizz/<project>/rest` into its project segment and the request the tenant's own app should
 * see.
 *
 * A project segment and a route name share this position, so `/_frizz/rpc/board` and
 * `/_frizz/nub/rpc/board` look alike until you know which projects exist. The registry settles it, and
 * cannot be ambiguous: it refuses to mint a slug that shadows one of Frizz's own route names.
 *
 * The segment is a slug OR a project id. The browser uses the slug, because it is what the operator
 * reads in the URL bar; a worker's frizz MCP server uses the ID, because it is handed the segment once
 * at spawn and then holds it for hours in a detached daemon — a rename would silently strand it.
 *
 * An unprefixed `/_frizz/rpc/…` stays the LAUNCHING project, so a client that has not learned about
 * project segments yet keeps working.
 */
export function splitTenantRequest(
  url: string,
  isKnownSlug: (slug: string) => boolean,
): { slug: string; rest: string } | undefined {
  if (!isApiUrl(url)) return undefined
  const after = url.slice(FRIZZ_ROUTE_PREFIX.length)
  const match = /^\/([^/?#]+)(.*)$/u.exec(after)
  if (!match) return undefined
  const [, first = "", rest = ""] = match
  if (!isKnownSlug(first)) return undefined
  return { slug: first, rest: `${FRIZZ_ROUTE_PREFIX}${rest || "/"}` }
}

/**
 * Answer `/_frizz/<slug>/health` for a registered project WITHOUT opening it.
 *
 * The launcher's join probe asks this exact question to decide whether to use the Frizz already
 * running on this machine or start a second one (`src/index.ts` joinRunningFrizz). Letting it route
 * through routeToTenant made "is this machine's Frizz serving my project" cost a full tenant
 * activation — createContext plus the board/tailer/scheduler cold prime, measured at 34.5s against a
 * live server on 2026-08-12 and at 1.5-7.5s in plans/singleton-frizz.md §6b. The probe gives up long
 * before that, so which server the operator got was decided by a race, and LOSING it starts a rival
 * server: two Frizzes, two schedulers, one board fired twice.
 *
 * §4b of that plan specifies this shape directly — assert the machine identity, then confirm the
 * specific project is REGISTERED. The registry is the authority on which projects this Frizz serves
 * and answering from it is one file read.
 *
 * An already-open project falls through to its own app instead, because that is what carries
 * `ownerProof` and it costs nothing to reach. A merely-registered project holds no launch lease to
 * prove, so it reports none — and nothing asks it to: the join probe omits `ownerProof` precisely
 * because a client holds no lease either.
 */
export function registeredTenantHealth(
  method: string,
  url: string,
  bootId: string,
  lookup: (segment: string) => { id: string; path: string } | undefined,
  isOpen: (projectId: string) => boolean,
): { ok: true; projectId: string; projectDir: string; bootId: string } | undefined {
  if (method !== "GET") return undefined
  const split = splitTenantRequest(url, (segment) => lookup(segment) !== undefined)
  if (!split) return undefined
  const health = `${FRIZZ_ROUTE_PREFIX}/health`
  if (split.rest !== health && !split.rest.startsWith(`${health}?`)) return undefined
  const entry = lookup(split.slug)
  if (!entry || isOpen(entry.id)) return undefined
  return { ok: true, projectId: entry.id, projectDir: entry.path, bootId }
}

/**
 * The `<slug>` a PAGE url names, when that project does not exist.
 *
 * `/project/<slug>` is the SPA's own route, so the server has always just handed back the app and let
 * the client sort it out. For a slug nobody has, the client cannot: every call it makes is answered by
 * the launching project's app with a 404 it has no way to interpret, the board never arrives, and the
 * page sits on its boot spinner saying "connecting…" while the event stream retries forever. Measured
 * on a real stack (2026-08-11) — the operator's only way out is the home crumb, if they spot it.
 *
 * A renamed project, a deleted one, a stale bookmark and a typo all land here, so the server answers
 * instead: the registry is the authority on which projects exist, and it is one file read away.
 */
export function unknownProjectPage(
  pathname: string,
  isKnownSlug: (slug: string) => boolean,
): string | undefined {
  const match = /^\/project\/([^/?#]+)/u.exec(pathname)
  if (!match) return undefined
  const slug = decodedSegment(match[1] ?? "")
  return slug && !isKnownSlug(slug) ? slug : undefined
}

/**
 * Where a page carrying the launcher's `?add=<dir>` goes when the visitor did not open it themselves:
 * the same URL without it. Undefined when there is nothing to drop.
 *
 * `?add=` opens "Add this folder as a project?" with the folder filled in and the answer one Enter away
 * (ProjectGrid, AddProjectDialog), and the folder it adds brings its own agent config with it. The
 * launcher is its one author, and it opens the URL through the OS, which a browser marks
 * `Sec-Fetch-Site: none`, as it does a pasted URL or a bookmark. A link, a redirect or a popup from any
 * other page says `cross-site` or `same-site` (every `*.frizz.sh` board is same-site with the others),
 * and a plain-HTTP LAN board, where the browser sends nothing, arrives here vouched as `same-origin`.
 * None of those is the launcher, so only `none` keeps the offer. Until 2026-11-30 any page could open
 * the dialog on a folder of its choosing (found reviewing colinhacks/frizz#110).
 */
export function foreignAddOffer(url: string, secFetchSite: string | undefined): string | undefined {
  if (secFetchSite === "none") return undefined
  const [path = "/", query] = url.split("#", 1)[0]!.split(/\?(.*)/su, 2)
  if (query === undefined) return undefined
  const params = new URLSearchParams(query)
  if (!params.has("add")) return undefined
  params.delete("add")
  const rest = params.toString()
  return safeSameOriginTarget(rest ? `${path}?${rest}` : path)
}

/**
 * Vite's editor route, as its middleware matches it: `connect` compares the route prefix without case
 * and treats BOTH `/` and `.` as route boundaries (so `/__open-in-editor.png?file=…` reaches
 * launch-editor-middleware just like `/__open-in-editor?file=…`).
 */
export function isViteEditorRequest(url: string): boolean {
  const rawPath = (url.split(/[?#]/u, 1)[0] ?? "").toLowerCase()
  if (/^\/__open-in-editor(?:$|[/.])/u.test(rawPath)) return true
  try {
    const parsedPath = new URL(url, "http://frizz.invalid").pathname.toLowerCase()
    return /^\/__open-in-editor(?:$|[/.])/u.test(parsedPath)
  } catch {
    return false
  }
}

// A path segment as text. One no slug can be (`%E0`, a lone `%`) is taken as written: it names no
// project either way, and decodeURIComponent throws on it, which here ended the server (raw-listener.ts).
function decodedSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
}

// Bridge a node req/res through Hono's fetch handler (Web Request/Response). Streams the body so
// SSE stays live. Adapted from gent's dev server. Exported for pipe-to-app.test.ts, which drives it
// against a real node http server + real fetch to pin the POST-body-truncation regression.
export async function pipeToApp(
  app: ReturnType<typeof createApp>,
  req: IncomingMessage,
  res: ServerResponse,
  port: number,
  controller: AbortController,
) {
  const url = `http://127.0.0.1:${port}${req.url ?? "/"}`
  // Abort when the RESPONSE closes before it finished — a real client disconnect or a mid-stream SSE
  // hangup — NOT when the request stream ends. Modern node (observed on v26.5.0) fires `close` on the
  // IncomingMessage the instant a handler finishes consuming the request body, so keying the abort on
  // `req`'s close aborted EVERY POST the moment `c.req.json()` drained it — before the response body was
  // written — and every mutation came back as a 0-byte `application/json` chunked reply (dispatch,
  // followUp, completeThread, settings: the whole write surface, dead). `res` closes only after
  // `res.end()` flushes (writableFinished) on the happy path, and closes early with the body still
  // unfinished exactly when the peer went away — which is the disconnect this abort exists to catch.
  res.on("close", () => { if (!res.writableFinished) controller.abort() })
  const response = await app.fetch(
    new Request(url, {
      method: req.method,
      headers: Object.fromEntries(
        Object.entries(req.headers)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v as string)]),
      ),
      body: req.method !== "GET" && req.method !== "HEAD" ? (req as unknown as BodyInit) : undefined,
      // @ts-expect-error duplex is required by node's fetch when streaming a request body
      duplex: "half",
      signal: controller.signal,
    }),
    // The peer this server actually accepted, for a request the launcher's proxy did not stamp — the
    // only place it is known once the request becomes a Web Request (app.ts, the audit attribution).
    { remoteAddress: req.socket?.remoteAddress },
  )
  res.writeHead(response.status, Object.fromEntries(response.headers.entries()))
  if (response.body) {
    const reader = response.body.getReader()
    // CANCELLING THIS READER IS THE ONLY WAY TO STOP A STREAMING HANDLER ON NODE. Hono wires
    // `c.req.raw.signal` → `stream.abort()` only on old Bun (helper/streaming/sse.ts); everywhere else
    // a handler learns its consumer is gone solely through the response stream's `cancel`. Aborting the
    // request controller alone therefore told /events nothing: its `stream.onAbort` never fired, so its
    // 10s heartbeat and bus subscription ran forever and THIS promise never settled — which is exactly
    // why the "http requests" phase could never drain and every Ctrl-C reported a phase timeout and a
    // blocked storage close. Cancel on abort, so shutdown (and a vanished client) really ends the stream.
    const cancel = () => { void reader.cancel().catch(() => undefined) }
    if (controller.signal.aborted) cancel()
    else controller.signal.addEventListener("abort", cancel, { once: true })
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done || !res.writable || controller.signal.aborted) break
        // A client that stops reading (a suspended tab, a stalled relay leg, a paused video) stops the
        // stream here instead of having all of it moved into this process: until 2026-12-17 every piece
        // went into the response's buffer as fast as the handler made it (plans/server-memory-2026-12.md).
        if (!res.write(value)) await drained(res, controller.signal)
      }
    } catch {
      // client went away mid-stream
    }
  }
  res.end()
}

/** Resolves once `res` can take more, or will never take any: drained, closed, or the request aborted. */
function drained(res: ServerResponse, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      res.off("drain", done)
      res.off("close", done)
      signal.removeEventListener("abort", done)
      resolve()
    }
    res.on("drain", done)
    res.on("close", done)
    signal.addEventListener("abort", done, { once: true })
    if (signal.aborted || res.destroyed) done()
  })
}

export interface ShutdownSignalHandlerOptions {
  close: () => Promise<void>
  exit: (code: number) => void
  error?: (line: string) => void
  forceAfterMs?: number
  scheduleForce?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>
}

/** One handler is shared by SIGINT and SIGTERM so a second signal cannot start a competing close. */
export function createShutdownSignalHandler(options: ShutdownSignalHandlerOptions): () => void {
  let started = false
  return () => {
    if (started) return
    started = true
    const scheduleForce = options.scheduleForce ?? ((callback, delayMs) => setTimeout(callback, delayMs))
    const forceAfterMs = options.forceAfterMs ?? SERVER_FORCE_EXIT_MS
    let decided = false
    let force: ReturnType<typeof setTimeout> | undefined
    const decide = (code: number) => {
      if (decided) return
      decided = true
      if (force) clearTimeout(force)
      options.exit(code)
    }
    force = scheduleForce(() => {
      options.error?.(`[frizz] shutdown force deadline exceeded after ${forceAfterMs}ms`)
      decide(1)
    }, forceAfterMs)
    if (decided) clearTimeout(force)
    else force.unref?.()
    void options.close().then(
      () => decide(0),
      (error) => {
        options.error?.(`[frizz] shutdown failed: ${error instanceof Error ? error.stack ?? error.message : error}`)
        decide(1)
      },
    )
  }
}

/**
 * Cache-Control for the two kinds of file in web/dist, and they are NOT the same kind.
 *
 * Vite content-hashes everything it emits under `assets/`, so a given URL's bytes can never change —
 * `immutable` is exactly true there, and it is the whole difference between a reload that transfers
 * the bundle again and one that transfers nothing. Until 2026-09-04 this handler sent `content-type`
 * and no validator of any kind, so a reload with the browser cache ENABLED re-fetched the whole app.
 * Measured that day in headless Chrome against a real 558-thread board, document + static bytes on a
 * reload: 1,568,997 -> 1,200, and DOMContentLoaded 34.5 -> 14.2 ms. The 1,200 is three 304s for the
 * files that are NOT hashed; every byte under /assets/ comes from disk.
 *
 * index.html is the opposite case and must never get that treatment: it is the document that NAMES
 * the current hashes, so an immutably-cached copy strands the browser on the old build's asset URLs.
 * Frizz updates itself by promoting a new artifact and restarting, which means "restart and reload"
 * has to be enough to land on the new app — caching the shell would break exactly that. `no-cache`
 * says "store it, but revalidate before every use": the reload still costs ~300 bytes when nothing
 * changed (a 304 off the ETag below) and picks up a new build the moment there is one. Verified by
 * swapping a new entry chunk in under a running server and reloading the same page in the same
 * browser, which executed the new bytes rather than the cached ones.
 */
const STATIC_CACHE_IMMUTABLE = "public, max-age=31536000, immutable"
const STATIC_CACHE_REVALIDATE = "no-cache"

/**
 * Encoded static bodies, keyed by file + mtime + size + encoding.
 *
 * Brotli takes the cold load from 1,568,997 to 473,271 bytes — 70% — which is what a Frizz reached
 * through the relay from a remote origin actually pays, the same reason /rpc is compressed (app.ts).
 * It is NOT free-but-pointless locally either: measured 2026-09-04 against one server with the only
 * variable being the client's accept-encoding, median cold FCP was 260 ms with brotli and 280 ms with
 * `identity`. Decompressing 1.3 MB costs the browser less than reading it off a loopback socket does.
 *
 * Cached because even brotli q4 over a ~1.6 MB entry chunk is tens of milliseconds that would otherwise
 * be paid on every cold load. Each file is cached twice over its life: first the quick copy, made in
 * the request that first asks (compression.ts `compress`), then the smallest copy (`compressMax`,
 * brotli q11: the entry chunk 501 KB -> 412 KB), made in the background and swapped in when it is done.
 * No request waits for the second: one that arrives first is answered with the first. Both carry the
 * file's weak validator (`staticFileEtag`), as every encoding of it does. The key space is bounded by
 * the files in one dist directory, and the byte budget bounds a long-lived server that has served
 * several promoted artifacts.
 */
const staticEncodedCache = new Map<string, { body: Uint8Array; max: boolean }>()
const STATIC_ENCODED_CACHE_MAX_BYTES = 32 * 1024 * 1024
let staticEncodedCacheBytes = 0
/** Keys whose smallest copy is queued or being made, so a file is compressed at q11 once. */
const staticMaxQueued = new Set<string>()
/**
 * One file at a time, so the background work holds one thread of libuv's pool of four and one core,
 * never all of them while the server is booting and answering its first loads.
 */
let staticMaxQueue: Promise<void> = Promise.resolve()

type StaticMaxHold = {
  readonly promise: Promise<void>
  cancelled: boolean
  release: () => void
}
let staticMaxHold: StaticMaxHold | null = null

/**
 * Hold background q11/level-9 static compression until a freshly started server is past its
 * supervisor stability window (`STABLE_UPDATE_STABILIZE_MS`).
 *
 * Node's `process.exit()` waits for in-flight libuv threadpool work to finish before the OS process
 * actually exits: a ~2 s brotli q11 job started at boot holds a crashed update candidate alive past
 * the 1 s `STABLE_UPDATE_STABILIZE_MS` window, so the supervisor commits the broken release instead
 * of rolling back (caught by `verify-server-updates.mjs` on 2026-12-18). Holding `queueStaticMax`
 * until the candidate has cleared that window keeps early requests fast (q4) and lets any early
 * crash exit in milliseconds.
 */
export function holdStaticCompression(): { release: () => void; cancel: () => void } {
  let resolveHold!: () => void
  const promise = new Promise<void>((resolve) => { resolveHold = resolve })
  const hold: StaticMaxHold = {
    promise,
    cancelled: false,
    release: () => {
      if (staticMaxHold === hold) staticMaxHold = null
      resolveHold()
    },
  }
  staticMaxHold = hold
  return {
    release: hold.release,
    cancel: () => {
      hold.cancelled = true
      hold.release()
    },
  }
}

function cacheEncodedStatic(key: string, body: Uint8Array, max: boolean): void {
  const previous = staticEncodedCache.get(key)
  if (previous) {
    staticEncodedCacheBytes -= previous.body.byteLength
    staticEncodedCache.delete(key)
  }
  if (staticEncodedCacheBytes + body.byteLength > STATIC_ENCODED_CACHE_MAX_BYTES) {
    staticEncodedCache.clear()
    staticEncodedCacheBytes = 0
  }
  staticEncodedCache.set(key, { body, max })
  staticEncodedCacheBytes += body.byteLength
}

function queueStaticMax(key: string, encoding: ContentEncoding, raw: Uint8Array): void {
  if (staticMaxQueued.has(key) || staticEncodedCache.get(key)?.max) return
  staticMaxQueued.add(key)
  const hold = staticMaxHold
  staticMaxQueue = staticMaxQueue.then(async () => {
    if (hold) {
      await hold.promise
      if (hold.cancelled) {
        staticMaxQueued.delete(key)
        return
      }
    }
    try {
      cacheEncodedStatic(key, await compressMax(raw, encoding), true)
      // Unmarked once cached, so a copy the byte budget later evicts is made again on its next request.
      staticMaxQueued.delete(key)
    } catch {
      // The quick copy stays, and stays correct. Leaving the key marked keeps a file q11 fails on from
      // being retried on every request.
    }
  })
}

function staticEncodedKey(encoding: ContentEncoding, file: string, etag: string): string {
  return `${encoding}:${file}:${etag}`
}

function encodedStatic(key: string, encoding: ContentEncoding, raw: Uint8Array): Uint8Array {
  const hit = staticEncodedCache.get(key)
  if (!hit?.max) queueStaticMax(key, encoding, raw)
  if (hit) return hit.body
  const out = compress(raw, encoding)
  cacheEncodedStatic(key, out, false)
  return out
}

/** Settles once every smallest copy queued so far is cached (or has failed). For tests. */
export function staticCompressionSettled(): Promise<void> {
  return staticMaxQueue
}

/**
 * A built file's validator: WEAK, over the file's size and mtime. One file goes out in several sets of
 * bytes, br and gzip and identity, and br at q4 before q11, and a strong tag may name one set of bytes
 * only (RFC 9110 §8.8.3). A weak tag says "the same content", which is what a 304 needs; this handler
 * answers no Range, the one thing that needs a strong tag. Strong until 2026-12-18, so a browser can
 * still hold `"…"` for a file; `staticIsFresh` compares weakly and answers that with a 304 too.
 */
function staticFileEtag(stats: { size: number; mtimeMs: number }): string {
  return `W/"${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}"`
}

/**
 * Start the smallest brotli copy of what a cold load fetches first: the files the shell names (the
 * entry chunk, its stylesheet, its preloads), so the copy is usually ready before a browser asks.
 * Everything else, the lazy chunks a page may never load, is compressed when it is first requested.
 * Brotli only: every browser that reaches Frizz over https or localhost asks for it, and gzip's best
 * level saves too little over its quick one to be worth starting before anyone asks.
 */
export function warmStaticCompression(distDir: string): void {
  let shell: string
  try {
    shell = readFileSync(join(distDir, "index.html"), "utf8")
  } catch {
    return
  }
  const named = new Set<string>()
  for (const match of shell.matchAll(/\s(?:src|href)="\/(assets\/[^"?#]+)"/g)) named.add(match[1]!)
  for (const rel of named) {
    const file = join(distDir, rel)
    if (!file.startsWith(join(distDir, "assets") + sep)) continue
    try {
      const stats = statSync(file)
      const type = MIME[extname(file)] ?? "application/octet-stream"
      if (!shouldCompress(new Headers({ "content-type": type }), stats.size)) continue
      queueStaticMax(staticEncodedKey("br", file, staticFileEtag(stats)), "br", readFileSync(file))
    } catch {
      // A file the shell names and the build did not write is the request's 404 to report, not this.
    }
  }
}

/** Does the client already hold this file's content? Weak comparison, as If-None-Match takes. */
function staticIsFresh(req: IncomingMessage, etag: string, mtimeMs: number): boolean {
  const ifNoneMatch = req.headers["if-none-match"]
  if (ifNoneMatch) return etagMatches(Array.isArray(ifNoneMatch) ? ifNoneMatch.join(",") : ifNoneMatch, etag)
  const ifModifiedSince = req.headers["if-modified-since"]
  if (!ifModifiedSince) return false
  const since = Date.parse(ifModifiedSince)
  // HTTP dates carry whole seconds, so compare at that resolution — otherwise a file whose mtime has
  // a fractional part always looks newer than the copy the client just told us it has.
  return Number.isFinite(since) && Math.floor(mtimeMs / 1000) <= Math.floor(since / 1000)
}

// A built document's policy names its inline scripts by hash, so it is read out of the file, once for
// each version of it: the app shell is served for every page of every project.
const documentPolicies = new Map<string, { etag: string; policy: string }>()
function builtDocumentPolicy(file: string, etag: string): string {
  const known = documentPolicies.get(file)
  if (known?.etag === etag) return known.policy
  const policy = documentScriptPolicy(readFileSync(file, "utf8"))
  documentPolicies.set(file, { etag, policy })
  return policy
}

// Serve a built asset from web/dist, falling back to index.html for SPA routes. Path is
// normalized + confined to distDir so a request can't escape the root.
export function serveStatic(distDir: string, req: IncomingMessage, res: ServerResponse) {
  // A URL path is POSIX whatever the host is. The platform `normalize` turns "/" into "\" on
  // Windows, so the root test below missed, the root resolved to distDir ITSELF, and reading a
  // directory threw — every load of the projects page (`/`, `/?add=…`, `/?unknown=…`) answered
  // "not found" while `/project/<slug>` and every asset were fine (2026-09-09). `join` still
  // converts the separators for the filesystem.
  //
  // Backslashes are folded into slashes FIRST. POSIX normalization would leave a `..\` segment
  // alone, and the native `join` on Windows would then walk it, so `/..\web-dist-x\secret` escaped
  // the root while still sharing its prefix (pullfrog on #34).
  const rel = posix.normalize((req.url ?? "/").split("?")[0].replace(/\\/g, "/")).replace(/^(\.\.[/\\])+/, "")
  let file = join(distDir, rel === "/" ? "index.html" : rel)
  // Separator-aware: `web-dist-private` starts with `web-dist` and is still outside it.
  if (!file.startsWith(distDir + sep)) file = join(distDir, "index.html")
  const assetsDir = join(distDir, "assets") + sep
  if (!existsSync(file)) {
    // A built file that is not here is a 404, never the SPA shell. Only a page running an EARLIER build
    // asks for one, and the shell answered as its chunk failed as "'text/html' is not a valid JavaScript
    // MIME type" (2026-12-18), which the page could not tell from a broken build. `no-store`, so the
    // miss is not kept either: the page asks again after it reloads (web lib/staleBundle.ts).
    if (file.startsWith(assetsDir)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" })
      res.end("not found")
      return
    }
    file = join(distDir, "index.html") // SPA fallback
  }
  try {
    const stats = statSync(file)
    // The policy follows the file we RESOLVED, never the URL that was asked for, so nothing but a built
    // file under assets/ is ever sent `immutable`.
    const cacheControl = file.startsWith(assetsDir) ? STATIC_CACHE_IMMUTABLE : STATIC_CACHE_REVALIDATE
    const etag = staticFileEtag(stats)
    const headers: Record<string, string> = {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
      "cache-control": cacheControl,
      etag,
      "last-modified": stats.mtime.toUTCString(),
      // Sent on every static response, not just the compressed ones: a shared cache in front of a
      // tunnelled Frizz must not hand a brotli body to a client that asked for identity.
      vary: "Accept-Encoding",
      // Before the 304 below: a browser keeps the frame policy of the response it revalidated from, and
      // an older copy of the page has none.
      ...(file === join(distDir, PARKED_PAGE) ? PARKED_PAGE_HEADERS : DOCUMENT_ISOLATION_HEADERS),
      // A document also says which scripts may run in it (local-origin.ts documentScriptPolicy). On the
      // 304 too, for the same reason as the line above.
      ...(extname(file) === ".html" ? { "content-security-policy": builtDocumentPolicy(file, etag) } : {}),
    }
    if (staticIsFresh(req, etag, stats.mtimeMs)) {
      res.writeHead(304, headers)
      res.end()
      return
    }
    let body: Uint8Array = readFileSync(file)
    const accept = req.headers["accept-encoding"]
    const encoding = negotiateEncoding(Array.isArray(accept) ? accept.join(",") : accept)
    if (encoding && shouldCompress(new Headers({ "content-type": headers["content-type"]! }), body.byteLength)) {
      body = encodedStatic(staticEncodedKey(encoding, file, etag), encoding, body)
      headers["content-encoding"] = encoding
    }
    headers["content-length"] = String(body.byteLength)
    res.writeHead(200, headers)
    res.end(body)
  } catch {
    res.writeHead(404)
    res.end("not found")
  }
}

/**
 * The first line a server writes about itself: the release it is (the launcher names it in
 * FRIZZ_STABLE_ARTIFACT, as `npm:frizz-server@<version>` or a source build's digest), and what it
 * runs on. Exported for its test.
 */
export function describeServerStart(env: NodeJS.ProcessEnv, dev: boolean, runtime: Pick<NodeJS.Process, "pid" | "version" | "platform" | "arch"> = process): string {
  const artifact = env.FRIZZ_STABLE_ARTIFACT?.replace(/^npm:/u, "")
  const what = artifact ?? (dev ? "from source" : "of an unnamed build")
  return `Frizz server ${what} starting: pid ${runtime.pid}, node ${runtime.version}, ${runtime.platform} ${runtime.arch}`
}

/**
 * A boot's cost in one line, slowest phase first and the ones under 10ms left out: `boot 1.38s:
 * runtimes 612ms, tailer producer 420ms, database 31ms`. Durations in the house spelling
 * (web lib/durationLabels.ts). Exported for its test.
 */
/** A resolved runtime as the restart page's checklist reads it once the runtimes phase is over. */
export function bootRuntimeOf(resolved: ResolvedRuntime): BootRuntime {
  const label = resolved.version === "unknown" ? "" : resolved.version
  switch (resolved.source) {
    case "provisioned": return { label, state: "ready", ...(resolved.fetched ? { fetched: true } : {}) }
    case "override": return { label, state: "ready" }
    case "deferred": return { label, state: resolved.downloading ? "background" : "deferred" }
    case "path": return { label, state: "path" }
  }
}

export function describeBootTimings(totalMs: number, phases: ReadonlyArray<readonly [string, number]>): string {
  const spell = (ms: number) => (ms < 1_000 ? `${Math.round(ms)}ms` : `${(ms / 1_000).toFixed(2)}s`)
  const worth = phases.filter(([, ms]) => ms >= 10).sort((a, b) => b[1] - a[1])
  return `boot ${spell(totalMs)}${worth.length ? `: ${worth.map(([name, ms]) => `${name} ${spell(ms)}`).join(", ")}` : ""}`
}

export async function startServer(opts: StartOptions = {}): Promise<StartedServer> {
  const runtime: StartServerRuntime = { ...defaultStartServerRuntime, ...opts.runtime }
  const port = opts.port ?? DEFAULT_PORT
  const project = opts.project ?? resolveProject()
  const launchTarget = projectLaunchTarget(project)
  let ownedLaunch: ProjectLaunchLease | undefined
  let delegatedLaunch: ProjectLaunchDelegateLease | undefined
  const ownerToken = opts.launchOwnerToken
  if (ownerToken) delegatedLaunch = registerProjectLaunchDelegate(launchTarget, ownerToken)
  else ownedLaunch = acquireProjectLaunchOwner(launchTarget, "server")
  const effectiveOwnerToken = ownerToken ?? ownedLaunch!.token

  let startupPhase: ServerStartupPhase = "launch ownership"
  // The one database every project shares (frizz-db.ts). Opened in its own boot phase before the
  // launching context, handed to every tenant through contextOptions, and closed by the storage phase
  // of shutdown — after the launching project's storage, which is the last tenant standing by then.
  let frizzDb: FrizzDatabase | undefined
  // The resolved Claude Code and Codex executables (the "runtimes" phase); read lazily by the tenant
  // map's contextOptions, which is built before the phase runs.
  let runtimes: ResolvedRuntimes | undefined
  // Named, incremental boot progress for whatever launcher is waiting on /health (boot-progress.ts).
  const bootProgress = createBootProgressPublisher(project.stateDir)
  let ctx: AppContext | undefined
  // The background pass that opens the REST of the registered projects once this one is serving, so
  // their queue badges and their schedulers exist without the operator clicking into each square.
  // Started at the very end of boot; stopped and awaited by the "other projects" shutdown phase.
  let tenantPrime: TenantPrimeRun | undefined
  let transcriptWarm: TranscriptWarm | undefined
  // The standing announcement that tells every open tab the project list changed
  // (projects-changed.ts). Armed at the end of boot; disarmed by the "other projects" shutdown phase.
  let stopProjectAnnouncements: (() => void) | undefined
  // Each project `tenants` opens, once it is serving: a card names its github.com repo only from then
  // (ProjectCard.githubRepo), so the announcement above tells the open tabs to re-read the list.
  const projectOpened = new Emitter<Project>()
  // Moves the server to newer Claude Code builds on its line while it serves (claude-float.ts). Started
  // after the runtimes phase for a provisioned Claude Code only; stopped with the announcements.
  let claudeFloat: ClaudeFloat | undefined
  // The one idle-sleep assertion for the whole machine, held while a turn runs in any project
  // (keep-awake.ts). Every tenant's board reports into it; let go by the "other projects" shutdown phase.
  const keepAwake = startKeepAwake()
  // One process, N projects (tenants.ts). The launching project is adopted below once its own boot
  // phases have built it; anything opened later goes through activate(), which is where the
  // AppContext-seam error boundary lives.
  /**
   * Every project this process has open, claimed in its state folder (project-serving.ts) — opening
   * one a DIFFERENT live server has open is refused, naming that server.
   *
   * Two tailers on one SQLite file is the survivable half — two SCHEDULERS is not: both would
   * independently decide the same recurring prompt or timer was due and dispatch it twice into the
   * same worker. The launch lease guarded only the folder a server runs on, and the installed Frizz
   * runs on its own folder now, so every project it opens needs a claim of its own. A claim whose
   * server has gone never blocks, so this only ever refuses the board that is genuinely taken.
   */
  const servingClaims = new Map<string, { release(): void }>()
  const claimServing = (candidate: Project, launched = false): void => {
    servingClaims.get(candidate.id)?.release()
    servingClaims.set(candidate.id, claimProjectServing(
      { projectId: candidate.id, projectDir: candidate.dir, stateDir: candidate.stateDir, name: candidate.name },
      { launched },
    ))
  }
  const releaseServing = (projectId: string): void => {
    servingClaims.get(projectId)?.release()
    servingClaims.delete(projectId)
  }

  // What every context answers "which projects are open here" with — the map below, read lazily so
  // the launching project's own context (built before the map is populated) sees the same live list.
  const activeTenants: NonNullable<AppContext["activeTenants"]> = () =>
    tenants.active().map(({ project: open, ctx: openCtx }) => ({
      project: open,
      board: openCtx.board,
      tailer: openCtx.tailer,
      storage: openCtx.storage,
      // Read through the context at call time: createRouter binds it while the tenant's app is built,
      // after the context this entry is read from already exists.
      threadInbox: openCtx.threadInbox,
      threadSpawner: openCtx.threadSpawner,
      threadReader: openCtx.threadReader,
      threadController: openCtx.threadController,
    }))
  /**
   * Take one project apart while the rest keep serving — the resource half of deleting a project.
   *
   * It lives here rather than in the router because the tenant map does, and the ORDER is the reason
   * it is one function: a worker is stopped through its own tenant's broker, so it has to go before
   * the tenant closes, and `ui.db` has to be released before the directory holding it is unlinked.
   *
   * It refuses the launching project for the reason AppContext.launchProjectId spells out: this
   * process publishes exactly one `server.lock`, that project's, and the boot phases below own its
   * teardown. The router never asks — it refuses deleting that project's data and forgets its card
   * without a teardown; this is the backstop.
   */
  const teardownProject: NonNullable<AppContext["teardownProject"]> = async (projectId, options) => {
    if (projectId === project.id) return { closed: false, stoppedWorkers: 0 }
    const open = tenants.get(projectId)
    const stoppedWorkers = open && options?.stopWorkers ? await stopProjectWorkers(open) : 0
    const closed = await tenants.deactivate(projectId)
    // A project that never opened still has rows and a state directory, so neither is conditional on
    // `closed`. Rows first: the directory holds nothing the database refers to, and a purge that
    // fails leaves a project the operator can still see and retry rather than a ghost with no files.
    if (options?.deleteState) {
      // An open tenant's app-server went with its workers (stopProjectWorkers).
      if (!open) await stopClosedProjectAppServer(projectId)
      frizzDb?.purgeProject(projectId)
      deleteProjectState(projectId)
    }
    return { closed, stoppedWorkers }
  }
  // See AppContext.openProject. The same activation routeToTenant runs for a request, minus its URL.
  const openProject: NonNullable<AppContext["openProject"]> = async (projectId) => {
    if (tenants.get(projectId) || projectId === project.id) return true
    const entry = findProjectBySegment(projectId)
    return entry ? (await tenants.activate(projectFromRegistryEntry(entry))) !== undefined : false
  }
  const tenants = createTenantMap<TenantSurfaces>({
    createContext: async (contextOptions) => {
      const opening = contextOptions.project
      if (!opening) return runtime.createContext(contextOptions)
      claimServing(opening)
      try {
        return await runtime.createContext(contextOptions)
      } catch (error) {
        releaseServing(opening.id)
        throw error
      }
    },
    afterDeactivate: (closed) => releaseServing(closed.id),
    // serverLockPath is the LAUNCHING project's: it is the only `server.lock` this process publishes
    // (see "status publication"), so it is the only file a tenant's worker can read the port out of.
    contextOptions: {
      get claudeBin() { return runtimes?.claude.bin ?? opts.claudeBin },
      get codexBin() { return runtimes?.codex.bin ?? opts.codexBin },
      get codexVersion() { return runtimes?.codex.version === "unknown" ? undefined : runtimes?.codex.version },
      serverLockPath: serverLockPathFor(project),
      activeTenants,
      teardownProject,
      openProject,
      launchProjectId: project.id,
      keepAwake,
      get database() { return frizzDb?.db },
    },
    // Each project's app carries ITS OWN owner proof, so /health stays honest per project rather than
    // answering for whichever one happened to launch the server. The socket is per project for a
    // blunter reason: it is a live feed of ONE board, so sharing the launcher's would push its
    // threads into every other project's UI.
    createApp: (tenantCtx) => ({
      app: runtime.createApp(tenantCtx, appOptionsFor(tenantCtx)),
      appSocket: runtime.createAppSocket(appSocketOptionsFor(tenantCtx)),
    }),
    closeApp: async (surfaces) => {
      await surfaces.appSocket.close()
    },
    // The same producers boot starts for the launching project, in the same order. The tailer's cold
    // prime is what makes this affordable to do lazily — it is bounded per tick, so activating a
    // large board no longer blocks the event loop for seconds.
    startProducers: async (tenantCtx) => {
      await tenantCtx.board.start()
      await tenantCtx.tailer.start()
      if (process.env.FRIZZ_WAKERS_OFF !== "1") await tenantCtx.scheduler.start()
      // detectGithub reads THIS project's directory, so the cache is per project too. The
      // githubStatus handler live-detects and back-fills when it is missing, which is why the gap
      // hides while `gh` is authed — but unauthed it has nothing to fall back to and reports the
      // project as not being in a repo at all. Boot does this for the launching project; do not make
      // it block, for the same reason boot does not.
      void runtime.initGithub(tenantCtx).catch(() => undefined)
      projectOpened.emit(tenantCtx.project)
    },
  })
  const appOptionsFor = (c: AppContext) => ({
    port,
    ownerProof: projectLaunchTokenProof(projectLaunchTarget(c.project), effectiveOwnerToken),
    controlToken: effectiveOwnerToken,
    ...(opts.machineOwnerToken ? { machineToken: opts.machineOwnerToken } : {}),
    requestOwnerStop,
  })
  const appSocketOptionsFor = (c: AppContext) => ({
    bus: c.bus,
    bootId: c.bootId,
    transcriptChange: c.transcriptChange,
    boardDeltasSince: (seq: number) => c.board.deltasSince(seq),
    currentSeq: () => c.board.currentSeq(),
    readTranscript: makeTranscriptReader(
      c.project,
      c.storage,
      c.backendFor,
      (slug, id) => c.tailer.subAgent(slug, id),
      // Same reason, same lesson: an upward report's title has to be resolved by BOTH producers or one
      // of them shows the child's profile cell where the other shows its work.
      (slug, taskId) => c.tailer.subAgentByTaskId?.(slug, taskId),
      // The /ws producer is the one the live UI actually renders, so a dead owner has to reach it
      // too — projecting only the RPC is the exact half-fix the × already had to correct once.
      (slug) => c.tailer.ownerGone?.(slug) ?? false,
      c.sessionPeerThread,
    ),
    catchUpTranscript: (slug: string) => catchUpTranscriptFold(c.project, c.storage, slug, c.backendFor),
    // A reader's live watch on the file it shows. Gated as the read is (one set of openable roots for
    // both readers, plus the Markdown reader's canonical-extension check) and watched by CANONICAL
    // path, so a symlinked `.md` and its target are one watch.
    watchFile: (path: string, onChange: () => void) =>
      watchLocalFile(resolveWatchableLocalFile(path, openableFileRoots(c.project, registeredWorktreeRoots(c.storage))), onChange),
    mayReadRemotely: (path: string) => remoteReadablePath(path, remoteProjectDirs(c.project.dir)) !== null,
    remoteReadPolicy: () => {
      const dirs = remoteProjectDirs(c.project.dir)
      return (path: string) => remoteReadablePath(path, dirs)
    },
    refusedRemotely: (request: { stamp: string | undefined; userAgent: string | undefined }, detail: Record<string, unknown>) => auditRemoteRefusal(c.audit, request, detail, { id: c.project.id, dir: c.project.dir }),
  })
  let githubInit: Promise<void> | undefined
  let appSocket: AppSocketServer | undefined
  let vite: ViteServer | undefined
  let httpServer: HttpServer | undefined
  let accepting = false
  let statusPath: string | undefined
  let statusIdentity: {
    pid: number
    processStart: string
    publisherToken: string
    ownerToken: string
  } | undefined
  const requestControllers = new Set<AbortController>()
  const requestTasks = new Set<Promise<void>>()
  const diagnostics: ShutdownDiagnostic[] = []
  let httpClose: Promise<void> | null = null
  let closing: Promise<void> | null = null
  let activeSafety: Promise<void> | null = null
  let recovery: Promise<void> | null = null
  let finalized = false
  let finalization: Promise<void> | null = null
  let upstreamContextFence: ContextStartupFence | undefined
  let removeSignalHandlers = () => {}
  let ownerStopHandler = opts.requestOwnerStop
  let ownerStopPending = false
  let staticWarmTimer: ReturnType<typeof setTimeout> | null = null
  let staticHold: ReturnType<typeof holdStaticCompression> | null = null
  const cancelStaticWarm = () => {
    if (staticWarmTimer) {
      clearTimeout(staticWarmTimer)
      staticWarmTimer = null
    }
    staticHold?.cancel()
    staticHold = null
  }

  const diagnostic = (event: ShutdownDiagnostic) => {
    diagnostics.push(event)
    if (opts.shutdownDiagnostic) opts.shutdownDiagnostic(event)
    else {
      frizzLog.warn(
        "shutdown",
        `${event.phase}: ${event.message}${event.error instanceof Error ? ` — ${event.error.message}` : ""}`,
      )
    }
  }

  const requestOwnerStop = (restart?: RestartRunner) => {
    if (ownerStopHandler) ownerStopHandler(restart)
    else ownerStopPending = true
  }

  const stopHttp = (): Promise<void> => {
    accepting = false
    cancelStaticWarm()
    for (const controller of requestControllers) controller.abort()
    if (httpClose) return httpClose
    const server = httpServer
    const attempt = new Promise<void>((resolveClose, rejectClose) => {
      if (!server?.listening) return resolveClose()
      server.close((error) => error ? rejectClose(error) : resolveClose())
      server.closeAllConnections()
    })
    httpClose = attempt
    void attempt.catch(() => {
      if (httpClose === attempt) httpClose = null
    })
    return attempt
  }

  const cleanupHttp = createRetryableCleanup(async () => {
    const closingHttp = stopHttp()
    await Promise.all([closingHttp, Promise.allSettled([...requestTasks]).then(() => undefined)])
  })
  const cleanupAppSocket = createRetryableCleanup(async () => { await appSocket?.close() })
  // The sign-in card's login (backend/account-login.ts) is the server's, not a project's: end it, and
  // drop what it printed, before anything else goes.
  const cleanupAccountLogins = createRetryableCleanup(async () => { accountLogins.stop() })
  // The per-project half, from context.ts, so one project can be torn down without the server —
  // `() => ctx` rather than `ctx` because these are built before the context exists.
  const tenant = projectContextCleanups(() => ctx)
  // Every project opened BESIDES the launching one. The launching project is torn down by the phases
  // below — it was adopted into the map, so draining the map wholesale would close it twice.
  const cleanupExtraTenants = createRetryableCleanup(async () => {
    // Settle the background priming pass FIRST (tenant-prime.ts). A project it opened after this drain
    // would be a SQLite handle and a tailer nothing ever stops; stopping it cuts the wait between
    // projects short, so this costs a boot-time shutdown nothing.
    transcriptWarm?.stop()
    tenantPrime?.stop()
    await tenantPrime?.done
    stopProjectAnnouncements?.()
    claudeFloat?.stop()
    // Let go before the boards stop: a server that is going away holds nothing awake.
    keepAwake?.stop()
    // All at once (tenants.ts closeAll): this phase has one bound for every project it closes.
    await tenants.closeAll({ except: project.id })
  })
  const cleanupTailer = createRetryableCleanup(tenant.tailer)
  const cleanupSubscriptions = createRetryableCleanup(tenant.subscriptions)
  const cleanupScheduler = createRetryableCleanup(tenant.scheduler)
  const cleanupBoard = createRetryableCleanup(tenant.board)
  const cleanupBridges = createRetryableCleanup(tenant.bridges)
  const cleanupVite = createRetryableCleanup(async () => { await vite?.close() })
  const cleanupGithub = createRetryableCleanup(async () => { await githubInit })
  const cleanupStorage = createRetryableCleanup(async () => {
    await tenant.storage()
    frizzDb?.close()
  })

  const createLifecycleBarrier = (): ShutdownBarrier => createShutdownBarrier({
    timeoutMs: opts.shutdownTimeoutMs ?? SERVER_SHUTDOWN_TIMEOUT_MS,
    // A wedged producer (e.g. an in-flight wake delivery shelling out to git) must not stall the
    // authoritative drain until the supervisor's 15s SIGKILL. This bounds+names each phase so the
    // child's post-deadline ownership wait settles promptly instead of hanging to the hard kill.
    phaseTimeoutMs: DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS,
    diagnostic,
    deadline: runtime.shutdownDeadline,
    phases: [
      {
        name: "http requests",
        run: cleanupHttp,
      },
      {
        name: "application socket",
        run: cleanupAppSocket,
      },
      { name: "account sign-in", run: cleanupAccountLogins },
      { name: "other projects", run: cleanupExtraTenants },
      { name: "tailer producer", run: cleanupTailer },
      { name: "context subscriptions", run: cleanupSubscriptions },
      { name: "wake scheduler", run: cleanupScheduler },
      { name: "board producer and watcher", run: cleanupBoard },
      { name: "runtime bridges", run: cleanupBridges },
      {
        name: "Vite",
        requiredForStorage: false,
        requiredForCompletion: true,
        run: cleanupVite,
      },
      {
        name: "GitHub initialization",
        requiredForStorage: false,
        requiredForCompletion: true,
        run: cleanupGithub,
      },
    ],
    closeStorage: cleanupStorage,
  })

  let lifecycle = createLifecycleBarrier()

  const finalizeOwnership = (): Promise<void> => {
    if (finalized) return Promise.resolve()
    if (finalization) return finalization
    const attempt = (async () => {
      removeSignalHandlers()
      if (statusPath && statusIdentity) runtime.removeStatus(statusPath, statusIdentity)
      // Identity-checked, so a second frizz that has since taken the machine address keeps its own
      // record and only the process that actually published this one retires it.
      if (statusPath && statusIdentity) {
        try { runtime.removeStatus(serverAddressPathForStateDir(dirname(statusPath)), statusIdentity) } catch {}
      }
      // The launching project's serving claim, once its storage has closed: it is the one tenant the
      // map never deactivates. A failure here must not keep the launch lease below from releasing.
      try {
        releaseServing(project.id)
      } catch (error) {
        frizzLog.warn("server", `could not record that ${project.name} closed: ${error instanceof Error ? error.message : error}`)
      }
      // Ownership is always the final resource. A thrown status cleanup leaves this exact fence live.
      delegatedLaunch?.release()
      ownedLaunch?.release()
      finalized = true
    })()
    finalization = attempt
    void attempt.catch(() => {
      if (finalization === attempt) finalization = null
    })
    return attempt
  }

  const attachSafety = (
    barrier: ShutdownBarrier,
    contextSafety = upstreamContextFence?.whenSafe() ?? Promise.resolve(),
  ): Promise<void> => {
    const safety = Promise.all([barrier.whenDrained(), contextSafety]).then(() => finalizeOwnership())
    activeSafety = safety
    void safety.catch(() => undefined)
    return safety
  }

  const beginClose = (): Promise<void> => {
    if (closing) return closing
    const safety = attachSafety(lifecycle)
    closing = lifecycle.close().then(() => safety)
    return closing
  }

  const shutdownFence: ServerShutdownFence = {
    get ownershipRetained() {
      return !finalized
    },
    whenSafe() {
      if (finalized) return Promise.resolve()
      return activeSafety ?? Promise.reject(new Error("Frizz server shutdown has not started"))
    },
    recover() {
      if (finalized) return Promise.resolve()
      if (recovery) return recovery
      accepting = false
      lifecycle = createLifecycleBarrier()
      const contextSafety = upstreamContextFence?.recover() ?? Promise.resolve()
      const safety = attachSafety(lifecycle, contextSafety)
      const attempt = lifecycle.close().then(() => safety)
      recovery = attempt
      void attempt.catch(() => {
        if (recovery === attempt) recovery = null
      })
      return attempt
    },
  }

  const cleanup = createShutdownSignalHandler({
    close: beginClose,
    exit: (code) => process.exit(code),
    error: (line) => console.error(line),
  })

  // What each phase of this boot cost, for the one line that says so once the port is listening.
  const bootStartedAt = performance.now()
  const phaseTimings: Array<[ServerStartupPhase, number]> = []
  const phase = async <T>(
    name: ServerStartupPhase,
    operation: () => T | Promise<T>,
    commit?: (value: T) => void,
  ): Promise<T> => {
    startupPhase = name
    bootProgress(name)
    const startedAt = performance.now()
    const value = await operation()
    phaseTimings.push([name, performance.now() - startedAt])
    // Publish a newly-created resource to the rollback ledger before an injected post-phase failure.
    commit?.(value)
    await runtime.afterPhase?.(name)
    return value
  }
  // WHICH SERVER THIS IS, in the log, from the server itself. A run log belongs to the launcher, which
  // outlives every server it starts: one on the maintainer's machine opened with `Frizz launcher
  // 0.13.15 starting` and then served 0.15.46, 0.15.47 and 0.15.48 without naming any of them, so
  // "which version was this" could not be answered from the file. The launcher says what it started
  // only from the build that learned to; this line is written whichever launcher is running.
  frizzLog.info("server", describeServerStart(process.env, opts.dev === true))

  try {
    // The launch lease above fences the folder this server runs on against another launch; the claim
    // fences the PROJECT against another server that has it open as one of many, which is refused here
    // as a boot failure that names that server.
    await phase("launch ownership", () => claimServing(project, true))
    const webRoot = resolve(import.meta.dirname, "..", "..", "web")
    const distDir = opts.webDistDir ? resolve(opts.webDistDir) : join(webRoot, "dist")
    // The executables every backend below will run. First boot on a machine downloads the pins (a few
    // hundred MB, once per pin), and the launcher's readout follows it through bootProgress; after
    // that the phase is a marker read. An explicit executable skips it; a failure falls back to PATH
    // with a warning rather than refusing to boot (runtimes.ts). A backend this machine is signed out
    // of fetches nothing here, and its pin waits for its first thread: shouldDeferRuntimes says which,
    // and why Claude Code waits less readily than Codex.
    //
    // The restart page draws this phase as a checklist with a progress bar per download, so the boot
    // reports each backend's state as numbers too (bootProgress.detail), and it offers "Open Frizz
    // now": a request the launcher leaves in the state dir, which stops this phase waiting on a
    // download that then finishes in the background (runtimes.ts, openNow).
    runtimes = await phase("runtimes", async () => {
      const defer = await shouldDeferRuntimes()
      const pins = { claude: CLAUDE_CODE_VERSION, codex: CODEX_VERSION }
      const explicit = { claude: opts.claudeBin ?? process.env.FRIZZ_CLAUDE_BIN, codex: opts.codexBin ?? process.env.FRIZZ_CODEX_BIN }
      bootProgress.detail({
        openNow: true,
        runtimes: Object.fromEntries((["claude", "codex"] as const)
          .filter((backend) => !defer[backend] && !explicit[backend])
          .map((backend) => [backend, { label: pins[backend], state: "checking" as const }])),
      })
      const openNow = watchBootOpenNow(project.stateDir, process.pid)
      try {
        const resolved = await runtime.resolveRuntimes({
          claudeBin: opts.claudeBin,
          codexBin: opts.codexBin,
          defer,
          openNow: openNow.requested,
          log: (level, message) => frizzLog[level]("server", message),
          onProgress: (backend, message) => bootProgress(`runtimes: ${backend} ${message}`),
          onDownload: ({ backend, label, state, received, total, bytesPerSecond, stalledForMs, resumedFrom }) =>
            bootProgress.detail({ runtimes: { [backend]: { label, state, received, total, bytesPerSecond, stalledForMs, resumedFrom } } }),
        })
        bootProgress.detail({ runtimes: Object.fromEntries((["claude", "codex"] as const).map((backend) => [backend, bootRuntimeOf(resolved[backend])])) })
        return resolved
      } finally {
        openNow.stop()
      }
    })
    for (const backend of ["claude", "codex"] as const) frizzLog.info("server", `runtimes: ${describeRuntime(backend, runtimes[backend])}`)
    // A provisioned Claude Code must not update itself out from under the pin. Every worker, and every
    // `claude auth status` / `claude auth login` Frizz runs, inherits the server's environment.
    if (runtimes.claude.source === "provisioned" || runtimes.claude.source === "deferred") process.env.DISABLE_AUTOUPDATER = "1"
    // Only a Claude Code Frizz provisioned floats: an explicit executable, PATH and a stand-in are the
    // operator's or the test's, and a runtime waiting for its first thread starts on the bundled build.
    if (runtimes.claude.source === "provisioned" && runtimeVersionDir(runtimes.claude.bin) && claudeFloatEnabled()) {
      claudeFloat = createClaudeFloat({
        root: runtimesRoot(),
        // The same registry the pins come from: a mirror, or a verification's own (FRIZZ_RUNTIMES_REGISTRY).
        registry: process.env[RUNTIMES_REGISTRY_ENV] || undefined,
        current: () => runtimes!.claude,
        adopt: (next) => {
          runtimes = { ...runtimes!, claude: next }
          // Read the new build's catalogue now, so the picker names its editions without waiting for
          // a browser to ask, and every board re-derives its model upgrades when it lands.
          void readClaudeModels({ claudeBin: next.bin, cwd: project.dir, log: (message) => frizzLog.warn("server", message) })
        },
        log: (level, message) => frizzLog[level]("server", message),
      })
      claudeFloat.start()
    }
    // Committed through the ledger callback, like the context below: an injected failure right after
    // this phase throws before the assignment would run, and the rollback must still find the handle.
    frizzDb = await phase("database", () => runtime.openDatabase({ stateDir: project.stateDir }), (value) => { frizzDb = value })
    ctx = await phase(
      "context",
      () => runtime.createContext({
        // A getter, read at each use: the Claude Code a server runs can move while it serves (claude-float.ts).
        get claudeBin() { return runtimes!.claude.bin },
        codexBin: runtimes!.codex.bin,
        codexVersion: runtimes!.codex.version === "unknown" ? undefined : runtimes!.codex.version,
        project,
        database: frizzDb!.db,
        serverLockPath: serverLockPathFor(project),
        activeTenants,
        teardownProject,
        openProject,
        launchProjectId: project.id,
        keepAwake,
        startup: {
          afterPhase: (p) => {
            bootProgress(`context: ${p}`)
            runtime.afterContextPhase?.(p)
          },
          cleanupTimeoutMs: opts.shutdownTimeoutMs ?? SERVER_SHUTDOWN_TIMEOUT_MS,
          cleanupDiagnostic: diagnostic,
          cleanupDeadline: runtime.shutdownDeadline,
        },
      }),
      (value) => { ctx = value },
    )
    tenants.adopt(project, ctx)
    // Recover the projects this machine already has state for. Without it a machine that has been
    // running Frizz for months reaches its first grid with ONE card, and the only way to fill it is
    // to visit every repository in a terminal — the chore one server per machine exists to end.
    try {
      const recovered = backfillRegistry()
      if (recovered > 0) frizzLog.info("server", `registry: recovered ${recovered} project(s) from existing state`)
    } catch (error) {
      frizzLog.warn("server", `registry backfill skipped: ${error instanceof Error ? error.message : error}`)
    }
    try {
      ensureHomeProject()
    } catch (error) {
      frizzLog.warn("server", `home project setup skipped: ${error instanceof Error ? error.message : error}`)
    }

    // Resolve GitHub detection in the background. The original promise is retained and drained on
    // rollback so even an injected/hung initializer cannot outlive ownership silently.
    startupPhase = "GitHub initialization"
    githubInit = runtime.initGithub(ctx)
    void githubInit.catch(() => undefined)
    await runtime.afterPhase?.("GitHub initialization")

    const app = await phase("application", () => runtime.createApp(ctx!, appOptionsFor(ctx!)))
    appSocket = await phase(
      "application socket",
      () => runtime.createAppSocket(appSocketOptionsFor(ctx!)),
      (value) => { appSocket = value },
    )
    // Re-adopt with the surfaces attached. The early adopt registered the context so the map is never
    // missing the launching project; these did not exist yet at that point, and routing is closed
    // until `accepting` flips below, so nothing can observe the gap.
    tenants.adopt(project, ctx, { app, appSocket })
    await phase("board producer", () => ctx!.board.start())
    // The tailer's FIRST pass is the one boot step that can legitimately take minutes on a cold board
    // of thousands of threads. Report its position so a waiting launcher can tell "working" from
    // "wedged" instead of guessing with a stopwatch.
    await phase("tailer producer", () => ctx!.tailer.start((done, total) => {
      bootProgress(`tailer producer ${done}/${total}`)
      bootProgress.detail({ threads: { done, total } })
    }))
    if (process.env.FRIZZ_WAKERS_OFF !== "1") {
      await phase("wake scheduler", () => ctx!.scheduler.start())
    } else {
      await phase("wake scheduler", () => undefined)
    }

    statusPath = serverLockPathFor(ctx.project)
    startupPhase = "Vite"
    if (opts.dev) {
      try {
        const hmrPort = port + 39000 <= 65535 ? port + 39000 : port - 1000
        vite = await runtime.createVite({
          root: webRoot,
          server: { middlewareMode: true, hmr: { port: hmrPort } },
          appType: "custom",
        })
      } catch (error) {
        if (opts.requireDevWeb) throw error
        frizzLog.warn(
          "server",
          `vite dev middleware unavailable — serving API only: ${error instanceof Error ? error.message : error}`,
        )
      }
    }
    await runtime.afterPhase?.("Vite")

    /**
     * Route a `/_frizz/<slug>/…` request at the project that owns it, opening that project on first
     * use. This is the lazy activation §4 settles on: nothing is opened before something addresses it,
     * and the first request for a board pays the (now bounded) activation.
     *
     * In practice the background priming pass usually gets there first (tenant-prime.ts) — this stays
     * the path that opens a project registered since boot, and the one that guarantees a project is
     * open by the time its first request is answered rather than a beat later.
     *
     * Undefined for an unknown slug or a project that will not open — the caller falls through to the
     * launching project's app, which answers 404 rather than leaking another project's data.
     */
    const routeToTenant = async (
      url: string,
    ): Promise<{ surfaces: TenantSurfaces; url: string } | undefined> => {
      const split = splitTenantRequest(url, (segment) => findProjectBySegment(segment) !== undefined)
      if (!split) return undefined
      const entry = findProjectBySegment(split.slug)
      if (!entry) return undefined
      const existing = tenants.appFor(entry.id)
      // The open app is only the answer while it was built at the path the registry NOW records: a
      // renamed checkout is re-registered at its new path by the next `frizz` run or grid add, and the
      // tenant that opened at the old one has to be reopened there (tenants.activate does that). The
      // launching project is exempt — its context is owned by the boot phases, not the map, and it is
      // the one directory this process is standing in.
      if (existing && (entry.id === project.id || tenants.get(entry.id)?.project.dir === entry.path)) {
        return { surfaces: existing, url: split.rest }
      }
      if (!(await tenants.activate(projectFromRegistryEntry(entry)))) return undefined
      const built = tenants.appFor(entry.id)
      return built ? { surfaces: built, url: split.rest } : undefined
    }

    if (!opts.dev) staticHold = holdStaticCompression()
    accepting = true
    httpServer = await phase("HTTP server", () => runtime.createHttpServer(answerThrows((req, res) => {
      if (!accepting) {
        res.writeHead(503, { connection: "close" })
        res.end("server shutting down")
        return
      }
      const url = req.url ?? "/"
      // A share link (share-links.ts): one file for whoever holds the token, with no session. Answered
      // before the `/_frizz` gate and every project's app, from the one list the whole machine keeps.
      const shareToken = shareTokenOf(url)
      if (shareToken !== undefined) {
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405, { allow: "GET, HEAD" })
          res.end()
          return
        }
        serveShare(req, res, shareToken, {
          shares: fileShareDirectory(sharesPathForStateDir(project.stateDir)),
          projectDirs: () => remoteProjectDirs(project.dir),
          audit: ctx!.audit,
        })
        return
      }
      if (isApiUrl(url)) {
        // Validate local Host/Origin/Sec-Fetch BEFORE registeredTenantHealth or routeToTenant so cross-site
        // requests cannot bypass app.ts's origin check on `/_frizz/<slug>/health` or force lazy tenant activation.
        const reqPath = (url.split("?", 1)[0] ?? "")
        const method = req.method ?? "GET"
        const suffixPath = reqPath.replace(/^\/_frizz(?:\/[^/]+)?(?=\/(?:health|control\/|rpc\/))/u, "/_frizz")
        const allowMissingOrigin = req.headers.origin === undefined && missingOriginAllowed({
          method,
          path: suffixPath,
          fetchSite: firstValue(req.headers["sec-fetch-site"]),
          fetchMode: firstValue(req.headers["sec-fetch-mode"]),
          fetchDest: firstValue(req.headers["sec-fetch-dest"]),
          vouched: req.headers[VOUCHED_HEADER] !== undefined,
          rpcCall: req.headers[RPC_CALL_HEADER] !== undefined,
          pageKey: pageKeyHolds(ctx!.project.stateDir, url.slice(reqPath.length)),
        })
        if (!isTrustedLocalHttpRequest(req.headers, port, allowMissingOrigin)) {
          refuseOrigin(req, res)
          return
        }
        // Before routeToTenant, because routing there is what would open the project. A launcher
        // deciding whether to join this server must not pay — or time out on — an activation.
        const registered = registeredTenantHealth(
          req.method ?? "GET",
          url,
          ctx!.bootId,
          (segment) => findProjectBySegment(segment),
          (projectId) => tenants.get(projectId) !== undefined,
        )
        // It names a project's directory, and only the launcher's probe needs it. A remote caller goes on
        // to the app, whose gate refuses it.
        if (registered && !isRemoteCaller(firstValue(req.headers[CALLER_HEADER]))) {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify(registered))
          return
        }
        const controller = new AbortController()
        requestControllers.add(controller)
        let task!: Promise<void>
        // The tenant's own app sees its ordinary routes: the `<slug>` segment is stripped, so nothing
        // downstream needs to know it was ever addressed by one.
        task = routeToTenant(url)
          .then((routed) => {
            if (routed) req.url = routed.url
            return pipeToApp(routed?.surfaces.app ?? app, req, res, port, controller)
          })
          .catch(() => {
            if (!res.headersSent) res.writeHead(controller.signal.aborted ? 503 : 500)
            res.end()
          })
          .finally(() => {
            requestControllers.delete(controller)
            requestTasks.delete(task)
          })
        requestTasks.add(task)
        return
      }
      // A page for a project that does not exist goes to the picker, which is both the answer to
      // "which projects are there" and the way to open one. Only redirect on same-origin / direct
      // navigations so cross-site no-cors fetches cannot probe 302 vs 200 to enumerate private slugs.
      const fetchMode = firstValue(req.headers["sec-fetch-mode"])
      const fetchSite = firstValue(req.headers["sec-fetch-site"])
      const isDirectOrSameOriginNav = (!fetchMode || fetchMode === "navigate")
        && (!fetchSite || fetchSite === "none" || fetchSite === "same-origin")
      const missing = isDirectOrSameOriginNav
        ? unknownProjectPage(url.split("?")[0] ?? "", (slug) => findProjectBySegment(slug) !== undefined)
        : undefined
      if (missing !== undefined) {
        res.writeHead(302, { location: `/?unknown=${encodeURIComponent(missing)}` })
        res.end()
        return
      }
      const offerDropped = foreignAddOffer(url, firstValue(req.headers["sec-fetch-site"]))
      if (offerDropped !== undefined) {
        res.writeHead(302, { location: offerDropped, "cache-control": "no-store" })
        res.end()
        return
      }
      if (vite) {
        // Vite's dev middleware serves `/@fs/` and opens an editor on request, which is more than reading
        // the board and answering. Full control can do that anyway.
        if (callerAccess(firstValue(req.headers[CALLER_HEADER])) === "read-and-answer") {
          res.writeHead(403, { "content-type": "text/plain; charset=UTF-8", ...DOCUMENT_ISOLATION_HEADERS })
          res.end(remoteRefusedMessage())
          return
        }
        // Its editor route opens whatever file the URL names in the operator's editor, on a plain GET, and
        // Vite's own host check cannot tell who asked: the launcher hands it every request as loopback.
        // So it asks what the `/_frizz` gate asks of a request with no Origin, the browser's word that the
        // page asking is this board (never a vouched plain-HTTP stamp).
        if (isViteEditorRequest(url) && (firstValue(req.headers["sec-fetch-site"]) !== "same-origin" || req.headers[VOUCHED_HEADER] !== undefined)) {
          res.writeHead(403, { "content-type": "text/plain; charset=UTF-8", ...DOCUMENT_ISOLATION_HEADERS })
          res.end("Forbidden")
          return
        }
        vite.middlewares(req, res, () => {
          try {
            const parked = url.split("?")[0] === `/${PARKED_PAGE}`
            const html = readFileSync(join(webRoot, parked ? PARKED_PAGE : "index.html"), "utf8")
            void vite!.transformIndexHtml(url, html).then(
              (out) => {
                if (!res.headersSent) {
                  res.writeHead(200, { "content-type": "text/html", ...(parked ? PARKED_PAGE_HEADERS : DOCUMENT_ISOLATION_HEADERS) })
                  res.end(out)
                }
              },
              () => {
                if (!res.headersSent) {
                  res.writeHead(500, { "content-type": "text/plain; charset=UTF-8" })
                  res.end("failed to render page")
                }
              },
            )
          } catch {
            res.writeHead(404)
            res.end("web not built")
          }
        })
        return
      }
      if (existsSync(distDir)) {
        serveStatic(distDir, req, res)
        return
      }
      res.writeHead(503)
      res.end("web assets unavailable (dev vite failed to load, no dist build)")
    })), (value) => { httpServer = value })
    httpServer.keepAliveTimeout = 5000
    httpServer.headersTimeout = 10000
    httpServer.on("upgrade", dropOnThrow((req, socket, head) => {
      if (!accepting) {
        socket.destroy()
        return
      }
      if (!isTrustedLocalWebSocketRequest(req, port)) {
        socket.destroy()
        return
      }
      // A `/_frizz/<slug>/ws` upgrade has to reach THAT project's socket, so this resolves the tenant
      // exactly as the request path does — asynchronously, because the project may not be open yet.
      // The socket simply waits; there is nothing to answer with until we know whose feed it wants.
      void routeToTenant(req.url ?? "/")
        .then((routed) => {
          const surfaces = routed?.surfaces
          if (routed) req.url = routed.url
          const ws = surfaces?.appSocket ?? appSocket!
          if (ws.handleUpgrade(req, socket, head)) return
          socket.destroy()
        })
        .catch(() => socket.destroy())
    }))

    await phase("HTTP listen", () => new Promise<void>((resolveListen, rejectListen) => {
      const server = httpServer!
      const onError = (error: Error) => rejectListen(error)
      server.once("error", onError)
      server.listen(port, "127.0.0.1", () => {
        server.off("error", onError)
        resolveListen()
      })
    }))

    const processGeneration = runtime.currentProcessGeneration()
    statusIdentity = {
      pid: processGeneration.pid,
      processStart: processGeneration.processStart,
      publisherToken: ctx.bootId,
      ownerToken: effectiveOwnerToken,
    }
    await phase("status publication", () => {
      const status = {
        ...statusIdentity!,
        projectId: project.id,
        projectDir: project.dir,
        port,
        bootId: ctx!.bootId,
      }
      runtime.writeStatus(statusPath!, status)
      // …and the SAME record at the machine's one fixed address. A worker's frizz MCP server re-reads
      // this on every call, so an "Update & Restart" — which moves the port, and may even move which
      // project is the launcher — reaches every live detached worker without any of them restarting.
      //
      // CLAIMED ONLY IF NOBODY LIVE HOLDS IT. One machine runs one frizz, but "one" is an intent, not
      // an invariant: a second server really can boot (a stray `frizz` in another repo, a supervised
      // child racing its parent). Overwriting a live holder's record is the half that bites — the
      // removal is already identity-checked, so the intruder's own clean exit then RETIRES the address
      // out from under a server that is still serving, and every live worker loses the one path that
      // was supposed to survive a restart. Observed exactly once, 2026-08-08 16:45→16:51: the file was
      // present, then gone, while its publisher on port 50020 was still listening.
      //
      // Degrading is survivable (the shim then scans project locks and finds the live one), but the
      // point of this file is to be the ANSWER, so a live holder keeps it.
      try {
        // Derived from THIS project's state dir, never from homedir(): a test or a sandbox stack must
        // publish inside its own sandbox, not over the real machine's address. See frizz-paths.ts.
        const addressPath = serverAddressPathForStateDir(ctx!.project.stateDir)
        const held = readServerAddressHolder(addressPath)
        if (held && held.pid !== status.pid && pidIsAlive(held.pid)) {
          frizzLog.warn(
            "server",
            `machine server address is held by a live frizz (pid ${held.pid}, port ${held.port}); leaving it — this server is reachable at its project lock`,
          )
        } else {
          runtime.writeStatus(addressPath, status)
        }
      } catch (error) {
        frizzLog.warn("server", `could not publish the machine server address: ${error instanceof Error ? error.message : error}`)
      }
    })
    // The launcher owns what the operator sees; this is the control plane's PRIVATE port behind the
    // supervisor proxy, and printing it beside the real one left two addresses on screen with no way
    // to tell which to open. It belongs in the log.
    frizzLog.info(
      "server",
      `control plane listening on 127.0.0.1:${port} (${opts.dev ? "dev" : "prod"}) — project ${ctx.project.name}`,
    )
    frizzLog.info("server", describeBootTimings(performance.now() - bootStartedAt, phaseTimings))

    startupPhase = "signal handlers"
    if (!opts.requestOwnerStop) {
      ownerStopHandler = cleanup
      if (ownerStopPending) cleanup()
    }
    if (opts.installSignalHandlers !== false) {
      process.on("SIGINT", cleanup)
      process.on("SIGTERM", cleanup)
      removeSignalHandlers = () => {
        process.off("SIGINT", cleanup)
        process.off("SIGTERM", cleanup)
        removeSignalHandlers = () => {}
      }
    }
    await runtime.afterPhase?.("signal handlers")
    // The port is listening and /health answers: the launcher no longer needs the progress signal.
    bootProgress.done()

    // Start background q11 static compression only after the supervisor's stability window has passed:
    // a ~2 s brotli q11 job on libuv's thread pool holds `process.exit()` open long enough to defeat
    // `STABLE_UPDATE_STABILIZE_MS` if a newly updated server crashes right after `frizz-ready`.
    if (!opts.dev && accepting) {
      staticWarmTimer = setTimeout(() => {
        staticWarmTimer = null
        staticHold?.release()
        staticHold = null
        if (accepting) warmStaticCompression(distDir)
      }, STABLE_UPDATE_STABILIZE_MS + 500)
      staticWarmTimer.unref()
    }

    // From here on, a change to the project list reaches every tab on every open project's stream —
    // the tab that made it is the only one that would otherwise re-read the list.
    stopProjectAnnouncements = announceProjectListChanges({
      registryPath: registryPath(),
      buses: () => tenants.active().map((open) => open.ctx.bus),
      opened: projectOpened,
    })

    // …and now open the OTHER registered projects, in the background, so the rail can badge every
    // square with its queue size instead of only the ones the operator has clicked into. Deliberately
    // after bootProgress.done(): this must never be something a launcher waits on. See tenant-prime.ts
    // for why opening them all is affordable, and for the serialization.
    if (process.env.FRIZZ_TENANT_PRIME_OFF !== "1") {
      tenantPrime = startTenantPrime({
        list: () => listProjects(),
        isOpen: (projectId) => tenants.get(projectId) !== undefined,
        toProject: (entry) => projectFromRegistryEntry(entry),
        activate: (candidate) => tenants.activate(candidate),
        servedElsewhere: (candidate) => projectServedElsewhere(candidate.stateDir, candidate.id),
      })
    }
    transcriptWarm = startTranscriptWarm({
      after: tenantPrime?.done,
      open: () => tenants.active().map(({ project: open, ctx: { board, storage, backendFor } }) => ({
        board,
        warm: (slug) => warmTranscriptFold(open, storage, slug, backendFor),
      })),
    })

    return { httpServer, ctx, port, close: beginClose, shutdownFence }
  } catch (startupError) {
    accepting = false
    cancelStaticWarm()
    bootProgress.done()
    let cleanupError: unknown
    let reportedStartupError = startupError
    if (startupError instanceof ContextStartupError) {
      upstreamContextFence = startupError.fence
      for (const event of startupError.diagnostics) {
        if (!diagnostics.includes(event)) diagnostics.push(event)
      }
      reportedStartupError = startupError.startupError
      cleanupError = startupError.cleanupError
      // The context already exhausted its bounded rollback. Drain the outer ledger without awaiting
      // its unbounded context fence; attachSafety releases ownership automatically if that fence later
      // proves safe, while the structured startup error returns promptly now.
      attachSafety(lifecycle)
      try {
        await lifecycle.close()
      } catch (error) {
        cleanupError = new AggregateError([startupError.cleanupError, error], "context and server rollback both failed")
      }
    } else {
      try {
        await beginClose()
      } catch (error) {
        cleanupError = error
      }
    }
    throw new ServerStartupError({
      phase: startupPhase,
      startupError: reportedStartupError,
      cleanupError,
      diagnostics,
      fence: shutdownFence,
    })
  }
}
