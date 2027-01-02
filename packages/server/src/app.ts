import { Hono, type Context } from "hono"
import { cors } from "hono/cors"
import { streamSSE } from "hono/streaming"
import { createReadStream } from "node:fs"
import { readFile } from "node:fs/promises"
import { pipeline, Readable } from "node:stream"
import { mountRouter } from "@frizz/rpc/server"
import { DEFAULT_PORT, FRIZZ_ROUTE_PREFIX, RPC_CALL_HEADER, type ServerEvent, frizzRoute } from "@frizz/shared"
import { createRouter } from "./router.ts"
import { attachmentAnswer, attachmentRequestBody, intakeAttachment } from "./attachment-intake.ts"
import { secretsMatch } from "./access-codes.ts"
import type { AppContext } from "./context.ts"
import { allowedLocalCorsOrigin, isDocumentNavigation, isTrustedLocalHttpRequest, missingOriginAllowed, VOUCHED_HEADER } from "./local-origin.ts"
import { compress, etagMatches, MIN_COMPRESS_BYTES, negotiateEncoding, RPC_CACHE_CONTROL, rpcEtag, shouldCompress } from "./compression.ts"
import { localImageEtag, localImageHeaders, localImageNotModified, localImageStream } from "./local-image.ts"
import { resolveLocalImageRequest } from "./local-image-renditions.ts"
import { restoreToolImage } from "./transcript.ts"
import { LOCAL_FILE_COMPRESS_MAX_BYTES, localFileHeaders, resolveServedLocalFile } from "./local-file.ts"
import { pageBridgeEtag, withPageBridge } from "./page-bridge.ts"
import { pageScript, pageScriptInserter, withPageScript } from "./page-sandbox.ts"
import { projectIconDataUri, resolveProjectIconChoiceResponse, resolveProjectIconResponse } from "./project-icon.ts"
import { resolveLocalVisualization } from "./local-visualization.ts"
import { CALLER_HEADER, requestOriginFrom, withRequestOrigin } from "./audit.ts"
import { callerAccess, refuseRemoteRoute, remoteGate, remoteRouteAllowed } from "./remote-gate.ts"
import { remoteProjectDirs, remoteReadablePath } from "./remote-reads.ts"
import { LAUNCH_ROUTE_PATH, LAUNCH_ROUTE_PROTOCOL, LAUNCH_TOKEN_HEADER, parseLaunchRouteRequest, routeLaunch, type LaunchRouteRequest } from "./launch-routing.ts"
import { parseRestartRunner, RESTART_RUNNER_HEADER, type RestartRunner } from "./stop-request.ts"
import { awayLaunchNotices, launchNotices } from "./launch-notices.ts"
import { AWAY_PROTOCOL, AWAY_ROUTE_PATH, parseAwayRouteRequest } from "./away-protocol.ts"
import { renderAway, type AwayCheck } from "./away-check.ts"
import { machineChecks } from "./away-probes.ts"
import { pageKeyHolds, withPageKey } from "./page-key.ts"
import { REMOTE_SETUP_PATH } from "./remote-setup-protocol.ts"
import { createRemoteSetupRoute, type RemoteSetupRouteOptions } from "./remote-setup/route.ts"
import { openableFileRoots, resolveProject } from "./project.ts"
import { registeredWorktreeRoots } from "./worktree-changes.ts"
import { windowBoard } from "./board-window.ts"
import { ProjectServedElsewhereError, projectServedElsewhere } from "./project-serving.ts"

export { resolveLocalImage } from "./local-image.ts"
export { resolveLocalVisualization } from "./local-visualization.ts"

// The API surface routed to app.fetch: /rpc/* (typed procedures), /events (the single SSE
// board channel), /health. The terminal WebSocket and static/Vite assets are handled by the
// node http server in index.ts, not here.
export interface AppOptions {
  port?: number
  /** Test seam: where `/local-image`'s shrunken copies are kept (local-image-renditions.ts), instead of the cache root. */
  pictureRenditionDir?: string
  ownerProof?: string
  controlToken?: string
  /**
   * The machine-wide owner's token, when this server runs under the stable launcher. A second
   * `frizz` typed in any folder holds it (it is in the address record that names this server), where
   * `controlToken` is known only to a launcher that can find the hosting project's own record.
   */
  machineToken?: string
  requestOwnerStop?: (restart?: RestartRunner) => void
  /** Test seam for the launch route: the project resolver, and the home whose registry it reads. */
  launchRouting?: { open?: (dir: string) => { id: string; dir: string; name: string }; home?: string; notices?: (request: LaunchRouteRequest) => string[] }
  /** Test seam for `frizz status`'s machine checks: what the probes would have judged. */
  awayChecks?: (request: { command: string; port: number }) => Promise<AwayCheck[]>
  /** Test seams for the R menu's route: the claim, the probes, the GitHub login, how long a wait is held. */
  remoteSetup?: RemoteSetupRouteOptions
}

/** What may wait for one /events subscriber before it is closed. /ws closes one at 4 MB in its socket buffer;
 *  this counts the frames the response has not taken yet, the connect keyframe among them (93 KB of a
 *  300-Done board once windowed, board-window.ts), so it is several keyframes and the deltas behind them. */
export const EVENTS_MAX_QUEUED_BYTES = 8 * 1024 * 1024

export function createApp(ctx: AppContext, options: AppOptions = {}) {
  const app = new Hono()
  const port = options.port ?? DEFAULT_PORT

  // The API is a local control plane, not a public CORS service. Validate Host and require every present
  // Origin to name that SAME canonical loopback hostname + actual port, so an unrelated service on another
  // loopback family cannot borrow Frizz's browser authority. Reject all forwarded authority (Frizz does not
  // run behind a trusted proxy) and every non-local/mismatched Origin. Which requests may omit Origin is
  // local-origin.ts missingOriginAllowed, the one rule the server's `/_frizz` gate and the launcher ask too.
  // Browser WebSockets use the stricter mandatory same-origin policy in local-origin.ts.
  app.use("*", async (c, next) => {
    const origin = c.req.header("origin")
    const allowMissingOrigin = origin === undefined && missingOriginAllowed({
      method: c.req.method,
      path: c.req.path,
      fetchSite: c.req.header("sec-fetch-site"),
      fetchMode: c.req.header("sec-fetch-mode"),
      fetchDest: c.req.header("sec-fetch-dest"),
      vouched: c.req.header(VOUCHED_HEADER) !== undefined,
      rpcCall: c.req.header(RPC_CALL_HEADER) !== undefined,
      pageKey: pageKeyHolds(ctx.project.stateDir, new URL(c.req.url).search),
    })
    if (!isTrustedLocalHttpRequest({
      host: c.req.header("host"),
      origin,
      forwarded: c.req.header("forwarded"),
      "x-forwarded-for": c.req.header("x-forwarded-for"),
      "x-forwarded-host": c.req.header("x-forwarded-host"),
      "x-forwarded-port": c.req.header("x-forwarded-port"),
      "x-forwarded-proto": c.req.header("x-forwarded-proto"),
      "cf-connecting-ip": c.req.header("cf-connecting-ip"),
      "x-real-ip": c.req.header("x-real-ip"),
      "true-client-ip": c.req.header("true-client-ip"),
    }, port, allowMissingOrigin)) {
      return c.text("Forbidden", 403)
    }
    await next()
  })

  // A REMOTE CALLER REACHES WHAT remote-gate.ts NAMES AND NOTHING ELSE. Judged on the path Hono routes by,
  // so a spelling that does not decode to an allowed route is refused rather than guessed at.
  const gateProject = { id: ctx.project.id, dir: ctx.project.dir }
  const accessIn = (c: Context) => callerAccess(c.req.header(CALLER_HEADER))
  app.use("*", async (c, next) => {
    const access = accessIn(c)
    if (access !== "local") {
      const suffix = c.req.path.startsWith(FRIZZ_ROUTE_PREFIX) ? c.req.path.slice(FRIZZ_ROUTE_PREFIX.length) : ""
      if (!remoteRouteAllowed(suffix, access)) return refuseRemoteRoute(c, { audit: ctx.audit, project: gateProject }, c.req.path.slice(0, 200))
    }
    await next()
  })
  const mayReadRemotely = (path: string) => remoteReadablePath(path, remoteProjectDirs(ctx.project.dir)) !== null

  app.use(
    cors({
      origin: (origin) => allowedLocalCorsOrigin(origin, port),
      // Expose the boot-id header so the client can read it off /rpc responses. Today the web app is
      // same-origin to the API (Vite middleware in dev, static in prod) so this is moot — but if it is
      // ever served cross-origin, without this the browser hides x-frizz-boot and the RPC restart-detection
      // channel silently dies (SSE frames still carry the id, so detection degrades rather than breaks).
      exposeHeaders: ["x-frizz-boot"],
    }),
  )

  // Stamp the server boot id on every /rpc response — a second, always-warm channel (besides the SSE
  // board frames) for the client to notice a restart even when the board is quiet but RPCs are flowing.
  // `frizzRoute`, not a bare "/rpc/*": every route around this one moved under `/_frizz` and this
  // middleware did not, so it matched nothing and the header was never sent — while the CORS
  // `exposeHeaders` above kept advertising it. Verified absent on the live server before the fix.
  app.use(`${frizzRoute("/rpc")}/*`, async (c, next) => {
    c.header("x-frizz-boot", ctx.bootId)
    await next()
  })

  // Attribute every procedure this request runs to whoever sent it, for the audit trail (audit.ts). An
  // AsyncLocalStorage rather than a handler argument: procedures receive only `{ input }`, and only a
  // handful of them record anything. The launcher's proxy says who called in CALLER_HEADER; a request
  // without one reached this server directly, and `remoteAddress` is that caller (see pipeToApp).
  app.use(`${frizzRoute("/rpc")}/*`, (c, next) =>
    withRequestOrigin(
      requestOriginFrom({
        caller: c.req.header(CALLER_HEADER),
        userAgent: c.req.header("user-agent"),
        socketRemote: (c.env as { remoteAddress?: string } | undefined)?.remoteAddress,
      }),
      next,
    ),
  )

  // Compress RPC responses. The board payload for a busy project is ~780 KB of JSON and every page
  // load fetches it; the server produces it in ~11 ms and then spends far longer pushing it up a home
  // connection through a tunnel, which is what made a remote board feel slow. Brotli q4 takes it to
  // ~150 KB for ~6 ms of CPU. Scoped to /rpc/* on purpose: the SSE stream must never be buffered by a
  // compressor. See compression.ts for the measurements behind the level choice.
  //
  // A query's answer also carries a validator. Every page load reads each project's board (the Console,
  // ~20 of them: 460 KB of brotli, 2 MB of JSON, on the maintainer's machine), and the rail polls its
  // counts every 5s, but most of those answers are what the browser already holds. `no-cache` makes the
  // browser ask every time, exactly as it does now, and an unchanged answer comes back as a bodiless 304
  // that also skips the compressor. The tag is over the uncompressed body, so it is weak: two encodings
  // of one answer are one answer. `private` keeps it out of any shared cache; the browser's own HTTP
  // cache keeps the last answer per URL, which a 200 without directives was already storable in. A
  // route that says its own cache policy (`no-store` on a file read) is left as it says.
  app.use(`${frizzRoute("/rpc")}/*`, async (c, next) => {
    await next()
    const validated = c.req.method === "GET" && c.res.status === 200 && !!c.res.body && !c.res.headers.has("cache-control")
    const encoding = negotiateEncoding(c.req.header("accept-encoding"))
    if (!validated && (!encoding || !c.res.body)) return
    const body = new Uint8Array(await c.res.arrayBuffer())
    if (validated) {
      const etag = rpcEtag(body)
      if (etagMatches(c.req.header("if-none-match"), etag)) {
        const headers = new Headers(c.res.headers)
        for (const name of ["content-length", "content-type", "content-encoding"]) headers.delete(name)
        headers.set("etag", etag)
        headers.set("cache-control", RPC_CACHE_CONTROL)
        headers.set("vary", "Accept-Encoding")
        c.res = new Response(null, { status: 304, headers })
        return
      }
      c.res.headers.set("etag", etag)
      c.res.headers.set("cache-control", RPC_CACHE_CONTROL)
    }
    if (!encoding || !shouldCompress(c.res.headers, body.byteLength)) {
      // arrayBuffer() consumed the stream, so the response has to be rebuilt either way.
      c.res = new Response(body, { status: c.res.status, headers: c.res.headers })
      return
    }
    const headers = new Headers(c.res.headers)
    headers.set("content-encoding", encoding)
    headers.set("vary", "Accept-Encoding")
    // The old length describes the uncompressed body and would truncate the response.
    headers.delete("content-length")
    c.res = new Response(compress(body, encoding), { status: c.res.status, headers })
  })

  // Launcher identity probe: a bare `{ok:true}` cannot distinguish two workspace servers that race
  // for a port or a stale lock whose PID was reused. Keep this small and non-secret; all fields are
  // already visible in the board keyframe/client URL.
  app.get(frizzRoute("/health"), (c) => c.json({
    ok: true as const,
    projectId: ctx.project.id,
    projectDir: ctx.project.dir,
    bootId: ctx.bootId,
    ...(options.ownerProof ? { ownerProof: options.ownerProof } : {}),
  }))

  // Cross-platform owner stop channel. The raw capability is never returned by /health; the CLI
  // reads it from the 0600 owner record and health proves only its project-bound SHA-256 digest.
  app.post(frizzRoute("/control/stop"), (c) => {
    const supplied = c.req.header(LAUNCH_TOKEN_HEADER)
    if (!options.controlToken || !supplied || !secretsMatch(supplied, options.controlToken)) return c.text("Forbidden", 403)
    if (!options.requestOwnerStop) return c.text("Owner control unavailable", 503)
    const stop = setTimeout(options.requestOwnerStop, 25, parseRestartRunner(c.req.header(RESTART_RUNNER_HEADER)))
    stop.unref()
    return c.json({ accepted: true as const }, 202)
  })

  // Where a `frizz` typed in some folder lands (launch-routing.ts). A launcher asks instead of
  // deciding, so the rule about folders changes with a server release. Token-bound like the stop
  // channel, because answering can register the folder as a project: only the OS user who started
  // Frizz can read either token, and that user's launcher did exactly this itself until now.
  app.post(frizzRoute(LAUNCH_ROUTE_PATH), async (c) => {
    const supplied = c.req.header(LAUNCH_TOKEN_HEADER)
    const held = [options.controlToken, options.machineToken].filter((token): token is string => !!token)
    if (!supplied || !held.some((token) => secretsMatch(supplied, token))) return c.text("Forbidden", 403)
    const request = parseLaunchRouteRequest(await c.req.json().catch(() => undefined))
    if ("error" in request) return c.json({ error: request.error }, 400)
    const home = options.launchRouting?.home
    // A project another server has open would not open here either, so the launch lands on the
    // dashboard and its notice names that server, rather than on a board that fails to load.
    const open = options.launchRouting?.open ?? ((dir: string) => {
      const project = resolveProject(dir, home)
      const other = projectServedElsewhere(project.stateDir, project.id)
      if (other !== undefined) throw new ProjectServedElsewhereError(project.name, other)
      return project
    })
    try {
      const landing = routeLaunch(request.dir, open, home)
      const notices = options.launchRouting?.notices?.(request) ?? [
        ...launchNotices(request, { home }),
        ...(await awayLaunchNotices(request, { port, ...(home ? { home } : {}) })),
      ]
      return c.json({ protocol: LAUNCH_ROUTE_PROTOCOL, ...landing, ...(notices.length > 0 ? { notices } : {}) })
    } catch (error) {
      // The folder is gone, or cannot be read at all: nothing to classify.
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400)
    }
  })

  // `frizz status`'s machine checks (away-check.ts): would this machine still reach a phone once you leave
  // it? Token-bound like the launch route: the answer describes this OS user's login service, power
  // settings and sign-ins. The launcher prints the lines as they come, so they change with a server release.
  app.post(frizzRoute(AWAY_ROUTE_PATH), async (c) => {
    const supplied = c.req.header(LAUNCH_TOKEN_HEADER)
    const held = [options.controlToken, options.machineToken].filter((token): token is string => !!token)
    if (!supplied || !held.some((token) => secretsMatch(supplied, token))) return c.text("Forbidden", 403)
    const request = parseAwayRouteRequest(await c.req.json().catch(() => undefined))
    if ("error" in request) return c.json({ error: request.error }, 400)
    const asked = { command: request.command ?? "npx frizz", port: request.port ?? port }
    const checks = await (options.awayChecks ?? ((ask) => machineChecks({ ...ask, ...(options.launchRouting?.home ? { home: options.launchRouting.home } : {}) })))(asked)
    return c.json({ protocol: AWAY_PROTOCOL, lines: renderAway(checks, { color: request.color === true }) })
  })

  // The R menu (remote-setup/route.ts): the launcher forwards the keys pressed in its terminal and writes
  // the screens answered here, so the menu changes with a server release. Token-bound like the launch
  // route, because an answer can ask the launcher to put the board on the internet.
  const remoteSetup = createRemoteSetupRoute(options.remoteSetup)
  app.post(frizzRoute(REMOTE_SETUP_PATH), async (c) => {
    const supplied = c.req.header(LAUNCH_TOKEN_HEADER)
    const held = [options.controlToken, options.machineToken].filter((token): token is string => !!token)
    if (!supplied || !held.some((token) => secretsMatch(supplied, token))) return c.text("Forbidden", 403)
    const answered = await remoteSetup.handle(await c.req.json().catch(() => undefined))
    return c.json(answered.body, answered.status as 200 | 400 | 404)
  })

  // Pictures AND videos (a ```lightbox gallery plays both), in byte ranges — see local-image.ts.
  // `&w=` asks for a shrunken copy (local-image-renditions.ts); restart-supervisor.ts answers the same query.
  app.get(frizzRoute("/local-image"), async (c) => {
    const rawPath = c.req.query("path")
    // One 404 for a remote caller's refusal, as for a missing file: the answer says nothing about the disk.
    // Thread the canonical path straight into the resolver so a symlink swap cannot race the gate.
    const effectivePath = accessIn(c) === "read-and-answer"
      ? remoteReadablePath(rawPath ?? "", remoteProjectDirs(ctx.project.dir))
      : rawPath
    if (accessIn(c) === "read-and-answer" && !effectivePath) return c.text("404", 404)
    const ifNoneMatch = c.req.header("if-none-match")
    const r = await resolveLocalImageRequest(effectivePath ?? undefined, c.req.header("range"), c.req.query("w"), { restore: restoreToolImage, cacheDir: options.pictureRenditionDir, fresh: (etag) => etagMatches(ifNoneMatch, etag) })
    if (r.status === 416) return c.body(null, 416, { "content-range": `bytes */${r.size}`, "accept-ranges": "bytes" })
    if (r.status === 400 || r.status === 404) return c.text(String(r.status), r.status)
    if (localImageNotModified(r, ifNoneMatch)) return c.body(null, 304, { etag: localImageEtag(r), "cache-control": localImageHeaders(r)["cache-control"] })
    // Hono answers a HEAD by running this handler and dropping the body, so open no file for one.
    const stream = c.req.method === "HEAD" ? null : localImageStream(r)
    if (!stream) return c.body(null, r.status, localImageHeaders(r))
    return c.body(Readable.toWeb(stream) as ReadableStream<Uint8Array>, r.status, localImageHeaders(r))
  })

  // A local file's bytes — a PDF inline for the reader's PDF view, an HTML page as a sandboxed tab of
  // its own, anything else as a download for a phone — behind the readers' own openable roots (local-file.ts resolveServedLocalFile). One 404 for
  // every refusal, so the route says nothing about what exists outside the gate. No byte ranges: the
  // PDF viewer reads the whole document off the navigation, and a download wants the whole file.
  app.get(frizzRoute("/local-file"), async (c) => {
    let file
    try {
      const rawPath = c.req.query("path") ?? ""
      const effectivePath = accessIn(c) === "read-and-answer"
        ? remoteReadablePath(rawPath, remoteProjectDirs(ctx.project.dir))
        : rawPath
      if (accessIn(c) === "read-and-answer" && !effectivePath) return c.text("404", 404)
      file = resolveServedLocalFile(effectivePath ?? "", openableFileRoots(ctx.project, registeredWorktreeRoots(ctx.storage)))
    } catch {
      return c.text("404", 404)
    }
    // A page opened in a tab goes to its own address with the key in it, so that it can load itself again.
    const { search } = new URL(c.req.url)
    if (file.html && isDocumentNavigation(c.req.header()) && !pageKeyHolds(ctx.project.stateDir, search)) {
      return c.redirect(withPageKey(ctx.project.stateDir, search))
    }
    // An HTML page is text, often a worker's mockup with its pictures inline as data URIs, and the board's
    // answers carry `no-transform`, so no proxy on the way compresses it either: brotli here, as the icon
    // route does an SVG. Read whole to do it, so only up to a size a read can hold. Every answer for such a
    // page says it varies with Accept-Encoding, the 304 and the uncompressed one too, so a cache keeps the
    // encodings apart (RFC 9110 §12.5.5).
    //
    // Every page is sent with page-sandbox.ts's script at its start. `feedback=1` is the page inside Frizz's own frame (web PageFeedbackPage): the same bytes with the script
    // that reports selections and typed feedback appended, so an entity of its own, always read whole.
    const feedback = file.html && c.req.query("feedback") === "1"
    const script = pageScript(file.html ? projectIconDataUri(ctx.project.id) : undefined)
    const compressible = file.html && file.size >= MIN_COMPRESS_BYTES && file.size <= LOCAL_FILE_COMPRESS_MAX_BYTES
    const { "content-length": fileLength, ...common } = localFileHeaders(file, script, feedback)
    const headers: Record<string, string> = { ...common, ...(feedback ? { etag: pageBridgeEtag(common.etag!) } : { "content-length": fileLength! }), ...(compressible ? { vary: "Accept-Encoding" } : {}) }
    if (etagMatches(c.req.header("if-none-match"), headers.etag!)) {
      const { "content-length": _length, ...unchanged } = headers
      return c.body(null, 304, unchanged)
    }
    // A HEAD runs this handler too, and an empty file has no span for createReadStream to express.
    if (c.req.method === "HEAD" || file.size === 0) return c.body(null, 200, headers)
    const encoding = compressible ? negotiateEncoding(c.req.header("accept-encoding")) : null
    if (feedback) {
      const body = withPageBridge(withPageScript(await readFile(file.path), script))
      return c.body(encoding ? compress(body, encoding) : body, 200, encoding ? { ...headers, "content-encoding": encoding } : headers)
    }
    if (encoding) {
      const { "content-length": _length, ...rest } = headers
      const body = compress(withPageScript(await readFile(file.path), script), encoding)
      return c.body(body, 200, { ...rest, "content-encoding": encoding })
    }
    // Bounded at the size the headers promised, so a file still being written cannot overrun its length.
    const stream = createReadStream(file.path, { start: 0, end: file.size - 1 })
    const body = file.html ? pipeline(stream, pageScriptInserter(script), () => {}) : stream
    return c.body(Readable.toWeb(body) as ReadableStream<Uint8Array>, 200, headers)
  })

  // MACHINE-SCOPED, not this project's: the rail draws every project on the machine, so it asks for
  // icons by project id and the answer must not depend on which board's app happens to answer. There
  // is no `<slug>` segment in the URL for exactly that reason, which also means it lands here on the
  // launching project's app (splitTenantRequest finds no known slug and falls through).
  //
  // A URL whose `v` is the icon's content hash names those bytes for good, so it is served from the
  // browser's cache at once on every load — `stale-while-revalidate` — while the revalidation goes out
  // behind it. That request still matters: it is what runs the lazy rescan (resolveProjectIcon), so an
  // icon committed later is still found. It costs a 304 when nothing changed. Until 2026-10-21 this was
  // a bare `max-age=300` with no validator, and `v` was the scan TIME, restamped by every rescan: each
  // load more than five minutes after the last, and every rescan, downloaded every icon again in full.
  //
  // A URL whose `v` is not the current hash — a card from before a change, or a project never scanned —
  // is revalidated every time instead, since the bytes it is answered with are not the ones it names.
  app.get(frizzRoute("/project-icon"), (c) => {
    const size = Number(c.req.query("s")) || undefined
    // `choice` is one of the icon picker's tiles (project-icon.ts projectIconChoices), by its path in the
    // project. Its `v` is that file's hash, so it caches as the icon's own URL does.
    const choice = c.req.query("choice")
    const r = choice !== undefined ? resolveProjectIconChoiceResponse(c.req.query("id"), choice, { size }) : resolveProjectIconResponse(c.req.query("id"), { size })
    // No icon: nothing to cache either, since one committed later must be found on the next load.
    if (r.status === 204) return c.body(null, 204, { "cache-control": "private, no-cache" })
    if (r.status !== 200) return c.text(String(r.status), r.status)
    const headers: Record<string, string> = {
      "content-type": r.contentType,
      "cache-control": c.req.query("v") === r.hash ? "private, max-age=300, stale-while-revalidate=2592000" : "private, no-cache",
      etag: r.etag,
      // An SVG icon is a file out of somebody's repository. It renders through <img>, where scripting
      // is already off; this makes that unconditional rather than a property of how it is embedded.
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff",
    }
    if (etagMatches(c.req.header("if-none-match"), r.etag)) return c.body(null, 304, headers)
    // An SVG is text and has no rendition, so compression is its size win: the logos on the maintainer's
    // machine shrink 3–6x as brotli (keyward's 2.8 KB to 0.5 KB). A PNG is compressed already. The
    // ETag is weak, so one tag serves either encoding.
    const encoding = r.contentType === "image/svg+xml" ? negotiateEncoding(c.req.header("accept-encoding")) : null
    if (encoding && r.body.byteLength >= MIN_COMPRESS_BYTES) {
      return c.body(compress(r.body, encoding), 200, { ...headers, "content-encoding": encoding, vary: "Accept-Encoding" })
    }
    return c.body(Uint8Array.from(r.body), 200, headers)
  })

  app.get(frizzRoute("/local-visualization"), (c) => {
    const row = ctx.storage.getSession(c.req.query("slug") ?? "")
    const r = resolveLocalVisualization(ctx.project.dir, row?.session_id, c.req.query("file"))
    if (r.status !== 200) return c.text(String(r.status), r.status)
    return c.html(r.body, 200, {
      "cache-control": "private, no-store",
      "content-security-policy": r.contentSecurityPolicy,
      "x-content-type-options": "nosniff",
      // Shown in the board's own iframe, so its own origin is the one page that may frame it.
      "x-frame-options": "SAMEORIGIN",
    })
  })

  // Attachment intake (attachment-intake.ts). The launcher answers a browser's upload itself, so this route
  // serves what the launcher passes on: a caller it would not answer for, a project it could not name, and every
  // upload through a launcher older than that split.
  for (const [path, route] of [["/attach", "whole"], ["/attach/piece", "piece"], ["/attach/commit", "commit"]] as const) {
    app.post(frizzRoute(path), async (c) => {
      const parsed = attachmentRequestBody(c.req.header("content-type"), new URL(c.req.url).searchParams, Buffer.from(await c.req.arrayBuffer()))
      if ("error" in parsed) return c.json({ error: parsed.error }, 400)
      const result = await intakeAttachment(ctx.project.stateDir, route, parsed.body)
      return c.json(attachmentAnswer(result), result.status)
    })
  }

  // Delta SSE — the FALLBACK board transport, for a page whose server has no /ws (api/sse.ts). The /ws
  // board channel carries deltas only and resumes from a board read over HTTP (app-socket.ts); SSE keeps
  // its connect keyframe, since it runs only where /ws is missing. The first frame is a FULL board
  // keyframe carrying the seq it corresponds to + the boot id; every subsequent bus event is a
  // per-thread delta (or a notify). A 10s heartbeat keeps the pipe warm.
  //
  // Ordering guarantee: we SUBSCRIBE FIRST and buffer, capture the keyframe, then flush. A publish that
  // fires while we assemble the keyframe (e.g. a cold-start rebuild that itself publishes) is therefore
  // never lost — buffered deltas are all ≤ the keyframe's seq (the keyframe reflects the latest committed
  // state), so the client's dup-guard drops them. Without this, a lost delta would force an immediate
  // resync on connect.
  //
  // A subscriber that stops reading (a suspended phone tab, a stalled relay leg) is closed once what waits
  // for it passes EVENTS_MAX_QUEUED_BYTES, as /ws closes one (app-socket.ts), and it reconnects to a fresh
  // keyframe. Until 2026-12-17 every delta queued for it in this process for as long as it stayed
  // connected: SSE is what the page falls back to when /ws does not answer, so the server's own stalls
  // opened the most such streams (plans/server-memory-2026-12.md).
  app.get(frizzRoute("/events"), (c) =>
    streamSSE(c, async (stream) => {
      // Teardown is registered before the first await: a client gone while the keyframe is read would
      // otherwise abort before anything listened, and leave its bus subscription and heartbeat behind.
      let unsubscribe = () => {}
      let heartbeat: ReturnType<typeof setInterval> | undefined
      const ended = new Promise<void>((resolve) =>
        stream.onAbort(() => {
          unsubscribe()
          clearInterval(heartbeat)
          resolve()
        }),
      )

      // Every frame goes through one chain, so frames reach the client in the order they were sent
      // without any of them being awaited, and `queued` is what the client has yet to take.
      let id = 0
      let queued = 0
      let tail: Promise<void> = Promise.resolve()
      const write = (message: { data: string; event?: string; id?: string }): void => {
        const bytes = message.data.length + (message.event?.length ?? 0) + 32
        if (stream.aborted) return
        // A frame bigger than the cap still goes out when nothing waits ahead of it: a board whose keyframe
        // alone passed it would otherwise be closed on every connect.
        if (queued > 0 && queued + bytes > EVENTS_MAX_QUEUED_BYTES) {
          stream.abort()
          return
        }
        queued += bytes
        const settle = () => { queued -= bytes }
        tail = tail.then(() => stream.writeSSE(message)).then(settle, settle)
      }
      const send = (event: unknown) => write({ data: JSON.stringify(event), id: String(id++) })

      let flushed = false
      const buffer: ServerEvent[] = []
      unsubscribe = ctx.bus.subscribe((event) => {
        if (flushed) send(event)
        else buffer.push(event)
      })

      try {
        // The board and its seq read together: a refresh landing between two separate reads would
        // label the board with a seq one delta off, and the client's dup-guard would then drop a delta
        // it needed or apply one it already had.
        const { board, seq } = await ctx.board.snapshotState()
        send({ type: "board", board: windowBoard(board), seq, bootId: ctx.bootId })
      } catch {
        // board not ready — a buffered/live bus publish will deliver the first delta instead
      }
      if (stream.aborted) return
      flushed = true
      for (const event of buffer) send(event)
      buffer.length = 0

      heartbeat = setInterval(() => write({ event: "heartbeat", data: "" }), 10000)
      await ended
    }),
  )

  mountRouter(app, frizzRoute("/rpc"), createRouter(ctx), remoteGate({
    audit: ctx.audit,
    project: gateProject,
    questionSpec: (slug, id) => {
      const row = ctx.storage.getThreadQuestion(id)
      return row && row.thread_slug === slug ? { spec: row.spec } : undefined
    },
    mayRead: mayReadRemotely,
  }))
  return app
}
