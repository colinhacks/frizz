// The durable launcher owns the browser-facing port.  A disposable Frizz control-plane child binds
// only a private loopback port, which means a browser can still ask the owner to recover it after a
// crash.  This intentionally contains no source-watch logic: stable and legacy launchers can share it.
import { request as requestHttp, createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { connect } from "node:net"
import { homedir } from "node:os"
import { pipeline } from "node:stream"
import {
  AccessStore,
  describeDevice,
  liveSessions,
  secretsMatch,
  type AccessCode,
  type AccessRefusal,
  type SessionDirectory,
  type SessionRecord,
} from "./access-codes.ts"
import {
  allowedLocalCorsOrigin,
  authoritySendsFetchMetadata,
  bindHostIsExposed,
  FORWARDED_HEADERS,
  DOCUMENT_ISOLATION_HEADERS,
  isDocumentNavigation,
  isTrustedLocalHttpRequest,
  LOOPBACK_BIND_HOST,
  missingOriginAllowed,
  parseLocalHost,
  safeSameOriginTarget,
  unlistedHostName,
  rejectWebSocketUpgrade,
  VOUCHED_HEADER,
  type LocalAuthorityPolicy,
} from "./local-origin.ts"
import {
  ATTACHMENT_BAD_PAYLOAD,
  ATTACHMENT_MAX_BODY_BYTES,
  attachmentAnswer,
  attachmentRequestBody,
  intakeAttachment,
  type AttachmentRoute,
} from "./attachment-intake.ts"
import { projectStateDir } from "./frizz-paths.ts"
import { localImageEtag, localImageHeaders, localImageNotModified, localImageStream } from "./local-image.ts"
import { resolveLocalImageRequest } from "./local-image-renditions.ts"
import { etagMatches, RPC_CACHE_CONTROL, rpcEtag } from "./compression.ts"
import { findProjectBySegment } from "./project-registry.ts"
import { recoveryPage, refuseOrigin, signedOutPage, unauthorizedPage, unlistedHostPage } from "./supervisor-pages.ts"
import { shareTokenOf } from "./share-route.ts"
import type { BootView } from "./boot-view.ts"
import { CALLER_HEADER, encodeCallerStamp, recordAudit, requestOriginFrom, withRequestOrigin, type AuditAction, type AuditLog, type CallerVia } from "./audit.ts"
import { REMOTE_REFUSED_CODE, remoteHostLabel, remoteRefusedMessage } from "./remote-refusal.ts"
import { refuseTransforms } from "./no-transform.ts"
import { answerThrows, dropOnThrow } from "./raw-listener.ts"
import { zoneClaimLabel } from "@frizz/shared/claim"
import { type RelayAccess } from "@frizz/shared/relay-protocol"
import { FRIZZ_ROUTE_PREFIX, frizzRoute, RPC_CALL_HEADER } from "@frizz/shared/routes"

export const SUPERVISOR_CONTROL_PREFIX = "/_frizz/control"
export const SUPERVISOR_RESTART_PATH = `${SUPERVISOR_CONTROL_PREFIX}/restart`
export const SUPERVISOR_UPDATE_RESTART_PATH = `${SUPERVISOR_CONTROL_PREFIX}/update-restart`
export const SUPERVISOR_STATUS_PATH = `${SUPERVISOR_CONTROL_PREFIX}/status`
/** Ask the launcher to look for a newer version now, rather than at its next scheduled check. */
export const SUPERVISOR_CHECK_UPDATE_PATH = `${SUPERVISOR_CONTROL_PREFIX}/check-update`
/** Ask a boot that is waiting on a runtime download to open without it ("Open Frizz now"). */
export const SUPERVISOR_OPEN_NOW_PATH = `${SUPERVISOR_CONTROL_PREFIX}/open-now`
export const SUPERVISOR_ACCESS_CODE_PATH = `${SUPERVISOR_CONTROL_PREFIX}/access-code`
/** List the devices holding a session, and sign one (or all) of them out. */
export const SUPERVISOR_SESSIONS_PATH = `${SUPERVISOR_CONTROL_PREFIX}/sessions`
/**
 * Sign out the device making the request, and only that one. Reachable from the tunnel, unlike
 * SUPERVISOR_SESSIONS_PATH: see handleControl for why this one is safe to expose.
 */
export const SUPERVISOR_SIGN_OUT_PATH = `${SUPERVISOR_CONTROL_PREFIX}/sign-out`
export const SUPERVISOR_CONTROL_PROTOCOL = 1
/**
 * How long an update click waits on `alreadyCurrent` before it is accepted anyway. The registry
 * launcher's answer is an `npm view` that can run for minutes against a slow registry, and the 202 used
 * to be immediate: a click held that long can be dropped by a tunnel and shown as failed while the
 * update still starts behind it (pullfrog on #154).
 */
export const ALREADY_CURRENT_TIMEOUT_MS = 5_000

/**
 * What POST SUPERVISOR_SIGN_OUT_PATH answers.
 *
 * - `signed-out`: this device's session record is marked, and its cookie is cleared.
 * - `no-remote-session`: the request carried no session to end — the operator's own tab on loopback,
 *   a board with no public origin, or a cookie that was already dead. Nothing was changed.
 */
export type SignOutThisDeviceResult =
  | { protocol: 1; result: "signed-out"; id: string }
  | { protocol: 1; result: "no-remote-session" }

export type RestartControlState = "ready" | "restarting" | "failed"

export interface RestartResult {
  // A durable update must acknowledge before it begins draining/re-execing the process which owns
  // the response socket.  "restarting" is therefore an accepted action, not a failed request.
  state: "ready" | "restarting" | "failed"
  message?: string
}

export interface RestartSupervisorProxyOptions {
  /** Public Frizz port held for the supervisor's whole lifetime. */
  port: number
  /** Bind address for the public port. Defaults to loopback; `--host` moves it onto the network. */
  host?: string
  /** DNS names a browser may use as this server's authority once `host` is not loopback. */
  allowedHosts?: readonly string[]
  /** Serialized origin of a reverse proxy fronting this port (`--public-origin`), if the operator named one. */
  publicOrigin?: string
  /** How the person runs the launcher, for the signed-out page: `npx frizz`, `frizz` or `frizz-dev`. */
  command?: string
  /**
   * Shared secret every request arriving AS `publicOrigin` must carry. Loopback is never gated.
   *
  /** Fired when an access code is redeemed, so a launcher can repaint a now-spent QR. */
  onCodeConsumed?: () => void
  /** A new device just signed in: what it calls itself, and how many now hold a session. */
  onDeviceSignedIn?: (device: { label: string; devices: number }) => void
  /**
   * A device was signed out, or every device when `label` is null, and how many still hold a session.
   * Without it the launcher's readout announced each sign-in and never the sign-out that ended it.
   */
  onDeviceSignedOut?: (device: { label: string | null; devices: number }) => void
  /**
   * Persisted HMAC key for sessions. Without one, every restart signs out every device — which made a
   * nominally year-long cookie (30 days since 2026-10-08) last only until the next artifact update.
   */
  sessionKey?: Buffer
  /**
   * Write and return a replacement for `sessionKey`, for "sign every device out". Without one the new
   * key lives in memory only and the next start revives every session it was meant to end.
   */
  rotateSessionKey?: () => Buffer
  /**
   * Where sign-outs are remembered. Supply a PERSISTED one, or a signed-out device comes back on the
   * next restart — and a board restarts on every artifact update and every ordinary ctrl-C.
   */
  sessionDirectory?: SessionDirectory
  /** Where a remote caller's refusals here are written, beside the application server's own. */
  audit?: AuditLog
  /** Test seam for the attachment intake: the home whose registry names the projects. */
  registryHome?: string
  /** Test seam: where `/local-image`'s shrunken copies are kept (local-image-renditions.ts), instead of the cache root. */
  pictureRenditionDir?: string
  /** The current disposable child. Undefined means it is starting, stopped, or failed. */
  childPort: () => number | undefined
  /**
   * Whether the child answers share links (`/s/<token>`, share-links.ts), as its ready message said:
   * undefined until a child has said anything, false for a server from before them. Absent, never.
   */
  childServesShares?: () => boolean | undefined
  /** Must coalesce work itself or return the same in-flight promise for repeat requests. */
  restart: () => Promise<RestartResult>
  /** Build/validate/promote a new immutable artifact, then restart the child. Omitted for legacy mode. */
  updateRestart?: () => Promise<RestartResult>
  /**
   * Is a NEWER artifact actually available right now? Distinct from `updateRestart`, which only says
   * the verb is WIRED — a distinction the UI needs and could not previously make, so a fully current
   * production Frizz still advertised "Update Frizz" and reinstalled its own version on click.
   *
   * Must be a CHEAP cached read: this runs on every status poll, so it may never touch the network.
   * Omitting it means "assume available". frizz-dev supplies it from src/source-update.ts, which
   * compares the checkout with the running build off the status path.
   */
  updateAvailable?: () => boolean
  /**
   * Asked as an update is requested, before it is accepted: a FRESH look at whether there is anything
   * to install. Resolves to why there is not (the running build is already the newest), or undefined
   * to go ahead. `updateAvailable` is a cached read that can be seconds old, and frizz-dev's flips
   * while an agent's merge sits half-done in the checkout, so a tab can offer an update that is gone
   * by the click. Answering that here, as a 409 marked `current`, lets the page say "up to date"
   * instead of raising a failure card over a healthy Frizz (2026-12-02). A rejection, or no answer within
   * `alreadyCurrentTimeoutMs`, is treated as "go ahead": the update's own preparation still refuses, as
   * a failure, if there is nothing to do.
   */
  alreadyCurrent?: () => Promise<string | undefined>
  /** Defaults to ALREADY_CURRENT_TIMEOUT_MS; injectable for tests. */
  alreadyCurrentTimeoutMs?: number
  /**
   * The version of the RUNNING application server. A child-only update changes this while its
   * launcher remains alive, so stable launchers supply a getter, and frizz-dev one naming its build by
   * commit. Omitted by legacy supervisors, preserving their versionless status payload and UI.
   */
  version?: string | (() => string | undefined)
  /**
   * The stable launcher's own package version. This is diagnostic only: it neither gates the update
   * action nor participates in badge comparison, which are both application-server concerns.
   */
  launcherVersion?: string
  /**
   * The target APPLICATION SERVER version `updateAvailable` is reporting. Same contract as
   * `updateAvailable`: a cheap CACHED read, refreshed off the status path. Undefined while the
   * registry has not answered yet or nothing newer exists.
   */
  updateVersion?: () => string | undefined
  /**
   * A version this launcher installed, committed and then went back from because it kept stopping
   * (the supervisor's probation). The launcher no longer offers it, so without this the page would
   * say there is nothing newer to install. A cheap read of a value held in memory.
   */
  rejectedUpdate?: () => string | undefined
  /**
   * A newer version of the LAUNCHER package than the one running, once the launcher has seen one on
   * the registry. Nothing can install it into a running launcher: it is there so the page can say
   * that stopping Frizz and starting it again gets it. A cheap read of a cached value.
   */
  launcherUpdate?: () => string | undefined
  /**
   * The launcher runs from a global install (`npm i -g frizz`), where `npx frizz` does not replace the
   * bin the operator types, so the page tells them to reinstall it instead. Sent only when true.
   */
  launcherGlobalInstall?: boolean
  /**
   * The commands that replace this launcher with `launcherUpdate`, in order, as its own terminal names
   * them. The launcher says so because the page cannot know: it comes from the server, which updates
   * separately, so it may be newer than a launcher with no `restart`. Sent only beside `launcherUpdate`.
   */
  launcherUpdateCommands?: readonly string[]
  /**
   * Look for a newer version NOW: ask the registry (or read the checkout) instead of waiting for the
   * launcher's own schedule, which is half-hourly on the registry. Resolves once the cached answers that
   * `updateAvailable` and `updateVersion` read are refreshed. Must coalesce repeat requests itself. A
   * launcher that omits it answers 409, and its status sends no `checkUpdate`, so no page offers it.
   */
  checkForUpdate?: () => Promise<void>
  /** When the launcher last finished looking for a newer version (epoch ms). A cheap cached read. */
  updateCheckedAt?: () => number | undefined
  /**
   * Is this Frizz a DEVELOPMENT build — launched from a source checkout by `frizz-dev` (src/index.ts)
   * or `pnpm dev` (server/src/dev.ts), rather than the published `frizz` bin (src/production.ts)?
   *
   * It exists because the web client cannot answer this for itself. `import.meta.env.DEV` is a Vite
   * COMPILE-TIME constant, true only under `vite dev` middleware — and frizz-dev's ordinary route
   * builds an immutable artifact and serves the Vite PRODUCTION bundle, where it is statically
   * `false`. So every dev-only affordance gated on it was dead-code eliminated out of the build the
   * maintainer actually runs all day. The launcher is the only thing that truly knows, so it says so
   * here, on the status the client already polls.
   */
  dev?: boolean
  /**
   * An update reports its prepare phase as `progress` (kind "prepare") — the registry launcher's npm
   * install and the runtimes it downloads ahead of the restart — so the board keeps serving through it
   * and shows the progress on its update button instead of raising the restart overlay at the click.
   * Sent as `prepareProgress: true`; frizz-dev's source build reports nothing and keeps the overlay.
   */
  prepareProgress?: boolean
  /**
   * Status is intentionally available without a child, for a useful recovery UI.
   *
   * While an UPDATE is in flight this answer is reported as-is (see `status()` below), so a delegate
   * that wires `updateRestart` must itself say "restarting" from the moment it starts draining the
   * old child — the proxy cannot see that moment, only the promise around the whole action.
   */
  status?: () => { state: RestartControlState; message?: string; artifactDigest?: string; progress?: BootView }
  /**
   * "Open Frizz now": the boot in flight stops waiting on its runtime download. Omitted by a supervisor
   * that cannot ask its child, which then answers 409.
   */
  openNow?: () => { ok: boolean; message?: string }
  /** How this board is reached from outside, for a launch that joins it from another terminal. */
  remote?: () => RemoteLink | undefined
}

/** The public address a board is served at, and whether the connection that serves it is up. */
export interface RemoteLink {
  hostname: string
  /** Absent when this launcher does not hold the connection (a tunnel or a proxy of the operator's own). */
  connected?: boolean
  /** When `connected` last changed, in epoch milliseconds. */
  since?: number
  /** The relay gave the name to another key, so nothing retries. Absent while the connection is up or retrying. */
  gaveUp?: true
}

function responseJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" })
  res.end(JSON.stringify(value))
}

function proxyHeaders(
  req: IncomingMessage,
  childPort: number,
  callerStamp: string,
  vouchSameOrigin = false,
): Record<string, string | string[] | undefined> {
  const headers = { ...req.headers }
  // Who called, as judged HERE — the child cannot tell once Host and Origin are rewritten below. Any
  // copy the client sent is replaced, never forwarded, so a visitor cannot forge their own attribution.
  headers[CALLER_HEADER] = callerStamp
  // The child retains Frizz's strict local-origin policy. Translate public browser authority to the
  // private child authority; no external proxy authority is ever trusted.
  headers.host = `127.0.0.1:${childPort}`
  if (typeof headers.origin === "string") headers.origin = `http://127.0.0.1:${childPort}`
  // Whatever a fronting proxy claimed about the caller has already been judged here, and the child
  // refuses these outright — it has no --public-origin policy of its own and must not grow one, since
  // the rewrite above means it can no longer see who really called. Forwarding them 403s every request.
  for (const name of FORWARDED_HEADERS) delete headers[name]
  // The browser could not stamp this one (see RestartSupervisorProxy.vouchesSameOrigin), and the
  // proxy has already checked what the stamp would have proved. Supply it so the child's own
  // missing-Origin rules keep working instead of refusing the app's every read, and say it was
  // supplied, so the child can ask an RPC read for the board's own header too (local-origin.ts).
  delete headers[VOUCHED_HEADER]
  if (vouchSameOrigin) {
    headers["sec-fetch-site"] = "same-origin"
    headers[VOUCHED_HEADER] = "1"
  }
  delete headers.connection
  return headers
}

export const ACCESS_CODE_PARAM = "frizz_code"
/**
 * `__Host-` is the browser's promise that nothing but this exact origin set it: no parent domain, so a
 * page on another `*.frizz.sh` name cannot plant a cookie that shadows this one. It needs what the exchange
 * sets anyway: `Secure`, `Path=/`, no `Domain`. The name changed on 2026-11-05, so each device signs in once.
 */
const SESSION_COOKIE = "__Host-frizz_session"
/** Loopback spellings the token gate must never challenge — the operator's own tab on the box. */
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1"])

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined
  for (const pair of header.split(";")) {
    const eq = pair.indexOf("=")
    if (eq === -1) continue
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim()
  }
  return undefined
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value
  return first?.trim() || undefined
}

/** A peer on this machine: IPv4 loopback, IPv6 loopback, or IPv4 loopback mapped into IPv6. */
function isLoopbackAddress(address: string | null): boolean {
  if (!address) return false
  const v4 = address.startsWith("::ffff:") ? address.slice("::ffff:".length) : address
  return v4.startsWith("127.") || address === "::1"
}

function isControlRequest(req: IncomingMessage): boolean {
  const url = new URL(req.url ?? "/", "http://frizz.invalid")
  return url.pathname === SUPERVISOR_RESTART_PATH
    || url.pathname === SUPERVISOR_UPDATE_RESTART_PATH
    || url.pathname === SUPERVISOR_STATUS_PATH
    || url.pathname === SUPERVISOR_CHECK_UPDATE_PATH
    || url.pathname === SUPERVISOR_ACCESS_CODE_PATH
    || url.pathname === SUPERVISOR_SESSIONS_PATH
    || url.pathname === SUPERVISOR_SIGN_OUT_PATH
    || url.pathname === SUPERVISOR_OPEN_NOW_PATH
}

/** Who may sign in, and who stays signed in, is the machine's to say: a session is not presence on it. */
const MACHINE_ONLY_CONTROL_PATHS: ReadonlySet<string> = new Set([
  SUPERVISOR_ACCESS_CODE_PATH,
  SUPERVISOR_SESSIONS_PATH,
])

/** Running the launcher's own work on a remote say-so, which full control can do by other means anyway. */
const FULL_CONTROL_PATHS: ReadonlySet<string> = new Set([
  SUPERVISOR_RESTART_PATH,
  SUPERVISOR_UPDATE_RESTART_PATH,
  SUPERVISOR_OPEN_NOW_PATH,
])

// `/_frizz/local-image` AND `/_frizz/<project>/local-image` — the client builds it from `apiBase()`,
// which carries the project slug on every prefixed board. Matching only the unprefixed spelling meant
// a prefixed board's inline screenshots were answered with the recovery HTML during a restart while an
// unprefixed one's still rendered.
function isLocalImageRequest(req: IncomingMessage): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false
  const { pathname } = new URL(req.url ?? "/", "http://frizz.invalid")
  return LOCAL_IMAGE_PATH.test(pathname)
}
// Anchored on the reserved namespace, so only Frizz's own route matches — never some project file
// that happens to end in the same segment.
const LOCAL_IMAGE_PATH = new RegExp(`^${FRIZZ_ROUTE_PREFIX}(?:/[^/]+)?/local-image$`)

// `/_frizz/<project>/attach`, and its `/piece` and `/commit` (attachment-intake.ts), on the raw request target.
// The unprefixed spelling names the launching project, which only the child knows, so it stays the child's to
// answer.
const ATTACH_PATH = new RegExp(`^${FRIZZ_ROUTE_PREFIX}/([^/?#]+)/attach(?:/(piece|commit))?(?:\\?.*)?$`, "u")

/**
 * The whole of an upload's body, or null past `limit`. The rest of an oversized body is read and dropped, not
 * cut off: closing the socket mid-request loses the answer, and the prompt box would read a network failure.
 */
async function readCappedBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).byteLength
    if (size <= limit) chunks.push(chunk as Buffer)
  }
  return size <= limit ? Buffer.concat(chunks) : null
}

/**
 * Read a small JSON control body.
 *
 * Capped, because this endpoint is reachable before any session check and an unbounded read is a way
 * to spend the board's memory from outside it. A malformed body is `null` rather than a throw: the
 * caller answers 400 with something an operator can act on.
 */
/** The host a public origin names (its port included, as a request's Host header carries it), or none. */
function hostOf(origin: string | undefined): string | undefined {
  return origin ? new URL(origin).host : undefined
}

/** Where a request was headed, as a path on this origin, without the sign-in code it may carry. */
function targetWithoutCode(requested: URL): string {
  const url = new URL(requested)
  url.searchParams.delete(ACCESS_CODE_PARAM)
  return safeSameOriginTarget(`${url.pathname.replace(/^[/\\]+/, "/")}${url.search}${url.hash}`)
}

async function readJsonBody(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of req) {
      size += (chunk as Buffer).byteLength
      if (size > limit) return null
      chunks.push(chunk as Buffer)
    }
  } catch {
    return null
  }
  if (chunks.length === 0) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const remoteField = (remote: RemoteLink | undefined): { remote?: RemoteLink } => (remote ? { remote } : {})

export class RestartSupervisorProxy {
  private server: Server | null = null
  private restartInFlight: Promise<RestartResult> | null = null
  /** Which action `restartInFlight` is. An update's prepare phase leaves the child serving; a restart does not. */
  private transition: "restart" | "update" | null = null
  private state: RestartControlState = "ready"
  private message: string | undefined
  private readonly options: RestartSupervisorProxyOptions
  private readonly host: string
  /**
   * The authorities a browser may name for the PUBLIC port. This proxy is the whole boundary: it
   * rewrites Host/Origin to the child's private loopback authority, so the child's own strict gate
   * can never see (or reject) the real browser authority. Everything this class forwards has to be
   * judged here first.
   */
  private policy: LocalAuthorityPolicy
  /** The origin a tunnel or proxy serves this board at; undefined while loopback-only. Live: see setPublicOrigin. */
  private publicOrigin: string | undefined
  /** What a session through the relay listener may do; unset means full control. Live: see setRelayAccess. */
  private relayAccess: RelayAccess | undefined
  /**
   * Codes and sessions for the public origin, or null when no public origin is declared (loopback-only
   * boards are never gated, so there is nothing to store).
   */
  private readonly access: AccessStore
  /** Both halves of every live upgraded pair, so close() can actually finish. See close(). */
  private readonly upgradedSockets = new Set<import("node:stream").Duplex>()
  /** The relay's own listener, once asked for: see relayListener. */
  private relayServer: Server | null = null
  private relayPort: Promise<number> | null = null
  /** Every connection `relayServer` accepted. Being in here is what makes a request public. */
  private readonly relayedSockets = new WeakSet<object>()
  /**
   * What each session has open right now, by id: a way to end every socket and stream forwarded under it.
   * The gate runs once, when a request arrives, so without these a sign-out left an open board socket
   * working until it happened to drop. Signing out is the incident-response step; it has to mean now.
   */
  private readonly sessionHolds = new Map<string, Set<() => void>>()
  private sessionSweepTimer: NodeJS.Timeout | null = null

  constructor(options: RestartSupervisorProxyOptions) {
    this.options = options
    this.host = options.host ?? LOOPBACK_BIND_HOST
    this.publicOrigin = options.publicOrigin
    // Always built, even loopback-only: the origin can be set on a RUNNING board (the R pane), and a
    // store that outlives any one origin is what keeps a phone signed in across a rename.
    this.access = new AccessStore({
      onConsumed: () => options.onCodeConsumed?.(),
      ...(options.sessionKey ? { signingKey: options.sessionKey } : {}),
      ...(options.rotateSessionKey ? { rotateSigningKey: options.rotateSessionKey } : {}),
      ...(options.sessionDirectory ? { sessions: options.sessionDirectory } : {}),
      onSignedOut: (id) => {
        this.dropSessionHolds(id)
        options.onDeviceSignedOut?.({
          label: id === undefined ? null : (this.access.sessions.get(id)?.label ?? "unknown device"),
          devices: liveSessions(this.access.sessions).length,
        })
      },
    })
    this.access.setHost(hostOf(this.publicOrigin))
    this.policy = this.buildPolicy()
    // Periodically close long-lived WS/SSE streams whose 30-day session has naturally expired.
    this.sessionSweepTimer = setInterval(() => this.sweepExpiredSessionHolds(), 60_000)
    this.sessionSweepTimer.unref()
  }

  private sweepExpiredSessionHolds(): void {
    const now = Date.now()
    for (const id of [...this.sessionHolds.keys()]) {
      const rec = this.access.sessions.get(id)
      if (!rec || rec.revokedAt !== undefined || (rec.expiresAt !== undefined && now >= rec.expiresAt)) {
        this.dropSessionHolds(id)
      }
    }
  }

  /**
   * Sign out every device whose session was issued under `hostname`: what a board does when it claims that
   * name afresh, since someone else may have served it in between (AccessStore.revokeSessionsFor).
   */
  forgetSessionsFor(hostname: string): number {
    return this.access.revokeSessionsFor(hostname)
  }

  /** How many devices hold a live session. */
  signedInDevices(): number {
    return liveSessions(this.access.sessions).length
  }

  /** The devices holding a live session, newest first: what the R pane lists, one row each. */
  signedInDeviceList(): SessionRecord[] {
    return liveSessions(this.access.sessions)
  }

  /** Sign one device out, as `frizz --sign-out <id>` does. False when no live device has that id. */
  signOutDevice(id: string): boolean {
    return this.access.revokeSession(id)
  }

  /** Sign every device out, as `frizz --sign-out all` does: new key, every session and unused code gone. Returns how many. */
  signOutAllDevices(): number {
    return this.access.signOutAll()
  }

  /**
   * Change the public origin on a running board — what the R pane does when the operator picks or
   * clears a remote setup. What was open under the old origin is closed, so "Off" leaves nothing behind;
   * the next request is judged by the new one. A session verifies only under the host it was issued on
   * (AccessStore.setHost), so coming back to a name brings its devices back, and a new name starts with none.
   */
  setPublicOrigin(origin: string | undefined): void {
    if (origin !== this.publicOrigin) this.dropSessionHolds()
    this.publicOrigin = origin
    this.access.setHost(hostOf(origin))
    this.policy = this.buildPolicy()
  }

  /**
   * Change what a session through the relay listener may do. Only the launcher's R pane and its saved setup
   * call this, and no route, RPC or socket message reaches it. What such a session has open was judged when it
   * opened, so it closes, and the page reconnects under the new answer.
   */
  setRelayAccess(access: RelayAccess | undefined): void {
    if ((access ?? "full") !== (this.relayAccess ?? "full")) this.dropSessionHolds()
    this.relayAccess = access
  }

  private buildPolicy(): LocalAuthorityPolicy {
    return {
      exposed: bindHostIsExposed(this.host),
      allowedHosts: this.options.allowedHosts ?? [],
      ...(this.publicOrigin ? { publicOrigin: this.publicOrigin } : {}),
    }
  }

  /**
   * Mint a single-use code for this board, or null when no public origin is declared, or when the
   * relay gave the declared one to another key: a link there would open somebody else's board.
   *
   * Issuing does NOT invalidate codes already outstanding — pressing the key twice, or two people
   * asking at once, must not silently break the first QR somebody is still walking towards.
   */
  issueAccessCode(): AccessCode | null {
    return this.publicOrigin && !this.options.remote?.()?.gaveUp ? this.access.issue() : null
  }

  /** The full URL to show as a link or a QR. */
  accessUrl(code: string): string | null {
    const origin = this.publicOrigin
    return origin ? `${origin}/?${ACCESS_CODE_PARAM}=${encodeURIComponent(code)}` : null
  }

  async listen(): Promise<void> {
    if (this.server) return
    const server = createServer(answerThrows((req, res) => {
      refuseTransforms(res)
      this.handle(req, res)
    }))
    server.keepAliveTimeout = 5_000
    server.headersTimeout = 10_000
    server.on("upgrade", dropOnThrow((req, socket, head) => this.handleUpgrade(req, socket, head)))
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("error", rejectListen)
      server.listen(this.options.port, this.host, () => {
        server.off("error", rejectListen)
        resolveListen()
      })
    })
    this.server = server
  }

  /**
   * The relay agent's own way in: a second listener, on loopback, on a port the system picks. Every
   * request that comes through it is public, whatever it claims about itself.
   *
   * THE MAIN PORT JUDGES BY HOST, and that is sound only for something that has to route by Host to get
   * here: a tunnel's edge, or an operator's proxy. A relay frame writes its own headers, and the agent
   * forwards them from inside this process, so on the main port one forged `Host` read as the operator's
   * own tab, with no session asked for. Here nothing in a frame can change the answer, because the answer
   * comes from which socket the request arrived on. A local process that finds this port is only treated
   * as a stranger, which costs nothing.
   */
  relayListener(): Promise<number> {
    this.relayPort ??= new Promise<number>((resolveListen, rejectListen) => {
      const server = createServer(answerThrows((req, res) => {
        refuseTransforms(res)
        if (this.admitRelayed(req)) return this.handle(req, res)
        res.writeHead(403, { "content-type": "text/plain; charset=UTF-8" })
        res.end("Forbidden")
      }))
      server.keepAliveTimeout = 5_000
      server.headersTimeout = 10_000
      server.on("connection", (socket) => this.relayedSockets.add(socket))
      server.on("upgrade", dropOnThrow((req, socket, head) => {
        if (this.admitRelayed(req)) return this.handleUpgrade(req, socket, head)
        rejectWebSocketUpgrade(socket, 403, "Forbidden")
      }))
      server.once("error", rejectListen)
      server.listen(0, LOOPBACK_BIND_HOST, () => {
        server.off("error", rejectListen)
        this.relayServer = server
        resolveListen((server.address() as AddressInfo).port)
      })
    })
    return this.relayPort
  }

  /**
   * Fix a relayed request's Host to the public origin, or refuse it when there is none: the agent starts
   * before the origin is declared, and a board that declares no origin has nothing to serve a relay as.
   */
  private admitRelayed(req: IncomingMessage): boolean {
    if (!this.publicOrigin) return false
    req.headers.host = new URL(this.publicOrigin).host
    return true
  }

  /**
   * Is this request allowed to reach the child at all?
   *
   * Deliberately the WEAKER of the two gates: a missing Origin passes here and the child then applies
   * its own per-route rule for it (only /health, /control/stop and `Sec-Fetch-Site: same-origin` may
   * omit one). What this stops is the thing the child cannot: an Origin naming somebody ELSE being
   * laundered into a valid same-origin one by proxyHeaders below.
   */
  private authorityAccepted(req: IncomingMessage, allowMissingOrigin = true): boolean {
    return isTrustedLocalHttpRequest(req.headers, this.options.port, allowMissingOrigin, this.policy)
  }

  /**
   * Is this an Origin-less request that only LOOKS suspicious because the browser could not send
   * Fetch Metadata to a non-loopback authority? See authoritySendsFetchMetadata.
   *
   * Frizz's missing-Origin rules ask for `Sec-Fetch-Site: same-origin`, which Chrome never sends over
   * plain HTTP to a LAN address — so without this, `--host` serves the shell and then 403s every RPC
   * the app makes. Narrow on purpose: the Host must already be an authority this proxy accepts, there
   * must be no Origin at all (a present one still has to match, and is rejected above if it does not),
   * and loopback traffic is never touched, so the default posture keeps the real Sec-Fetch signal.
   *
   * The condition is `authoritySendsFetchMetadata`, not "is the bind address exposed", because those
   * two came apart with `--public-origin`: a tunnelled board stays on loopback yet is reached at a
   * name. An https proxy origin is potentially trustworthy, so the real signal survives and this
   * never fires for it; a plain-http one is in the same boat as a LAN address and needs the vouch.
   *
   * What this gives up, stated plainly: on an exposed board a cross-site GET carries no Origin and no
   * Fetch Metadata, so it looks like the app's own request. The response is still opaque to the caller
   * (no CORS), and every mutation is a POST, which a browser always stamps with an Origin and which is
   * therefore still refused. An RPC read is the one GET that also has to carry the board's own
   * RPC_CALL_HEADER (local-origin.ts sameOriginVouchHolds), because some reads start a process: until
   * 2026-11-30 an `<img>` on any page could start one on a LAN board.
   */
  private vouchesSameOrigin(req: IncomingMessage): boolean {
    if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) return false
    const host = parseLocalHost(req.headers.host, this.options.port, this.policy)
    return !!host && !authoritySendsFetchMetadata(host)
  }

  async close(): Promise<void> {
    if (this.sessionSweepTimer) {
      clearInterval(this.sessionSweepTimer)
      this.sessionSweepTimer = null
    }
    const servers = [this.server, this.relayServer].filter((server) => server !== null)
    this.server = null
    this.relayServer = null
    this.relayPort = null
    if (servers.length === 0) return
    const closed = servers.map((server) => new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => error ? rejectClose(error) : resolveClose())
      server.closeAllConnections()
    }))
    // An upgraded socket is DETACHED from the http server, so closeAllConnections() cannot see it
    // and server.close() waits on it forever. Frizz always has live WebSockets (the board socket and
    // every open terminal), so without this the proxy never finishes closing once a browser has
    // connected. Measured: close() hung indefinitely after a single forwarded upgrade.
    for (const socket of this.upgradedSockets) socket.destroy()
    this.upgradedSockets.clear()
    await Promise.all(closed)
  }

  private status(): { state: RestartControlState; message?: string; artifactDigest?: string; progress?: BootView; preparing?: boolean; prepareProgress?: boolean; updateRestart: boolean; updateAvailable?: boolean; version?: string; launcherVersion?: string; updateVersion?: string; rejectedUpdate?: string; launcherUpdate?: string; launcherGlobalInstall?: boolean; launcherUpdateCommands?: readonly string[]; checkUpdate?: boolean; updateCheckedAt?: number; dev?: boolean; attachBinary: true } {
    const delegated = this.options.status?.()
    const updateVersion = this.options.updateVersion?.()
    const rejectedUpdate = this.options.rejectedUpdate?.()
    const launcherUpdate = this.options.launcherUpdate?.()
    const updateCheckedAt = this.options.updateCheckedAt?.()
    const version = typeof this.options.version === "function" ? this.options.version() : this.options.version
    const owner = { state: this.state, ...(this.message ? { message: this.message } : {}) }
    // A RESTART drains the child the moment it is accepted, so the owner's acknowledged transition
    // is the truth from the first poll and the delegate's lingering "ready" must not leak through it.
    //
    // An UPDATE is different: it has a PREPARE phase — frizz-dev's source build, the registry
    // launcher's npm install — during which the old child is untouched and serving, and which can
    // run for minutes (a native module compiled from source on a slow box) or stall on a registry.
    // Reporting "restarting" through all of it put every open tab behind the blocking overlay for the
    // whole install (audit 2026-09-11, finding 6). So while an update is in flight the DELEGATE's
    // answer is reported: the owner delegate says "restarting" itself from the moment the drain
    // begins (see the option's doc), and its "ready" is stamped `preparing` — additive, absent
    // otherwise — so a client can say "installing" without treating the ack as already contradicted.
    // A proxy with no delegate has nothing truer to say and keeps reporting the acknowledged transition.
    const reported = this.transition === "update" && delegated
      ? { ...delegated, ...(delegated.state === "ready" ? { preparing: true } : {}) }
      : this.restartInFlight !== null || this.state === "failed"
        ? owner
        : delegated ?? owner
    return {
      ...(delegated ?? {}),
      ...reported,
      // Never infer this from the generic protocol: legacy/static supervisors can recover a child
      // but cannot build and promote the canonical Frizz artifact.
      updateRestart: typeof this.options.updateRestart === "function",
      // Sent ONLY when the launcher can actually answer it, so a launcher that cannot tell keeps
      // today's behaviour on its absence.
      ...(this.options.updateAvailable ? { updateAvailable: this.options.updateAvailable() === true } : {}),
      // The active SERVER version changes on a child-only update. Its absence keeps old monolithic
      // supervisors' status payload and versionless UI exactly as they were.
      ...(version ? { version } : {}),
      ...(this.options.launcherVersion ? { launcherVersion: this.options.launcherVersion } : {}),
      ...(updateVersion ? { updateVersion } : {}),
      // Sent only once it has happened, so every other launcher's payload stays as it was.
      ...(rejectedUpdate ? { rejectedUpdate } : {}),
      ...(launcherUpdate ? { launcherUpdate } : {}),
      ...(this.options.launcherGlobalInstall ? { launcherGlobalInstall: true } : {}),
      ...(launcherUpdate && this.options.launcherUpdateCommands ? { launcherUpdateCommands: this.options.launcherUpdateCommands } : {}),
      // Both sent only by a launcher that can look on request, so an older payload is unchanged.
      ...(this.options.checkForUpdate ? { checkUpdate: true } : {}),
      ...(updateCheckedAt ? { updateCheckedAt } : {}),
      // Sent only when TRUE, so a published Frizz's payload is byte-identical to what it sends today
      // and an older client is unaffected. Absent therefore means "not a development build".
      ...(this.options.dev ? { dev: true } : {}),
      ...(this.options.prepareProgress ? { prepareProgress: true } : {}),
      // The uploads this launcher answers (handleAttach) take a file's own bytes as well as base64 JSON. The
      // page reads it before sending one that way: a launcher from before says nothing, and is sent JSON.
      attachBinary: true,
    }
  }

  /** Why there is nothing to install, or undefined: no hook, a hook that threw, or one still thinking at the limit. */
  private async alreadyCurrent(): Promise<string | undefined> {
    const check = this.options.alreadyCurrent
    if (!check) return undefined
    let timer: NodeJS.Timeout | undefined
    const limit = new Promise<undefined>((resolve) => {
      timer = setTimeout(resolve, this.options.alreadyCurrentTimeoutMs ?? ALREADY_CURRENT_TIMEOUT_MS, undefined)
    })
    try {
      return await Promise.race([check().catch(() => undefined), limit])
    } finally {
      clearTimeout(timer)
    }
  }

  private async runAction(action: () => Promise<RestartResult>, transition: "restart" | "update"): Promise<RestartResult> {
    if (this.restartInFlight) return this.restartInFlight
    this.transition = transition
    this.state = "restarting"
    this.message = undefined
    // Yield one turn before running the action. The durable update's artifact build was SYNCHRONOUS
    // (execFileSync through the whole typecheck + web build + bundle) until 2026-11-30, and its
    // snapshot capture still is, so invoking it inline would hold this event loop before the 202 ack
    // the caller writes right after this returns. The state flip above is synchronous, so no status
    // read can observe "ready" in the gap.
    const work = (async () => {
      await new Promise<void>((resume) => setImmediate(resume))
      return action()
    })().then(
      (result) => {
        this.state = result.state
        this.message = result.message
        return result
      },
      (error) => {
        const result: RestartResult = { state: "failed", message: error instanceof Error ? error.message : String(error) }
        this.state = result.state
        this.message = result.message
        return result
      },
    ).finally(() => {
      this.restartInFlight = null
      this.transition = null
    })
    this.restartInFlight = work
    return work
  }

  private async handleControl(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pathname = new URL(req.url ?? "/", "http://frizz.invalid").pathname
    // THE SESSION GATE, for the control plane. handle() sends every control path here BEFORE its own
    // session check, so without this the tunnel reached restart, update-restart and status with no
    // session at all: the authority check below keys on Host and Origin, which any non-browser client
    // sets to whatever it likes. Found while building the phone's sign-out (2026-09-30).
    //
    // Checked first, as handle() does for pages, so an unauthenticated caller learns nothing beyond the
    // 401 — no body, no per-path answer. Loopback never trips it (arrivedPublicly is false), so the
    // operator's own tab and every launcher CLI call are untouched. The one exception is sign-out, which
    // verifies the session itself and answers a dead cookie with its own 401 plus a cleared cookie, so
    // the browser stops presenting it.
    if (pathname !== SUPERVISOR_SIGN_OUT_PATH && this.arrivedPublicly(req) && !this.sessionAccepted(req)) {
      res.writeHead(401, { "cache-control": "no-store" })
      res.end()
      return
    }
    const sameOrigin = req.headers["sec-fetch-site"] === "same-origin" || this.vouchesSameOrigin(req)
    const allowMissingOrigin = pathname === SUPERVISOR_STATUS_PATH && req.method === "GET" && sameOrigin
    if (!this.authorityAccepted(req, allowMissingOrigin)) {
      res.writeHead(403)
      res.end("Forbidden")
      return
    }
    // Restarting and updating come back under full control: a phone away from the machine is when a wedged
    // board most needs one, and a session that can start a worker gains nothing from them.
    const access = this.callerVia(req) === "loopback" ? "local" : this.remoteAccess(req)
    if (access !== "local" && (MACHINE_ONLY_CONTROL_PATHS.has(pathname) || (FULL_CONTROL_PATHS.has(pathname) && access !== "full"))) {
      this.refuseRemote(req, res, pathname)
      return
    }
    if (pathname === SUPERVISOR_ACCESS_CODE_PATH) {
      // Minting is how you let a NEW device in, so it must require presence on the machine — not merely
      // a session, which anyone already through the tunnel has. Otherwise one shared link silently
      // becomes the power to hand out unlimited further links.
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST" })
        res.end()
        return
      }
      const link = this.issueAccessCode()
      const url = link && this.accessUrl(link.code)
      if (!link || !url) {
        const remote = this.options.remote?.()
        responseJson(res, 409, {
          error: remote?.gaveUp
            ? `the Frizz relay says ${remote.hostname} now belongs to another key, so there is nothing to link to. Stop Frizz, start it again in a terminal and press R to set up an address`
            : "this board has no public origin, so there is nothing to link to",
        })
        return
      }
      this.auditSupervisorEvent(req, "accessCodeIssue", "ok", { expiresAt: link.expiresAt })
      responseJson(res, 200, { url, expiresAt: link.expiresAt })
      return
    }
    if (pathname === SUPERVISOR_SESSIONS_PATH) {
      // For the same reason minting is: a stolen session must not be able to sign the real owner out and
      // keep the board to itself. Being at the machine — or on it over ssh, which is how a headless box
      // mints a link — is the proof this needs. No public origin is no reason to refuse: the relay may be
      // off while every session is still good for the next time it comes on, and "sign everyone out" is
      // exactly what someone would run after turning it off in a hurry.
      if (req.method === "GET") {
        responseJson(res, 200, { sessions: this.access.sessions.list() })
        return
      }
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "GET, POST" })
        res.end()
        return
      }
      const body = await readJsonBody(req)
      const id = typeof body?.id === "string" ? body.id : undefined
      if (body?.all === true) {
        // signOutAll, not the records alone: it also rotates the key. See signOutOlderSessionEpoch.
        const signedOut = this.access.signOutAll()
        this.auditSupervisorEvent(req, "sessionRevoke", "ok", { all: true, signedOut })
        responseJson(res, 200, { signedOut })
        return
      }
      if (!id) {
        responseJson(res, 400, { error: "name a device id, or pass all: true" })
        return
      }
      // Reporting the miss matters: an operator who mistypes an id must not be told the lost phone is
      // signed out when nothing happened.
      if (!this.access.revokeSession(id)) {
        responseJson(res, 404, { error: `no signed-in device has the id ${id}` })
        return
      }
      this.auditSupervisorEvent(req, "sessionRevoke", "ok", { targetSession: id })
      responseJson(res, 200, { signedOut: 1 })
      return
    }
    if (pathname === SUPERVISOR_SIGN_OUT_PATH) {
      // Reachable from the tunnel, unlike SESSIONS above, because it can only ever end the session that
      // is MAKING the request: the id is read out of this request's own cookie after its signature
      // verifies, and there is no body to name another one. So the worst a stolen session can do here is
      // sign ITSELF out — which is what the owner wanted done to it anyway — and the rule that protects
      // the owner is
      // untouched: evicting ANY OTHER device still needs loopback.
      //
      // CSRF: it is a POST, so the authority gate above has already demanded an Origin naming this
      // board (allowMissingOrigin is false for every path but a same-origin status read), and the
      // cookie is SameSite=Lax, so a cross-site page neither passes the gate nor carries the session.
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST" })
        res.end()
        return
      }
      this.signOutThisDevice(req, res)
      return
    }
    if (pathname === SUPERVISOR_STATUS_PATH && req.method === "GET") {
      const body = JSON.stringify({
        protocol: SUPERVISOR_CONTROL_PROTOCOL,
        ...this.status(),
        // Sent ONLY when true, so a loopback tab's payload is byte-identical to what it was. The web
        // app cannot tell on its own: the session cookie is HttpOnly, and the page is the same bundle
        // whichever way it was reached. It is a fact about THIS request, never about the board.
        ...(this.carriesRemoteSession(req) ? { remoteSession: true, remoteHost: remoteHostLabel(), remoteAccess: this.remoteAccess(req) } : {}),
        // For this machine only, as a launcher in another terminal reads it: not the public address, and
        // not another machine on an exposed bind either, which arrivedPublicly alone would let through.
        ...(this.callerVia(req) === "loopback" ? remoteField(this.options.remote?.()) : {}),
      })
      // Every open page asks this every 8s at rest, and at rest the answer does not change. It was `no-store`
      // on both ends, so each ask was a full answer: about 10 KB a minute through the relay on a phone (audit
      // 2026-12-04). Now it carries a validator, as an /rpc read does (app.ts), and an unchanged answer is a
      // bodiless 304. `no-cache` still asks every time, so a restart's answers are never served from cache:
      // a changed state is a changed body, and a changed tag.
      const etag = rpcEtag(Buffer.from(body))
      const headers = { "cache-control": RPC_CACHE_CONTROL, etag }
      if (etagMatches(req.headers["if-none-match"], etag)) {
        res.writeHead(304, headers)
        res.end()
        return
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", ...headers })
      res.end(body)
      return
    }
    if (pathname === SUPERVISOR_CHECK_UPDATE_PATH) {
      // Any session that may read the status may ask this: it reads the registry or the checkout and
      // changes nothing, and the launcher coalesces repeats. Installing what it finds stays full control.
      if (req.method !== "POST") {
        res.writeHead(405, { allow: "POST" })
        res.end()
        return
      }
      if (!this.options.checkForUpdate) {
        responseJson(res, 409, { protocol: SUPERVISOR_CONTROL_PROTOCOL, error: "this launcher cannot look for an update on request" })
        return
      }
      try {
        await this.options.checkForUpdate()
      } catch (error) {
        responseJson(res, 502, { protocol: SUPERVISOR_CONTROL_PROTOCOL, error: error instanceof Error ? error.message : String(error) })
        return
      }
      // The fresh answer, so the page that asked can show it without waiting for its next poll.
      responseJson(res, 200, { protocol: SUPERVISOR_CONTROL_PROTOCOL, ...this.status() })
      return
    }
    if (pathname === SUPERVISOR_OPEN_NOW_PATH && req.method === "POST") {
      const answer = this.options.openNow?.() ?? { ok: false, message: "this launcher cannot open a boot early" }
      responseJson(res, answer.ok ? 202 : 409, { protocol: SUPERVISOR_CONTROL_PROTOCOL, ...answer })
      return
    }
    if ((pathname !== SUPERVISOR_RESTART_PATH && pathname !== SUPERVISOR_UPDATE_RESTART_PATH) || req.method !== "POST") {
      res.writeHead(405, { allow: pathname === SUPERVISOR_STATUS_PATH ? "GET" : "POST" })
      res.end()
      return
    }
    if (pathname === SUPERVISOR_UPDATE_RESTART_PATH && !this.options.updateRestart) {
      responseJson(res, 409, { protocol: SUPERVISOR_CONTROL_PROTOCOL, state: "failed", message: "Update & Restart is available only for a stable immutable Frizz artifact" })
      return
    }
    if (pathname === SUPERVISOR_UPDATE_RESTART_PATH) {
      // Nothing to install is an answer, not a failure: say so before accepting anything. Skipped while
      // an action is in flight, since a repeat click joins that action whatever it is.
      const current = this.restartInFlight ? undefined : await this.alreadyCurrent()
      if (current) {
        responseJson(res, 409, { protocol: SUPERVISOR_CONTROL_PROTOCOL, state: "failed", current: true, message: current })
        return
      }
      // Building and re-executing the durable owner can outlive (and intentionally close) this
      // response. Acknowledge ownership of the transition immediately; /status remains the source
      // of truth until a successor is ready or the candidate fails.
      this.auditSupervisorEvent(req, "supervisorUpdate", "ok")
      void this.runAction(this.options.updateRestart!, "update")
      responseJson(res, 202, { protocol: SUPERVISOR_CONTROL_PROTOCOL, state: "restarting" })
      return
    }
    this.auditSupervisorEvent(req, "supervisorRestart", "ok")
    const result = await this.runAction(this.options.restart, "restart")
    responseJson(res, result.state === "ready" ? 202 : 503, { protocol: SUPERVISOR_CONTROL_PROTOCOL, ...result })
  }

  /**
   * The child's own origin rule, for a route this proxy answers itself. handle() has only applied the weaker
   * gate (authorityAccepted), which leaves a missing Origin for the child to judge, and the child never sees
   * this request.
   */
  private refuseUnlessSameOrigin(req: IncomingMessage, res: ServerResponse): boolean {
    // The vouch stands in for the stamp the browser could not send, as proxyHeaders supplies it to the child.
    const vouched = this.vouchesSameOrigin(req)
    const allowMissingOrigin = req.headers.origin === undefined && missingOriginAllowed({
      method: req.method,
      path: new URL(req.url ?? "/", "http://frizz.invalid").pathname,
      fetchSite: vouched ? "same-origin" : firstHeader(req.headers["sec-fetch-site"]),
      fetchMode: firstHeader(req.headers["sec-fetch-mode"]),
      fetchDest: firstHeader(req.headers["sec-fetch-dest"]),
      vouched,
      rpcCall: req.headers[RPC_CALL_HEADER] !== undefined,
      pageKey: false,
    })
    if (this.authorityAccepted(req, allowMissingOrigin)) return false
    refuseOrigin(req, res)
    return true
  }

  /**
   * Who answers this upload. A state directory means this proxy does, undefined means it goes to the child: a
   * project the registry cannot name, and anyone who may not upload, whose refusal the child writes to the audit
   * trail. Asked before the body is read, so the child still receives a request it is passed intact.
   */
  private attachmentTarget(req: IncomingMessage): { stateDir: string; route: AttachmentRoute } | undefined {
    if (req.method !== "POST") return undefined
    const match = ATTACH_PATH.exec(req.url ?? "")
    const segment = match?.[1]
    if (!match || !segment) return undefined
    if (this.callerVia(req) !== "loopback" && this.remoteAccess(req) !== "full") return undefined
    const home = this.options.registryHome ?? homedir()
    const project = findProjectBySegment(segment, home)
    if (!project) return undefined
    return { stateDir: projectStateDir(project.id, home), route: (match[2] as "piece" | "commit" | undefined) ?? "whole" }
  }

  private async handleAttach(req: IncomingMessage, res: ServerResponse, stateDir: string, route: AttachmentRoute): Promise<void> {
    if (this.refuseUnlessSameOrigin(req, res)) return
    try {
      const raw = await readCappedBody(req, ATTACHMENT_MAX_BODY_BYTES)
      if (!raw) return responseJson(res, 400, { error: ATTACHMENT_BAD_PAYLOAD })
      const parsed = attachmentRequestBody(req.headers["content-type"], new URL(req.url ?? "/", "http://frizz.invalid").searchParams, raw)
      if ("error" in parsed) return responseJson(res, 400, { error: parsed.error })
      const result = await intakeAttachment(stateDir, route, parsed.body)
      // A file is written down once, when it lands: a piece is not a file yet.
      if (result.status === 200 && "path" in result && this.callerVia(req) !== "loopback") {
        this.auditSupervisorEvent(req, "attach", "ok", { path: result.path })
      }
      responseJson(res, result.status, attachmentAnswer(result))
    } catch {
      // The client went away mid-body, or the disk refused the write.
      if (res.headersSent) return void res.destroy()
      responseJson(res, 500, { error: "attachment not stored" })
    }
  }

  private async handleLocalImage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.refuseUnlessSameOrigin(req, res)) return

    const url = new URL(req.url ?? "/", "http://frizz.invalid")
    const requestedPath = url.searchParams.get("path") ?? undefined
    // `&w=` asks for a shrunken copy (local-image-renditions.ts), exactly as app.ts answers it.
    const ifNoneMatch = req.headers["if-none-match"]
    const result = await resolveLocalImageRequest(requestedPath, req.headers.range, url.searchParams.get("w"), { cacheDir: this.options.pictureRenditionDir, fresh: (etag) => etagMatches(ifNoneMatch, etag) })
    // The client may have gone while the copy was made.
    if (res.destroyed || res.headersSent) return
    const origin = typeof req.headers.origin === "string"
      ? allowedLocalCorsOrigin(req.headers.origin, this.options.port, this.policy)
      : undefined
    const sharedHeaders = {
      ...(origin ? { "access-control-allow-origin": origin } : {}),
      "access-control-expose-headers": "x-frizz-boot",
      vary: "Origin",
    }
    if (result.status === 416) {
      res.writeHead(416, { ...sharedHeaders, "content-range": `bytes */${result.size}`, "accept-ranges": "bytes" })
      res.end()
      return
    }
    if (result.status === 400 || result.status === 404) {
      res.writeHead(result.status, { ...sharedHeaders, "content-type": "text/plain; charset=UTF-8" })
      res.end(String(result.status))
      return
    }
    if (this.callerVia(req) !== "loopback") {
      this.auditSupervisorEvent(req, "localImage", "ok", { path: result.file })
    }
    if (localImageNotModified(result, ifNoneMatch)) {
      res.writeHead(304, { ...sharedHeaders, etag: localImageEtag(result), "cache-control": localImageHeaders(result)["cache-control"] })
      res.end()
      return
    }
    res.writeHead(result.status, { ...sharedHeaders, ...localImageHeaders(result) })
    const stream = req.method === "HEAD" ? null : localImageStream(result)
    if (!stream) {
      res.end()
      return
    }
    // A media element abandons ranges constantly; `pipeline` closes the file whichever side ends first.
    res.once("close", this.holdForSession(req, () => {
      stream.destroy()
      res.destroy()
    }))
    pipeline(stream, res, () => undefined)
  }

  /**
   * Is this request arriving as the declared public origin rather than over loopback?
   *
   * The token gate keys on this and not on "is the port exposed", because the two are independent:
   * a tunnelled board stays bound to 127.0.0.1 while being reachable from the internet by name.
   */
  private arrivedPublicly(req: IncomingMessage): boolean {
    if (this.relayedSockets.has(req.socket)) return true
    const declared = this.publicOrigin
    if (!declared) return false
    const host = parseLocalHost(req.headers.host, this.options.port, this.policy)
    if (!host) return false
    const declaredHost = new URL(declared).hostname.toLowerCase().replace(/^\[|\]$/g, "")
    return host.hostname === declaredHost
  }

  /**
   * Is this request carrying a session this process minted?
   *
   * Sessions only. A raw `?frizz_code=` is NOT accepted here — it is redeemed once by exchangeCode()
   * below and traded for a session, so a code that has already been spent cannot keep working just by
   * staying in somebody's URL bar.
   */
  private sessionAccepted(req: IncomingMessage): boolean {
    if (!this.publicOrigin) return !this.relayedSockets.has(req.socket)
    return this.access.verifySession(readCookie(req.headers.cookie, SESSION_COOKIE))
  }

  /**
   * How a request reached this proxy, and the one word everything remote-or-local keys on. `network` is
   * another machine naming a loopback Host, an address on an exposed bind, or a non-loopback Host (e.g.
   * mDNS `<short>.local` or `/etc/hosts` `127.0.1.1`) arriving on a loopback socket: only a loopback socket
   * naming a loopback Host (`localhost`, `127.0.0.1`, `::1`) earns `loopback` full local authority.
   */
  private callerVia(req: IncomingMessage): CallerVia {
    if (this.arrivedPublicly(req)) return "public"
    if (!isLoopbackAddress(req.socket.remoteAddress ?? null)) return "network"
    const host = parseLocalHost(req.headers.host, this.options.port, this.policy)
    return host && LOOPBACK_HOSTNAMES.has(host.hostname) ? "loopback" : "network"
  }

  private auditSupervisorEvent(
    req: IncomingMessage,
    action: AuditAction,
    outcome: "ok" | "refused",
    detail?: Record<string, unknown>,
  ): void {
    const origin = requestOriginFrom({
      caller: this.callerStamp(req),
      userAgent: req.headers["user-agent"],
      socketRemote: req.socket.remoteAddress,
    })
    withRequestOrigin(origin, () => recordAudit(this.options.audit, () => ({
      action,
      outcome,
      project: { id: null, dir: null },
      ...(detail ? { detail } : {}),
    })))
  }

  /**
   * What a caller who is not on this machine may do. Only the relay can be limited, because it is the one hop
   * the owner does not run. `network` asks for no session, so it stays at the narrower level (accessOf).
   */
  private remoteAccess(req: IncomingMessage): RelayAccess {
    if (this.relayedSockets.has(req.socket)) return this.relayAccess ?? "full"
    // A board served through the relay is reached at its public name through the relay and nowhere else, so
    // a request naming that host on the main port is a cookie carried around the relay, not a second way in.
    // It gets no more than the relay would give it (security review 2, finding 12): a device signed in under
    // "read and answer" stayed that through the relay and had full control on an exposed main port.
    return this.callerVia(req) === "public" ? (this.relayAccess ?? "full") : "read-and-answer"
  }

  /** Answer a remote caller who asked for something only the machine itself may do, and write it down. */
  private refuseRemote(req: IncomingMessage, res: ServerResponse, route: string): void {
    const origin = requestOriginFrom({
      caller: this.callerStamp(req),
      userAgent: req.headers["user-agent"],
      socketRemote: req.socket.remoteAddress,
    })
    withRequestOrigin(origin, () => recordAudit(this.options.audit, () => ({
      action: "remoteRefused",
      outcome: "refused",
      project: { id: null, dir: null },
      detail: { route },
    })))
    // `protocol` and `message` are how the page's restart button reads a refusal (web api/restart.ts).
    responseJson(res, 403, { protocol: SUPERVISOR_CONTROL_PROTOCOL, state: "failed", message: remoteRefusedMessage(), error: remoteRefusedMessage(), code: REMOTE_REFUSED_CODE })
  }

  /**
   * What this proxy knows about who sent a request, for the application server's audit trail
   * (audit.ts). The session is named by its record id, never its value, and only once it verifies.
   *
   * `clientIp` is only ever taken from a request that arrived as the public origin, and it is that
   * origin's CLAIM: a relay or tunnel reaches this port from loopback, so the real visitor address
   * exists only in what the relay chose to forward (`cf-connecting-ip` from Cloudflare).
   */
  private callerStamp(req: IncomingMessage): string {
    const remote = req.socket.remoteAddress ?? null
    const via = this.callerVia(req)
    const host = via === "loopback" ? undefined : firstHeader(req.headers.host)
    const forwarded = firstHeader(req.headers["x-forwarded-for"])?.split(",")[0]?.trim()
    const clientIp = via === "public"
      ? firstHeader(req.headers["cf-connecting-ip"]) ?? firstHeader(req.headers["x-real-ip"]) ?? forwarded
      : undefined
    return encodeCallerStamp({
      via,
      remote,
      ...(host ? { host: host.slice(0, 200) } : {}),
      ...(clientIp ? { clientIp: clientIp.slice(0, 200) } : {}),
      session: this.access.sessionIdOf(readCookie(req.headers.cookie, SESSION_COOKIE)),
      ...(via === "loopback" ? {} : { access: this.remoteAccess(req) }),
    })
  }

  /** Did this request arrive through the public origin carrying a live session? Loopback never does. */
  private carriesRemoteSession(req: IncomingMessage): boolean {
    return this.arrivedPublicly(req) && this.access.verifySession(readCookie(req.headers.cookie, SESSION_COOKIE))
  }

  /**
   * End the session this request carries, and nothing else — see SUPERVISOR_SIGN_OUT_PATH in
   * handleControl for why that makes it safe to reach from the tunnel.
   *
   * A loopback request is a no-op even if it somehow carries a cookie: the operator's own tab has no
   * remote session to end, and loopback is the place `--sign-out` already covers.
   */
  private signOutThisDevice(req: IncomingMessage, res: ServerResponse): void {
    const reply = (status: number, body: SignOutThisDeviceResult, clearCookie: boolean) => {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        // Same attributes the exchange set, so the browser matches and drops that exact cookie.
        ...(clearCookie ? { "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` } : {}),
      })
      res.end(JSON.stringify(body))
    }
    if (!this.arrivedPublicly(req)) {
      reply(200, { protocol: SUPERVISOR_CONTROL_PROTOCOL, result: "no-remote-session" }, false)
      return
    }
    const outcome = this.access.signOutSession(readCookie(req.headers.cookie, SESSION_COOKIE))
    if (outcome.result === "revoked") {
      this.auditSupervisorEvent(req, "sessionRevoke", "ok", { targetSession: outcome.id, self: true })
      reply(200, { protocol: SUPERVISOR_CONTROL_PROTOCOL, result: "signed-out", id: outcome.id }, true)
      return
    }
    // A dead cookie is cleared too: it can never work again, and leaving it only makes the browser keep
    // presenting it. 401 because a public request with no live session is unauthenticated.
    reply(401, { protocol: SUPERVISOR_CONTROL_PROTOCOL, result: "no-remote-session" }, true)
  }

  /**
   * Trade `?frizz_code=…` for a cookie, then bounce to the same URL
   * without the secret, so it never lands in history, a Referer header, or a screenshot.
   */
  private exchangeCode(req: IncomingMessage, res: ServerResponse): boolean {
    const url = new URL(req.url ?? "/", "http://frizz.invalid")
    const code = url.searchParams.get(ACCESS_CODE_PARAM)
    if (code === null) return false

    // Only real top-level GET navigations may redeem a single-use link: HEAD (link previewers/unfurlers),
    // POST/other methods, mismatched cross-origin requests, and prefetch/preview hints must never burn a code.
    if (req.method !== "GET") return false
    if (req.headers.origin !== undefined && !this.authorityAccepted(req, false)) return false
    const purpose = `${firstHeader(req.headers["sec-purpose"]) ?? ""} ${firstHeader(req.headers.purpose) ?? ""}`.toLowerCase()
    if (/\b(?:prefetch|preview)\b/.test(purpose)) return false

    // The User-Agent is the only thing a board ever records about a visitor's browser, and it exists
    // so `frizz --sessions` can say "iPhone" instead of an opaque id nobody can match to a device.
    const redeemed = this.access.redeem(code, describeDevice(req.headers["user-agent"]))
    if (!redeemed?.ok) {
      this.auditSupervisorEvent(req, "sessionSignInFailed", "refused", { reason: redeemed?.reason ?? "unknown" })
      // A device already signed in needs nothing from a dead link, its own spent one reopened above all.
      if (this.sessionAccepted(req)) {
        res.writeHead(302, { location: targetWithoutCode(url), "cache-control": "no-store", "referrer-policy": "no-referrer" })
        res.end()
        return true
      }
      // Say WHICH failure. "This link was already used" and "no such link" send a person to very
      // different next actions, and the store keeps consumed codes precisely so we can tell them apart.
      this.refuseSignedOut(req, res, redeemed?.reason)
      return true
    }
    const label = this.access.sessions.get(redeemed.id)?.label ?? "unknown device"
    this.auditSupervisorEvent(req, "sessionSignIn", "ok", { mintedSession: redeemed.id, device: label })
    this.options.onDeviceSignedIn?.({
      label,
      devices: liveSessions(this.access.sessions).length,
    })
    const cookie = `${SESSION_COOKIE}=${redeemed.session}`
    // The browser forgets the cookie when the session it carries stops verifying, not a year later.
    const maxAge = Math.max(0, Math.floor((redeemed.expiresAt - Date.now()) / 1000))

    // Secure + SameSite=Lax: the origin is https through the tunnel, and Lax still permits the
    // top-level navigation that lands here while refusing cross-site writes.
    res.writeHead(302, {
      location: targetWithoutCode(url),
      "set-cookie": `${cookie}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    })
    res.end()
    return true
  }

  /**
   * The 401 for a public request with no session. A tab on a frizz.sh address gets the page that says how to
   * get in; a fetch, and any other public origin, gets the one that names nothing.
   *
   * The local address is this proxy's own port on LOOPBACK_BIND_HOST, which is where every launcher binds it.
   */
  private refuseSignedOut(req: IncomingMessage, res: ServerResponse, reason?: AccessRefusal): void {
    let page = unauthorizedPage(reason)
    const host = hostOf(this.publicOrigin)
    if (host && zoneClaimLabel(host) !== null && isDocumentNavigation(req.headers)) {
      const target = targetWithoutCode(new URL(req.url ?? "/", "http://frizz.invalid"))
      page = signedOutPage({
        host,
        localUrl: `http://${LOOPBACK_BIND_HOST}:${this.options.port}${target}`,
        command: this.options.command ?? "npx frizz",
        reason,
      })
    }
    res.writeHead(401, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...DOCUMENT_ISOLATION_HEADERS })
    res.end(page)
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    // First, and before any session is asked for, because everything below parses this target. `GET //` is one
    // the URL parser refuses, the throw leaves the request listener, and this process has no handler for that:
    // one raw request, from anyone who could reach the port, ended the launcher.
    if (!URL.canParse(req.url ?? "/", "http://frizz.invalid")) {
      res.writeHead(400, { "content-type": "text/plain; charset=UTF-8" })
      res.end("Bad Request")
      return
    }
    if (isControlRequest(req)) {
      void this.handleControl(req, res).catch(() => {
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "text/plain; charset=UTF-8" })
          res.end("Internal Server Error")
        } else {
          res.destroy()
        }
      })
      return
    }
    // A share link, before the session gate: the token in the path is the whole credential, and the server
    // checks it and serves its one file (share-links.ts). The authority check still holds, so it answers
    // only on an address this board serves.
    if (shareTokenOf(req.url) !== undefined && (req.method === "GET" || req.method === "HEAD")) {
      if (!this.authorityAccepted(req)) {
        res.writeHead(403, { "content-type": "text/plain; charset=UTF-8" })
        res.end("Forbidden")
        return
      }
      this.forwardShare(req, res)
      return
    }
    // Exchange FIRST: the arriving link carries the credential, so judging before redeeming would
    // reject the very request that is meant to establish the session.
    if (this.arrivedPublicly(req) && this.exchangeCode(req, res)) return
    if (this.arrivedPublicly(req) && !this.sessionAccepted(req)) {
      this.refuseSignedOut(req, res)
      return
    }
    if (!this.authorityAccepted(req)) {
      const name = unlistedHostName(req.headers.host, this.options.port, this.policy)
      if (name) {
        res.writeHead(403, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...DOCUMENT_ISOLATION_HEADERS })
        res.end(req.method === "HEAD" ? undefined : unlistedHostPage(name))
        return
      }
      res.writeHead(403, { "content-type": "text/plain; charset=UTF-8" })
      res.end("Forbidden")
      return
    }
    // Keep screenshots responsive even while the disposable child is parsing large transcripts,
    // restarting, or unavailable. The durable owner applies the same local-origin gate itself. Not for a
    // read-and-answer caller: this answers any image on the disk, and what that caller may read is the
    // child's to judge (remote-reads.ts).
    if (isLocalImageRequest(req) && (this.callerVia(req) === "loopback" || this.remoteAccess(req) === "full")) {
      void this.handleLocalImage(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
      return
    }
    // Same reason, and the prompt box's spinner is the one who pays: an upload is one small write that has no
    // need of the child's thread, and it finishes through a stall or a restart this way (attachment-intake.ts).
    const attachment = this.attachmentTarget(req)
    if (attachment) {
      void this.handleAttach(req, res, attachment.stateDir, attachment.route)
      return
    }
    const childPort = this.options.childPort()
    if (!childPort) {
      res.writeHead(503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": "2", ...DOCUMENT_ISOLATION_HEADERS })
      res.end(recoveryPage(req.url ?? "/"))
      return
    }
    const upstream = requestHttp({
      host: "127.0.0.1",
      port: childPort,
      method: req.method,
      path: req.url,
      headers: proxyHeaders(req, childPort, this.callerStamp(req), this.vouchesSameOrigin(req)),
    }, (upstreamResponse) => {
      res.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers)
      upstreamResponse.pipe(res)
    })
    res.once("close", this.holdForSession(req, () => {
      upstream.destroy()
      res.destroy()
    }))
    upstream.once("error", () => {
      if (res.headersSent) return res.destroy()
      res.writeHead(503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...DOCUMENT_ISOLATION_HEADERS })
      res.end(recoveryPage(req.url ?? "/", "unreachable"))
    })
    req.pipe(upstream)
  }

  /**
   * `GET`/`HEAD /s/<token>` to the server, which keeps the links and judges the token. Never to a server
   * that did not say it answers there: one from before share links would answer with its app. The
   * visitor's cookie and credentials stay here, so nothing the server could act on rides along to a route
   * no session gates; the caller stamp still names a signed-in visitor's session, for the audit record.
   */
  private forwardShare(req: IncomingMessage, res: ServerResponse): void {
    const childPort = this.options.childPort()
    const serves = this.options.childServesShares?.()
    if (serves === false || !this.options.childServesShares) {
      res.writeHead(404, { "content-type": "text/plain; charset=UTF-8", "cache-control": "no-store" })
      res.end(req.method === "HEAD" ? undefined : "Not Found")
      return
    }
    const unavailable = () => {
      res.writeHead(503, { "content-type": "text/plain; charset=UTF-8", "cache-control": "no-store", "retry-after": "2" })
      res.end(req.method === "HEAD" ? undefined : "Service Unavailable")
    }
    // Starting, or restarting before its server has said whether it answers: a visitor tries again shortly.
    if (!childPort || serves === undefined) return unavailable()
    const headers = proxyHeaders(req, childPort, this.callerStamp(req))
    delete headers.cookie
    delete headers.authorization
    const upstream = requestHttp({ host: "127.0.0.1", port: childPort, method: req.method, path: req.url, headers }, (upstreamResponse) => {
      res.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers)
      // An answer the server cut short drops the visitor's connection too, rather than leaving it open on
      // the length it promised.
      pipeline(upstreamResponse, res, () => undefined)
    })
    res.once("close", () => upstream.destroy())
    upstream.once("error", () => {
      if (res.headersSent) return res.destroy()
      unavailable()
    })
    upstream.end()
  }

  /**
   * Note that `drop` ends something forwarded under this request's session, until the returned function
   * says it is over. Nothing to note for a request with no remote session: no sign-out can name it.
   */
  private holdForSession(req: IncomingMessage, drop: () => void): () => void {
    const id = this.arrivedPublicly(req) ? this.access.sessionIdOf(readCookie(req.headers.cookie, SESSION_COOKIE)) : null
    if (!id) return () => {}
    const holds = this.sessionHolds.get(id) ?? new Set()
    this.sessionHolds.set(id, holds)
    holds.add(drop)
    return () => {
      holds.delete(drop)
      if (holds.size === 0 && this.sessionHolds.get(id) === holds) this.sessionHolds.delete(id)
    }
  }

  /** End everything open under one session, or under every session when no id is named. */
  private dropSessionHolds(id?: string): void {
    const drops = id === undefined ? [...this.sessionHolds.values()].flatMap((holds) => [...holds]) : [...(this.sessionHolds.get(id) ?? [])]
    for (const drop of drops) drop()
  }

  private handleUpgrade(req: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer): void {
    // The board socket and every terminal come through here, so the bearer gate has to cover the
    // upgrade too — otherwise the shell is reachable without the secret the HTML path demands. No
    // query-param exchange here: a browser sends the cookie it was given on the page that opened it.
    if (this.arrivedPublicly(req) && !this.sessionAccepted(req)) {
      rejectWebSocketUpgrade(socket, 401, "Unauthorized")
      return
    }
    // A browser always sends Origin on a WebSocket handshake and the child requires one, so this is
    // the strict form of the gate — the child will never get the chance to apply it itself.
    if (!this.authorityAccepted(req, false)) {
      socket.destroy()
      return
    }
    const childPort = this.options.childPort()
    if (!childPort) {
      socket.destroy()
      return
    }
    const upstream = connect(childPort, "127.0.0.1")
    for (const half of [socket, upstream]) {
      this.upgradedSockets.add(half)
      half.once("close", () => this.upgradedSockets.delete(half))
    }
    socket.once("close", this.holdForSession(req, () => {
      socket.destroy()
      upstream.destroy()
    }))
    upstream.once("connect", () => {
      const headers = proxyHeaders(req, childPort, this.callerStamp(req))
      // proxyHeaders drops the hop-by-hop `connection` header (right for the plain-HTTP handle()
      // path). But a WebSocket upgrade REQUIRES it: without `Connection: Upgrade` the child's HTTP
      // parser never emits 'upgrade', answers the SPA with 200, and the handshake fails — silently
      // breaking the terminal and the /ws multiplex through the control-plane proxy. Restore it.
      headers.connection = req.headers.connection ?? "Upgrade"
      const lines = [`${req.method ?? "GET"} ${req.url ?? "/"} HTTP/${req.httpVersion}`]
      for (const [name, value] of Object.entries(headers)) {
        if (value === undefined) continue
        for (const entry of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${entry}`)
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`)
      // NOT ONE MORE BYTE UNTIL THE CHILD SWITCHES. A raw pipe skips the stamp above, so if the child answered
      // this as ordinary HTTP, the visitor's next bytes would be a new request on that connection with no
      // stamp, which the child reads as a local caller. The child's own `upgrade` listener doesn't do that
      // today. This stays true whatever it does.
      upstream.once("data", (answer: Buffer) => {
        if (!answer.subarray(0, 13).toString("latin1").match(/^HTTP\/1\.[01] 101 /)) {
          socket.end(answer)
          upstream.destroy()
          return
        }
        socket.write(answer)
        if (head.length > 0) upstream.write(head)
        socket.pipe(upstream).pipe(socket)
      })
    })
    upstream.once("error", () => socket.destroy())
    upstream.once("close", () => socket.destroy())
    socket.once("error", () => upstream.destroy())
  }
}
