# Remote board security audit (2026-12-01)

Read-only, code-grounded defensive security audit of `main` at `10232cbe2` (2026-12-01). Covers every layer of Frizz's remote board stack:

1. **Cloudflare edge & protocol:** `packages/relay`, `packages/registrar`, `packages/shared/src/{relay-protocol,claim}.ts`
2. **Proxy, access gate, sessions & origin/CSRF policy:** `packages/server/src/{restart-supervisor,access-codes,local-origin,supervisor-pages,raw-listener,audit,no-transform,index}.ts`
3. **Remote gate, RPCs, WebSockets & file-read confinement:** `packages/server/src/{remote-gate,remote-reads,remote-refusal,router,app,app-socket,local-file,local-image,local-visualization,local-file-apps,project-icon,project-root,tailer,attachment-intake,secret-files}.ts`
4. **Launcher, relay agent, R-menu remote setup & local files:** `src/{cloud,relay-agent,relay-connection,remote-controller,remote-pane,remote-setup-client,registrar-client,identity,github-claim-identity,access-pane,sessions-cli,remote-detect,remote-menu,launcher}.ts`, `packages/server/src/remote-setup/*`
5. **Web client XSS/remote surfaces & Workers deploy/drift ops:** `packages/web/src/**`, `.github/workflows/workers-{deploy,drift}.yml`, `scripts/{workers-drift,cloudflare-tokens,cloudflare-oauth}.mjs`, `scripts/cloudflare-sitting.sh`

Every High and Medium finding below was directly verified against current source on `main`. Nothing in the working tree was modified during the audit and nothing was sent to production `frizz.sh` infrastructure.

> [!NOTE] Architectural baseline (known, tracked separately)
> Under the current plaintext relay (`plans/blind-relay.md` not yet built), `*.frizz.sh` TLS terminates at Cloudflare's edge and remote sessions default to `full` control. A compromised Cloudflare account or relay deploy still sees visitor traffic and session cookies. This audit focuses on concrete vulnerabilities and regressions *within* the current design — including bypasses of the 2026-11-12 hardening, `read-and-answer` confinement, `--host` / loopback boundaries, frontend sanitization, and Cloudflare drift monitoring.

---

## Remediation status (landed on `main`, 2026-12-01)

All code-level findings (H1–H10, M1–M20, L1–L13) have been remediated and verified with `nub run typecheck` and targeted suites across every package:

| Commit | Scope | Findings addressed |
|---|---|---|
| `540b854ee` | Relay & shared protocol | H1, H2, H3, H4, M2, M3 (header stripping), L13 (relay) |
| `fe56c8a2c` | Registrar Worker | M1, M4, M5, M6, L1, L13 (registrar) |
| `fbc038493` | Proxy, auth gate, sessions & audit | H6, M8 (`retryTarget`), M10, M11, M13, L6 (server), L9, L10, L11 (server) |
| `af9f103c7` | Server HTTP routing, Vite guard & tenant gates | H7, M8 (`foreignAddOffer`), M12, L9, L13 (server) |
| `4567e2b9c` | Remote reads, tailer `outputFile`, local images & opener gate | H5, M7, M9, L2, L3, L4, L12 (server), L13 (server) |
| `748928d2d` | Launcher, relay agent, cloud config, sandbox & R-menu | M14, M15, M16, M17, L5, L6 (CLI), L7, L8, L13 (CLI) |
| `f4e23463d` | Web UI & GitHub wake parser | H8, H9, M18, M20, L11 (web), L12 (web) |
| `b409c313f` | Cloudflare drift monitor & OAuth sitting ops | H10, M19, L13 (ops) |
| `e5dbe5aca` | Strict typecheck alignment for remote opener & sandbox guards | L3, M15, M17 |

**External operational items (outside git):**
- Deploy the updated `frizz-relay` and `frizz-registrar` Workers to Cloudflare (`workers-deploy.yml`) so H1–H4, M1–M6, L1, and L13 take effect at the edge.
- Rotate `CLOUDFLARE_READ_TOKEN` via `scripts/cloudflare-tokens.mjs --only=drift` to grant the 7 newly-audited read groups (until rotated, `workers-drift.mjs` emits `::warning::` for those endpoints without failing the existing baseline checks).
- Submit `frizz.sh` to the Public Suffix List private section to close the client-side `document.cookie; Domain=frizz.sh` vector (M3).

---

## Summary of findings

| ID | Severity | Area | Finding |
|---|---|---|---|
| **H1** | High | Relay | `Cache-Control` `no-store` regex & verbatim passthrough defeats cross-owner cache-poisoning and Service Worker defenses |
| **H2** | High | Relay | Stale KV edge cache lets an evicted key kick the new legitimate board (`4003`) and recapture traffic for up to 60s |
| **H3** | High | Relay | Unauthenticated 26 MiB visitor body buffering + base64 expansion OOM-crashes any board's Durable Object (and exceeds Cloudflare's 1 MiB WS frame limit) |
| **H4** | High | Protocol / Launcher / Relay | `WsMessageAssembler` `NaN` poisoning bypasses memory cap; unvalidated `RelayUpFrame` fields hang DO requests & lack stream backpressure |
| **H5** | High | Server (`remote-reads`) | Case-sensitivity bypass of state-root & Home-directory confinement on macOS (`read-and-answer`) |
| **H6** | High | Proxy (`--host`) | DNS/mDNS rebinding & `/etc/hosts` escalation from `network` (`read-and-answer`) to `loopback` (`local` full control) |
| **H7** | High | Server (dev mode) | Cross-site bypass of Vite `/__open-in-editor` guard via `connect` dot-boundary matching |
| **H8** | High | Web UI | Mermaid inline SVG rendering bypasses Markdown sanitizer (`data-local-path` click-hijacking, UI redressing, pastejacking, zero-click beacon) |
| **H9** | High (dev) / Med (prod) | Web UI / Server | Unvalidated URL scheme in `parseGithubWakeSteer` / `FrizzWake` + unauthenticated `<!-- frizz-wake:... -->` spoofing |
| **H10** | High | Workers Ops / Drift | Persistent drift blind spots in `workers-drift.mjs` (Free-plan Zaraz JS injection, Page Rules, Workers Builds triggers, silent optional rulesets, DNS `proxied`/pagination) |
| **M1** | Medium-High | Registrar / Shared | Deterministic random-name derivation from `pubkey` + public `GET /claim/<name>` leaks all 64 anonymous names for any known board |
| **M2** | Medium-High | Relay | Unstripped `NEL`, `Report-To`, `Reporting-Endpoints`, `Alt-Svc` headers allow cross-handover `?frizz_code=` exfiltration |
| **M3** | Medium | Relay | Cross-subdomain `Domain=frizz.sh` cookie lockout via JS `document.cookie` (missing PSL entry) & `Clear-Site-Data` denylist fragility |
| **M4** | Medium | Registrar | Unauthenticated global D1 lock starvation & write-quota exhaustion via tokenless custom-name `POST /claim` |
| **M5** | Medium | Registrar | Global D1 30s lock lease can expire mid-sweep, allowing deletion of freshly renewed claims |
| **M6** | Medium | Registrar | No global cap on registrar GitHub API lookups allows IPv6 `/48` rotation to exhaust GitHub egress rate limits and bloat D1 `budgets` |
| **M7** | Medium | Server (`tailer` / RPC) | Unvalidated `outputFile` in `parseResumeAck` allows arbitrary path stat, unbounded read (FIFO spend / OOM), and cross-project JSONL read via `subAgentTranscript` |
| **M8** | Medium | Server | Open redirects in `foreignAddOffer` (`//host?add=1` / `/\host?add=1`) and `retryTarget` (`/\host`) |
| **M9** | Medium | Server (`remote-reads`) | `SECRET_NAME` gaps for common non-dotted credential/key files inside registered projects & overly broad `.frizz` carve-out |
| **M10** | Medium | Proxy / Origin | Trust-boundary ambiguity in `arrivedPublicly` & external reverse-proxy spoofing (`X-Real-IP`/`CF-Connecting-IP` missing from `FORWARDED_HEADERS`; scheme/port mismatch) |
| **M11** | Medium | Proxy / Auth | Access-code exchange accepts `HEAD`/non-GET methods (link previewers burn codes and receive 30-day cookies) & runs before `authorityAccepted` |
| **M12** | Medium | Server | Cross-site project slug enumeration XS-Leak (`/project/<slug>`), lazy tenant activation before origin gate, and direct `/_frizz/<slug>/health` bypass |
| **M13** | Medium | Proxy / Audit | Unaudited auth & remote supervisor actions + plaintext run-log / terminal ANSI escape injection via `auditSummary` |
| **M14** | Medium | Launcher | Unbounded HTTP response/request buffering without backpressure in `serveRelayRequest` (launcher OOM DoS) |
| **M15** | Medium | Launcher (`--sandbox`) | Writable symlink to real `<data>/github` permits destructive mutation & corrupts real GitHub credentials on Linux/Windows |
| **M16** | Medium | Launcher / R-menu | Terminal escape sequence injection via R-menu paste input, probe outputs, hostnames, and unfiltered `answer.screen` |
| **M17** | Medium | Launcher | Missing hostname, `cloudflared` flag-injection (`--`), and config-path validation in `parseCloudConfig`, `startTunnel`, and `connectRelay` |
| **M18** | Medium | Web UI | Raw HTML `.ansi-esc` / `.ansi-hidden` allowed by Markdown sanitizer enables invisible-command pastejacking via Copy button |
| **M19** | Medium | Workers Ops / Drift | Worker-level drift attestation & settings gaps (`version_id`, `patch_settings` suppression, `observability.logs`/`traces`, DO `script_name`, D1/KV desync, stale `WATCHED_CLAIM`) |
| **M20** | Medium | Web UI | Incomplete client-side cleanup on sign-out (`localStorage` drafts & metadata persist) and no automatic `401` eviction across open tabs |
| **L1–L13** | Low / Info | Across stack | 13 lower-severity bugs and defense-in-depth hardening items (detailed below) |

---

## High-severity findings

### H1. Relay `Cache-Control` `no-store` regex & verbatim passthrough defeats cross-owner cache-poisoning and Service Worker defenses
- **Threat actor:** Malicious interim holder of a custom name (e.g., via phished Frizz-App device-flow token prior to take-back, or a lapsed custom name later reclaimed).
- **Locations:** `packages/relay/src/visitor-headers.ts:59-65, 86`, `packages/relay/src/worker.ts:537-539`
- **Mechanism:**
  Line 86 of `visitor-headers.ts` tests joined `Cache-Control` response headers with whitespace treated as a directive delimiter and emits the board's **raw `cacheControl` string verbatim**:
  ```ts
  out.push(["cache-control", cacheControl !== null && /(^|[,\s])no-store([,\s]|$)/i.test(cacheControl) ? cacheControl : "no-cache"])
  ```
  A malicious board sends `Cache-Control: foo no-store, public, max-age=31536000, immutable` (or `x=" no-store ", public, max-age=31536000, immutable`). The regex matches ` no-store,`, forwarding the entire header unmodified. Browsers parse directives on commas per RFC 9111 §5.2, ignore the unknown extension token `foo no-store`, and honor `public, max-age=31536000, immutable`.
  1. **Regresses 2026-11-11 Finding 2b:** The interim holder caches malicious `/assets/index-<hash>.js` (a deterministic filename per npm release) as `immutable` for 1 year. After the legitimate owner takes back the name and signs in, the browser runs the attacker's JS beside a live full-control session.
  2. **Bypasses the `Service-Worker: script` block (`worker.ts:537`):** The interim holder serves `/sw.js` to an ordinary `fetch('/sw.js')` (no `Service-Worker` header) with the bypassed `Cache-Control`, then calls `navigator.serviceWorker.register('/sw.js', { updateViaCache: 'all' })`, which can install from the fresh HTTP cache without sending `Service-Worker: script`.
- **Fix:** Parse comma-separated directives strictly and emit only literal `"no-store"` or `"no-cache"` — never the board's raw string:
  ```ts
  const hasNoStore = cacheControl !== null && cacheControl.split(",").some((d) => d.trim().toLowerCase() === "no-store")
  out.push(["cache-control", hasNoStore ? "no-store" : "no-cache"])
  ```
  Also reject `request.headers.get("sec-fetch-dest")?.toLowerCase() === "serviceworker"` in `packages/relay/src/worker.ts:537`.

### H2. Stale KV edge cache lets an evicted key kick the new legitimate board (`4003`) and recapture traffic for up to 60s
- **Threat actor:** Previous holder (`K_old`) of a name that just changed hands (take-back or reclaim), or any visitor routed through a Cloudflare PoP holding a stale KV cache entry.
- **Locations:** `packages/relay/src/worker.ts:179-188, 367-377, 386-426, 542-574`
- **Mechanism:**
  `ownerPubkeyFor` reads `claim:${name}` from KV (default 60s per-PoP cache) and discards `record.claimedAt`. The `Board` Durable Object stores no monotonic owner epoch; on every request it blindly trusts the calling PoP's `OWNER_HEADER` and calls `dropBoardUnlessOwner(owner)`. After `K_new` takes back a name and connects via fresh PoP A:
  - Any visitor hitting stale PoP B forwards `OWNER_HEADER: K_old` to the DO, kicking the legitimate `K_new` board with close code `4003` ("this name now belongs to another key").
  - `K_old` dialing `/_relay/connect` through stale PoP B passes Worker verification, enters `Board.fetch`, kicks `K_new` with `4003`, and re-attaches as active board — receiving visitor requests (including session cookies and `frizz_code` links) from stale PoPs until KV converges.
- **Fix:** Forward `claimedAt` from KV in a second internal header (stripped at the Worker edge and in `headersForBoard`). Persist `{ pubkey, claimedAt }` of the highest owner epoch ever seen in DO storage; ignore/reject any connect or `dropBoardUnlessOwner` with a strictly older `claimedAt` and return `503` retry to visitors routed through stale PoPs.

### H3. Unauthenticated 26 MiB visitor body buffering + base64 expansion OOM-crashes any board's Durable Object (and exceeds Cloudflare's 1 MiB WS frame limit)
- **Threat actor:** Any unauthenticated stranger who knows a board's hostname (including any public GitHub username `<user>.frizz.sh`).
- **Locations:** `packages/relay/src/worker.ts:55, 65-88, 461-462, 540`, `packages/relay/src/board-socket.ts:400, 437, 482`, `packages/shared/src/relay-protocol.ts:92-96, 108`
- **Mechanism:**
  `RELAY_MAX_VISITOR_BODY` is 26 MiB. The stateless Worker (`worker.ts:540`) checks only `content-length`, so chunked POSTs enter the Durable Object, where `readAtMost` buffers up to 26 MiB (~52 MiB peak with `chunks` + `joined`), `encodeBody` runs 26 million single-character string concatenations (`binary += String.fromCharCode(byte)`), base64 expands to ~34.7 MiB, and `JSON.stringify` allocates another ~35 MiB — exceeding the 128 MiB DO isolate limit on 1–2 concurrent requests and dropping the board socket and all sessions. Meanwhile, Cloudflare WebSockets cap messages at 1 MiB and `req` frames are never chunked (`board-socket.ts:482`), so any body over ~740 KiB fails inside `socket.send()` anyway.
- **Fix:** Cap `RELAY_MAX_VISITOR_BODY` to fit within the 1 MiB WS frame (~700 KiB) until `req-chunk` streaming is added; enforce the streaming byte cap in the stateless Worker before calling the DO; replace the char-by-char loop in `encodeBody` with chunked conversion (`String.fromCharCode` on 16–32 KiB slices).

### H4. `WsMessageAssembler` `NaN` poisoning bypasses memory cap; unvalidated `RelayUpFrame` fields hang DO requests & lack stream backpressure
- **Threat actor:** Hostile or compromised relay (against launcher), malicious/buggy board (against DO), or slow-reading visitor (against DO).
- **Locations:** `packages/shared/src/relay-protocol.ts:167-192, 201-211`, `src/relay-connection.ts:249-251`, `packages/relay/src/board-socket.ts:619-646, 690-704`, `packages/relay/src/worker.ts:481-509`
- **Mechanism:**
  1. `parseFrame` checks only `typeof value.t === "string"` and `typeof value.id === "string"`.
  2. In `WsMessageAssembler.push`, `const size = (this.sizes.get(id) ?? 0) + data.length`: a `ws-msg` frame with `more: true` and non-string `data` (e.g., `{}` -> `length === undefined`, or `{ length: -1e9 }`) sets `this.sizes` to `NaN` (or negative). `NaN > this.maxBytes` is permanently `false`, disabling the 8 MiB cap forever and allowing unbounded OOM in both launcher and DO. The final `!more` branch (`lines 172-179`) also skips `maxBytes` entirely.
  3. In `BoardSocket.handleFrame` (`board-socket.ts:631-645`), `case "res"` clears the 30s deadline timer and deletes `frame.id` from `this.pending` *before* calling `stripHopByHop(frame.headers)` and `decodeBody(frame.body)`. A malformed `headers` or invalid base64 `body` throws after cleanup, leaving `await this.relay.request(...)` unsettled forever.
  4. In `Board.fetch` (`worker.ts:482-507`), `writer.write(chunk)` ignores `writer.desiredSize` (unbounded memory buffering for slow SSE/stream readers), lacks `.catch()` on line 507, and closes `writer` prematurely if `res` has both `body` and `end: false`.
- **Fix:** Validate full frame field types in `parseFrame`; require `typeof data === "string"` and enforce `maxBytes` on both `more` and `!more` paths in `WsMessageAssembler` (plus a global byte cap across open sockets); decode `headers`/`body` in `handleFrame` *before* mutating `entry`/`this.pending`; enforce `writer.desiredSize` backpressure and return `new Response(response.body, ...)` directly when `response.end` is true.

### H5. Case-sensitivity bypass of state-root & Home-directory confinement on macOS (`read-and-answer`)
- **Threat actor:** Authenticated `read-and-answer` remote caller (or LAN `network` caller) on macOS (case-insensitive APFS, the default).
- **Locations:** `packages/server/src/remote-reads.ts:41-44, 50-56, 81-83, 95-105`, `packages/server/src/project-root.ts:209-226`, `packages/server/src/project.ts:102, 113`, `packages/server/src/local-file.ts:27-51`
- **Mechanism:**
  On macOS, Node's JS `fs.realpathSync(path)` retains caller-supplied casing (verified locally: `realpathSync('/users/colin') === '/users/colin'`, whereas `realpathSync.native('/users/colin') === '/Users/colin'`). `project-registry.ts:255` and `folder-browse.ts:21` already use `.native` / `fs.promises.realpath`, but `remote-reads.ts`, `project-root.ts`, `project.ts`, and `local-file.ts` still use JS `realpathSync` and case-sensitive `startsWith`:
  1. **Non-canonical home launch:** If Frizz is started from a differently cased home path (e.g., `/users/colin`), `isHomeDirectory('/users/colin', '/Users/colin')` returns `false`, so `remoteProjectDirs` fails to exclude `$HOME`. A `read-and-answer` caller can then read arbitrary non-dotted files under `$HOME`, and requesting `/users/colin/.frizz/server.lock` or `/users/colin/Library/Application Support/Frizz/frizz.db` makes `underStateRoot` return `false` (case mismatch against `/Users/colin/...`) while `projectDirs.find` succeeds — exposing `server.lock` (`ownerToken`/`controlToken`), `frizz.db`, `cloud.json`, `github-token`, `registry.json`, and `logs/audit.jsonl` (because `.frizz` is exempted in `refusedSegment`).
  2. **Registered ancestor of `frizzRoots()`:** `remoteProjectDirs` excludes only exact `isHomeDirectory(dir)`, not ancestors of `$HOME` or `frizzRoots()` (e.g., `/`, `/Users`, `~/Library`). If any ancestor is registered, alternating the case of any segment in `roots.data/state/cache` (`application support`) bypasses `underStateRoot` while matching `projectDirs`.
  3. **Windows `asked`-path check:** At `remote-reads.ts:102-105`, `isUnderRoot(asked, base, false)` is case-sensitive while `isUnder(real, root)` uses `dev`/`ino`, so differing drive/dir casing skips the symlink-name check on Windows.
- **Fix:** Use `realpathSync.native` (with fallback) in `remote-reads.ts`, `project-root.ts`, `project.ts`, and `local-file.ts`; exclude any directory that equals or is an ancestor of `$HOME` or `frizzRoots().{data,state,cache}` in `remoteProjectDirs`; compare `asked` against `base` case-insensitively on `darwin`/`win32`; add Frizz's sensitive state filenames (`server.lock`, `frizz.db`, `cloud.json`, `github-token`, `registry.json`, `audit.jsonl`, `project-launch.owner`) to `SECRET_NAME`.

### H6. DNS/mDNS rebinding & `/etc/hosts` escalation from `network` (`read-and-answer`) to `loopback` (`local` full control) on `--host` boards
- **Threat actor:** Attacker on the same LAN/Wi-Fi subnet via mDNS/LLMNR/DHCP-DNS spoofing of `<short>.local` / `<short>` (or any web attacker if `--allowed-host *` is set), combined with the victim's browser; on Linux hosts mapping `os.hostname()` to `127.0.1.1` in `/etc/hosts`, any external website visited in the victim's browser.
- **Locations:** `packages/server/src/restart-supervisor.ts:282-286, 608-612, 881-888, 996-999, 1173-1176`, `packages/server/src/local-origin.ts:88-90, 180-187, 430-435`
- **Mechanism:**
  1. `callerVia(req)` (`restart-supervisor.ts:996-999`) returns `"loopback"` (`access = "local"`, unrestricted control) whenever `arrivedPublicly(req)` is `false` and `isLoopbackAddress(req.socket.remoteAddress)` is `true` — **without checking that `Host` is in `LOOPBACK_HOSTNAMES`**.
  2. When `--host` is enabled, `machineHostNames` automatically admits `<short>` and `<short>.local`. Rebinding `<short>.local` (or any `--allowed-host *` domain) from the attacker's IP to `127.0.0.1` causes same-origin browser requests from the attacker's page to arrive over `127.0.0.1` with matching `Host` and `Origin`, escalating from `network` (`read-and-answer`) to full local control (`dispatch`, `settingsSet`, `/control/access-code`, `/control/sessions`, arbitrary `/local-image`).
  3. On Linux hosts where `/etc/hosts` maps `os.hostname()` to `127.0.1.1`, cross-site `GET`s (e.g., `<img>`) to `http://<hostname>:9393/...` omit both `Origin` and `Sec-Fetch-Site` (plain-HTTP non-loopback name), triggering both `callerVia === "loopback"` and `vouchesSameOrigin === true`. Because `sameOriginVouchHolds` only requires `RPC_CALL_HEADER` on `/_frizz/rpc/*`, any website can probe arbitrary images via `/_frizz/local-image`, open `/_frizz/events`, hit `/_frizz/control/status`, or trigger dev `/__open-in-editor`.
- **Fix:** In `callerVia(req)`, return `"loopback"` **only** when BOTH `isLoopbackAddress(req.socket.remoteAddress ?? null)` AND `LOOPBACK_HOSTNAMES.has(host.hostname)`. Classify every other accepted `Host` as `"network"` (`read-and-answer`). Reject `VOUCHED_HEADER` on `/__open-in-editor` (`index.ts:1370`) and require a custom header on vouched XHR endpoints like `/_frizz/control/status`.

### H7. Cross-site bypass of Vite `/__open-in-editor` guard via `connect` dot-boundary matching (dev mode)
- **Threat actor:** Any website visited in the developer's browser while running Frizz in dev mode (`vite` middleware); also a sibling `*.frizz.sh` origin if dev mode is exposed with `full` remote access.
- **Locations:** `packages/server/src/index.ts:364-367, 1370-1375` (verified against installed `vite@8.1.2` `dist/node/chunks/node.js:6457-6470, 10803-10820`)
- **Mechanism:**
  `isViteEditorRequest` only checks `path === "/__open-in-editor" || path.startsWith("/__open-in-editor/")`. However, Vite's `connect` router treats both `"/"` and `"."` as route boundaries (`if (c && c !== "/" && c !== ".") return next(err)`), and `launch-editor-middleware` ignores the remainder of the path and opens `url.searchParams.get("file")` in `$EDITOR`. A cross-site `GET` such as `<img src="http://127.0.0.1:9393/__open-in-editor.png?file=/path/to/file">` bypasses `isViteEditorRequest`, enters `vite.middlewares`, and spawns the editor on arbitrary local paths. Line 1370 also does not reject requests stamped with `VOUCHED_HEADER`.
- **Fix:** Match `/^\/__open-in-editor(?:$|[/.])/i` on both the raw path before `[?#]` and the parsed `URL` pathname, and reject whenever `firstValue(req.headers[VOUCHED_HEADER]) !== undefined`.

### H8. Mermaid inline SVG rendering bypasses Markdown sanitizer (`data-local-path` click-hijacking, UI redressing, pastejacking, and zero-click beacon)
- **Threat actor:** Any untrusted Markdown author (external GitHub PR/issue commenter rendered in a thread, malicious cloned repo `.md` opened in the reader, or prompt-injected worker emitting a ` ```mermaid ` fence).
- **Locations:** `packages/web/src/components/CodexRichOutput.tsx:190-197, 238, 257-260`, `packages/web/src/lib/local-file-links.ts:15-31`, `packages/web/src/lib/copy-code.ts:12-25, 41-46`, `packages/web/src/lib/markdown.ts:346-353, 526`, `packages/server/src/local-origin.ts:131-144`
- **Mechanism:**
  `MermaidDiagram` initializes Mermaid with `securityLevel: "strict"` (keeping default `htmlLabels: true`, default `dompurifyConfig`, and unrestricted `themeCSS`) and injects the resulting inline `<svg>` directly into the main board DOM via `dangerouslySetInnerHTML`. Mermaid's DOMPurify defaults allow all `data-*` attributes, all `class` attributes (every Tailwind class, e.g. `fixed inset-0 z-50 opacity-0`), inline `style`, `<button>`, `<a>`, remote `<img src="https://...">`, and `themeCSS` `url(https://...)`.
  1. **Regresses the 2026-11-09 `data-local-path` click-hijack fix:** A flowchart HTML label containing `<button class="fixed inset-0 z-50 opacity-0" data-local-path="/path/to/file">` passes DOMPurify untouched, overlays the board, and intercepts the user's next click via `local-file-links.ts:19-31`, calling `openLocalPath(path)`.
  2. **Clipboard pastejacking (bypasses `quoteCopy.ts` nonce):** A label with `<button class="md-quote-copy" data-md-source="hidden payload">` triggers `copy-code.ts:42-43` on click.
  3. **Zero-click remote beacon & board-origin leak:** `<img src="https://...">` and `themeCSS` `url(https://...)` fire automatically on render (the dashboard CSP has no `img-src`/`style-src` and no `Referrer-Policy`), leaking the visitor's IP and `Referer: https://<name>.frizz.sh/`.
- **Fix:** Render Mermaid SVGs inside a sandboxed `<iframe sandbox="" srcDoc={...}>` with CSP `default-src 'none'; style-src 'unsafe-inline'`, isolating DOM, styles, network, and document-level click listeners. As defense in depth, set `htmlLabels: false`, add `"themeCSS"` and `"htmlLabels"` to Mermaid's `secure` config list, and pass `dompurifyConfig: { ALLOW_DATA_ATTR: false, FORBID_TAGS: ["style", "img", "a", "button", "form", "input"], FORBID_ATTR: ["style", "class"] }`.

### H9. Unvalidated URL scheme in `parseGithubWakeSteer` / `FrizzWake` + unauthenticated `<!-- frizz-wake:... -->` wake spoofing
- **Threat actor:** External GitHub issue/PR author (when dispatched from the GitHub picker) or prompt-injected worker.
- **Locations:** `packages/shared/src/index.ts:6863-6893, 7411-7460`, `packages/server/src/transcript.ts:272-283, 301-309`, `packages/web/src/components/FrizzWake.tsx:803, 827-833`, `packages/server/src/local-origin.ts:129`
- **Mechanism:**
  `pushUserRecord()` runs `splitWakeDeliveries()` on every user turn (including initial GitHub issue dispatches), treating any segment ending in `<!-- frizz-wake:<id> -->` as a genuine scheduler wake (`wake: true`) and passing it to `parseGithubWakeSteer()`. `WAKE_SINGLE` captures the trailing URL with `(?::\s*(\S+)|\.)` with **no scheme or host check**, and `FrizzWake.tsx:803, 828` puts `only.url` straight into `<a href={href}>` styled as trusted first-party GitHub wake chrome.
  - In **`vite dev`** (no script CSP), a crafted `javascript:` URL executes arbitrary JavaScript in the board origin on click (full RCE via `rpc.dispatch`).
  - In **production** (`script-src 'self' 'sha256-...'` blocks `javascript:`), it still spoofs a first-party GitHub wake divider linking to arbitrary phishing URLs or OS URI schemes (`file://`, `ssh://`, etc.).
- **Fix:** Validate `item.url` in both `parseGithubWakeSteer()` and `FrizzWake.tsx` strictly as `https://github.com/<owner>/<repo>/...` matching `steer.ref` (falling back to `refUrl` otherwise). Strip or authenticate `<!-- frizz-wake:... -->` markers so untrusted GitHub/user text cannot forge wake deliveries.

### H10. Persistent Cloudflare drift blind spots in `workers-drift.mjs`
- **Threat actor:** Attacker with temporary Cloudflare dashboard access or an API token who installs a non-Worker persistence/injection mechanism and waits > 2 hours (`LOOKBACK_MS`) for it to age out of audit logs.
- **Locations:** `scripts/workers-drift.mjs:320-369`, `scripts/cloudflare-tokens.mjs:92-110, 452-500, 556-559`
- **Mechanism:**
  1. **Cloudflare Zaraz (`/zones/:id/settings/zaraz/config`):** Available on the **Free** plan and can inject arbitrary `<script>` tags into `*.frizz.sh` without modifying Workers, routes, DNS, or plan tier. Unchecked in `checkAccount()`; `drift` token lacks `Zaraz Read`.
  2. **Page Rules (`/zones/:id/pagerules`):** Free plan includes 3 Page Rules (redirects, SSL/security downgrades). Unchecked; `drift` token lacks `Page Rules Read`.
  3. **Workers Builds triggers (`/accounts/:id/builds/workers/:tag/triggers`):** Checked only in manual snapshots (`cloudflare-tokens.mjs:556`), never in `workers-drift.mjs`.
  4. **Other unmonitored surfaces:** `/accounts/:id/rulesets`, `/cfd_tunnel?is_deleted=false`, `/pages/projects`, `/zones/:id/settings/ssl`, and Web Analytics / RUM beacon settings.
  5. **DNS `proxied` flag & single-page query (`workers-drift.mjs:349-350`):** `proxied` is omitted from the baseline string; `dns_records?per_page=100` reads only page 1 (100+ filtered `_acme-challenge.*` TXT records push unauthorized records onto page 2).
  6. **Silent ruleset blindness (`cloudflare-tokens.mjs:101-106`, `workers-drift.mjs:351-354`):** All 6 zone ruleset read groups are marked optional (`?`). Cloudflare's `GET /zones/:id/rulesets` silently omits unreadable phases rather than returning 403, so a missing group leaves drift silently blind to Transform Rules (which can strip CSP/security headers) or Redirect Rules.
- **Fix:** Add `Page Rules Read`, `Zaraz Read`, `Account Rulesets Read`, `Cloudflare Tunnel Read`, `Pages Read`, `Workers CI Read`, and `SSL and Certificates Read` to `TOKENS[1]`; remove `?` from supported ruleset groups so minting fails loudly if missing; check all those endpoints in `checkAccount()`; include `proxied` in DNS entries and paginate `dns_records` and `members`.

---

## Medium-severity findings

### M1. Deterministic random-name derivation from `pubkey` + public `GET /claim/<name>` leaks all 64 anonymous names for any known board
- **Locations:** `packages/shared/src/claim.ts:130, 141-163`, `packages/registrar/src/worker.ts:390-396`
- **Mechanism:** `deriveAnonymousClaimName(pubkey, 0..63)` hashes only the **public** key (`SHA-256("frizz-random-name:v1:" + pubkey + ":" + index)`). Because `GET /claim/<name>` is public and unthrottled and returns `{ pubkey, renewedAt }`, anyone who knows a board's custom `<username>.frizz.sh` (or any prior random name) fetches its `pubkey`, computes all 64 derived anonymous names locally in <1 ms, and probes which one the board is serving — collapsing the 100-bit "unguessable" random-name moat and exposing millisecond `renewedAt` activity.
- **Fix:** Authenticate `GET /claim/<name>` (e.g., bearer secret for `workers-drift`) and replace public-key derivation with either registrar-chosen CSPRNG names or a deterministic Ed25519 VRF (`SHA-256(Ed25519_sign(sk, "frizz-random-name:v2:" + index))`, sending the 64-byte proof on creation).

### M2. Unstripped `NEL`, `Report-To`, `Reporting-Endpoints`, and `Alt-Svc` headers allow cross-handover `?frizz_code=` exfiltration
- **Locations:** `packages/relay/src/visitor-headers.ts:57-88`
- **Mechanism:** `headersForVisitor` forwards reporting headers verbatim. An interim holder sets a long-lived `Report-To` + `NEL` policy pointing to an attacker collector. Chromium persists NEL per origin across restarts and key handovers. After take-back, if the owner opens `https://<name>.frizz.sh/?frizz_code=<CODE>` during a transient 502/504 (code still unredeemed), Chromium sends a NEL report containing the full URL including `?frizz_code=<CODE>` to the attacker.
- **Fix:** Strip `nel`, `report-to`, `reporting-endpoints`, `alt-svc`, `cdn-cache-control`, and `cloudflare-cdn-cache-control` in `headersForVisitor` (or switch to a strict response-header allowlist).

### M3. Cross-subdomain `Domain=frizz.sh` cookie lockout via JS `document.cookie` & `Clear-Site-Data` denylist fragility
- **Locations:** `packages/relay/src/visitor-headers.ts:72-83, 108-114`
- **Mechanism:** `frizz.sh` is not on the Public Suffix List. Stripping `Domain=` from HTTP `Set-Cookie` blocks passive `<img>` cookie tossing, but any malicious `*.frizz.sh` page (claimable anonymously) can execute `document.cookie = "...; Domain=frizz.sh; Path=/; Max-Age=34560000"`, planting six 3.5 KB cookies that trigger HTTP 431 lockouts across every `*.frizz.sh` board and `registrar.frizz.sh` for 400 days. Separately, `Clear-Site-Data` filtering (`!/^"(cookies|\*)"$/i`) uses a denylist rather than stripping unconditionally, risking parser-differential bypasses via structured-header parameters (`"cookies";a=1`) or quoted-pair escapes.
- **Fix:** Submit `frizz.sh` to the Public Suffix List private section; drop `Clear-Site-Data` unconditionally in `headersForVisitor` (Frizz boards never send it).

### M4. Unauthenticated global D1 lock starvation & write-quota exhaustion via tokenless custom-name `POST /claim`
- **Locations:** `packages/registrar/src/worker.ts:428-457`, `packages/registrar/src/claim-db.ts:88-113`
- **Mechanism:** Any syntactically valid Ed25519-signed claim for a custom name with `github: undefined` skips `githubBudget` (`worker.ts:442`) and acquires/releases the single global D1 write lock (`withClaimLock`) before `handleClaim` rejects with `400 github-required`, spending zero budget. Concurrent requests saturate `LOCK_WAIT_MS` (causing `503 registrar-busy` for real claims/renewals) and burn D1 write quota.
- **Fix:** Perform read-only D1 pre-flight checks *before* acquiring `withClaimLock` (reject tokenless custom claims if no existing row matches `pubkey`; reject non-derived anonymous names with no existing/retired row), and add a per-network rate limit for rejected claims.

### M5. Global D1 30s lock lease can expire mid-sweep, allowing deletion of freshly renewed claims
- **Locations:** `packages/registrar/src/worker.ts:361-370`, `packages/registrar/src/claim-db.ts:63, 88-113`, `packages/registrar/src/claim-handler.ts:536-590`, `packages/registrar/src/cloudflare.ts:27`
- **Mechanism:** `scheduled()` runs `sweepExpiredClaims(100)`, `dropSpentBudgets`, and `recountClaims` under a single 30s lock lease (`LOCK_LEASE_MS = 30_000`) with no heartbeat. Sweeping 100 rows issues ~700 sequential D1 queries + 100 KV deletes (plus untimed Cloudflare API calls in `cloudflare.ts:27` under tunnel mode). Exceeding 10s returns `503 registrar-busy` to live claims; exceeding 30s loses the lock while the sweep continues deleting its pre-fetched `lapsed` snapshot — risking deletion of a name freshly renewed after lock steal.
- **Fix:** Sweep in small locked batches (5–10 rows), re-verify `claimLeaseExpired` inside the lock before deleting each row, and add `AbortSignal.timeout(...)` to `cloudflare.ts:27`.

### M6. No global cap on registrar GitHub API lookups allows IPv6 `/48` rotation to exhaust GitHub egress rate limits and bloat D1 `budgets`
- **Locations:** `packages/registrar/src/worker.ts:141-149, 192, 205-211, 437-452`
- **Mechanism:** `githubBudget` (`10/hr`) is enforced only per IPv6 `/64` with no global hourly cap. Rotating across a `/48` (65,536 `/64`s) permits >650k outbound `GET https://api.github.com/user` calls/hour with fabricated tokens, risking GitHub's bad-credentials IP abuse blocks against Worker egress IPs and bloating D1 `budgets`.
- **Fix:** Add a global hourly cap on GitHub lookups (especially failed ones), validate token syntax before writing to D1 `budgets`, and consider `/48` or `/56` IPv6 bucketing for `githubBudget`.

### M7. Unvalidated `outputFile` in `parseResumeAck` allows arbitrary path stat, unbounded read (FIFO spend / OOM), and cross-project JSONL read via `subAgentTranscript`
- **Locations:** `packages/server/src/tailer.ts:2378-2428`, `packages/server/src/router.ts:3131-3192`, `packages/server/src/subagent-facts.ts:25-43`
- **Mechanism:** Unlike `launchOutputFile` (`tailer.ts:2150-2166`), `parseResumeAck` extracts any `Output:\s*(\S+)` path without path validation, and `trackResumes` runs it on *every* `tool_result` even when `pendingResumes.get(id)` is absent. Untrusted tool output emitting `{"success":true,"resumedAgentId":"...","message":"Output: /any/path"}` registers an arbitrary `outputFile`. When any viewer or `read-and-answer` session calls `subAgentTranscript` (`"allow"` in `REMOTE_ACCESS`), the server executes unbounded `readFileSync(absPath, "utf8")` (spending one-time secret FIFOs or blocking/OOMing on special/large files), `statSync` (existence/`mtime` oracle), and `readTranscriptFile` (reading cross-project Claude JSONLs, bypassing tenant isolation and `remote-reads.ts`).
- **Fix:** Only accept `parseResumeAck` for `tool_use_id`s tracked in `pendingResumes`, confine `outputFile` to the parent session's `subagents/` directory (matching `AGENT_TRANSCRIPT_PATH_RE`), and enforce `O_NOFOLLOW` + regular-file `fstatSync` + max-bytes cap before reading.

### M8. Open redirects in `foreignAddOffer` (`//host?add=1`, `/\host?add=1`) and `retryTarget` (`/\host`)
- **Locations:** `packages/server/src/index.ts:349-358, 1351-1356`, `packages/server/src/supervisor-pages.ts:37-39`
- **Mechanism:**
  1. `foreignAddOffer` strips `add` and emits `path` verbatim in a `302 Location` header. `https://<name>.frizz.sh//evil.example?add=1` (or `/\evil.example?add=1`) passes `URL.canParse`, authenticates via `SameSite=Lax` cookie on top-level GET, and redirects off-origin to `https://evil.example/`.
  2. `retryTarget` checks `url.startsWith("/") && !url.startsWith("//")`, permitting `/\evil.example`, which browsers treat as `//evil.example` in `<a href>` and `location.replace()`.
- **Fix:** Share a single `safeSameOriginTarget(url)` helper across `exchangeCode`, `foreignAddOffer`, and `retryTarget` that parses via `new URL(url, "http://frizz.invalid")`, requires `origin === "http://frizz.invalid"`, collapses leading `[/\\]+` to `"/"`, and strips ASCII controls.

### M9. `SECRET_NAME` gaps for common non-dotted credential/key files inside registered projects (`read-and-answer`) & overly broad `.frizz` carve-out
- **Locations:** `packages/server/src/remote-reads.ts:25-48`
- **Mechanism:** `SECRET_NAME` anchors stems with `^...$`, missing common non-dotted secret files inside project repos: suffixed `.env` files (`dev.env`, `prod.env`, `app.env.local`), `*.tfvars` / `*.tfvars.json` / `terraform.tfstate.backup`, prefixed credential/secret/token files (`gcp-credentials.json`, `aws_credentials`, `client_secret_*.json`, `*-firebase-adminsdk-*.json`, `app-secrets.yaml`, `api_token.*`, `github-token`, `private_key*`), and private-key/auth formats (`*.p8`, `*.ovpn`, `*.der`, `*.pkcs8`, `kubeconfig`, `netrc`, `npmrc`, `pgpass`, `pypirc`, `htpasswd`). Additionally, `segment === ".frizz"` is allowed anywhere below any root rather than confined to `.frizz/threads/` and `.frizz/worktrees/`.
- **Fix:** Broaden `SECRET_NAME` to match delimited secret stems and the missing extensions above, and restrict the `.frizz` carve-out inside projects to `threads/` and `worktrees/`.

### M10. Trust-boundary ambiguity in `arrivedPublicly` & external reverse-proxy spoofing
- **Locations:** `packages/server/src/restart-supervisor.ts:964-970`, `packages/server/src/local-origin.ts:13-19, 256-259, 298-306, 327, 355`
- **Mechanism:**
  1. When both `--host` and `--public-origin` are active, `arrivedPublicly` checks `!LOOPBACK_HOSTNAMES.has(host.hostname)` instead of `host.hostname === declared.hostname`: a LAN client sending `Host: 127.0.0.1:9393` bypasses `arrivedPublicly` (`false`) and gets unauthenticated `network` (`read-and-answer`) access, whereas sending the LAN IP gets `401`.
  2. For external proxies (`--public-origin`), default nginx `proxy_pass http://127.0.0.1:9393;` rewrites `Host` to `127.0.0.1` and omits `X-Forwarded-*`; proxies forwarding only `X-Real-IP`, `CF-Connecting-IP`, or `True-Client-IP` are not caught by `FORWARDED_HEADERS`, silently downgrading external internet traffic to `via: "loopback"` (no auth, full control).
  3. `local-origin.ts:258` accepts an omitted port on `declared` even for non-default ports, and lines 327/355 omit `host.scheme === origin.scheme`.
- **Fix:** Match `host.hostname === declared.hostname` in `arrivedPublicly`; add `cf-connecting-ip`, `x-real-ip`, `true-client-ip` to `FORWARDED_HEADERS`; consider a dedicated public-proxy loopback listener (like `relayListener()`) for external proxies; tighten port and scheme matching in `local-origin.ts`.

### M11. Access-code exchange accepts `HEAD`/non-GET methods & runs before `authorityAccepted`
- **Locations:** `packages/server/src/restart-supervisor.ts:1097-1135, 1150-1152`, `packages/server/src/access-codes.ts:288-297`
- **Mechanism:** `exchangeCode` does not require `req.method === "GET"` and runs before `authorityAccepted`. A `HEAD /?frizz_code=<valid>` from a chat/email link previewer burns the single-use code, creates a 30-day session, and receives the live `__Host-frizz_session` cookie in `Set-Cookie`. A cross-origin request with a mismatched `Origin` also reaches `exchangeCode`. In `AccessStore.redeem`, `consumedAt`/`expiresAt` are checked before `stored.host !== this.host`, leaking state across hosts.
- **Fix:** Run `exchangeCode` only on `req.method === "GET"`, refuse mismatched `Origin` or `Sec-Purpose`/`Purpose: prefetch`, check `stored.host !== this.host` first in `redeem()`, and add `Referrer-Policy: no-referrer` to the 302 response.

### M12. Cross-site project slug enumeration XS-Leak, cross-site lazy tenant activation, and direct `/_frizz/<slug>/health` bypass
- **Locations:** `packages/server/src/index.ts:1307-1350, 1406-1413`
- **Mechanism:**
  1. `unknownProjectPage` returns `302` for unregistered `/project/<slug>` and `200` for registered ones without checking `Sec-Fetch-Mode`/`Sec-Fetch-Site`. Any site targeting `127.0.0.1:9393` — or a sibling `https://attacker.frizz.sh` targeting `https://victim.frizz.sh` (same-site, sending `SameSite=Lax` cookies) — can distinguish `opaqueredirect` vs `opaque` via `fetch(..., { mode: "no-cors", redirect: "manual" })` to enumerate private project slugs.
  2. `routeToTenant(url)` activates closed projects (SQLite, tailer, scheduler, GitHub watchers) *before* `pipeToApp` validates `Origin`/`Sec-Fetch-Site`, allowing cross-site `GET`s to trigger tenant activation and timing side channels.
  3. `registeredTenantHealth` (`index.ts:1307-1320`) responds before `pipeToApp`, bypassing `app.ts`'s `Host`/`Origin`/`Forwarded` checks if the child port is reached directly.
- **Fix:** Restrict `unknownProjectPage` redirects to top-level same-origin/`none` navigations (or resolve unknown slugs client-side), and validate `isTrustedLocalHttpRequest` in `index.ts` before `registeredTenantHealth` and `routeToTenant` (both HTTP and `upgrade`).

### M13. Unaudited auth & remote supervisor actions + plaintext run-log / terminal ANSI escape injection via `auditSummary`
- **Locations:** `packages/server/src/restart-supervisor.ts:760-874, 905-956, 1069-1135`, `packages/server/src/audit.ts:244-260`, `packages/server/src/logging.ts:178, 333`
- **Mechanism:** `RestartSupervisorProxy` only audits refusals (`refuseRemote`), leaving access-code minting, sign-ins, failed redemptions, revocations, restarts, updates, supervisor `/attach` writes, and `/local-image` reads unrecorded in `audit.jsonl`. Meanwhile, `auditSummary` interpolates `record.thread`, `record.error`, `record.project.dir`, and `origin.clientIp` verbatim into plaintext `frizzLog.info` lines (allowing newline log forging and raw ANSI escape injection into `--debug` terminal output from any remote session via a crafted `slug`).
- **Fix:** Audit all auth and remote supervisor lifecycle actions (logging session IDs, never raw codes/cookies), and strip C0/C1 control characters (`[\x00-\x1f\x7f-\x9f]`) in `auditSummary` / `formatDiskLine`.

### M14. Unbounded HTTP response & request buffering without backpressure in `serveRelayRequest` (launcher OOM DoS)
- **Locations:** `src/relay-agent.ts:62-69, 100, 131-184`, `src/relay-connection.ts:116`
- **Mechanism:** `shouldStream()` returns `false` for responses carrying `Content-Length` (including large videos/PDFs/downloads on `/local-file` and `/local-image`), causing `serveRelayRequest` to buffer the entire response in RAM (`Buffer.concat(chunks)`) and synchronously queue all 512 KiB base64 `res-chunk` frames without checking `socket.bufferedAmount`. With `RELAY_MAX_OPEN_REQUESTS = 256` (and no cap on `frame.body.length` before `decodeBody()` at line 100), concurrent large transfers or a hostile relay can OOM the launcher process.
- **Fix:** Switch to incremental streaming once buffered bytes exceed `RELAY_MAX_FRAME_BODY`, apply pause/resume backpressure on `socket.bufferedAmount`, and cap `frame.body.length` before `decodeBody()`.

### M15. `--sandbox` writable symlink to real `<data>/github` permits destructive mutation & corrupts real GitHub credentials on Linux/Windows
- **Locations:** `src/launcher.ts:406-424, 448-454`, `packages/server/src/github-credential-seal.ts:85-87`, `packages/server/src/remote-setup/pane.ts:501-517`
- **Mechanism:** `shareCredentials()` symlinks the live `<data>/github` directory into the sandbox. Signing out or re-authenticating GitHub inside `--sandbox` deletes or overwrites the real board's `credential.enc`. On Linux/Windows (where the AES-256-GCM key lives at `<state>/github-credential.key`, which is *not* linked), signing in inside `--sandbox` encrypts the real `<data>/github/credential.enc` under a throwaway sandbox key that `cleanupSandbox()` deletes on exit — permanently breaking the real board's GitHub auth. `confirmPrivate` also omits the sandbox `identity.key` sharing warning shown in `confirmUsername`.
- **Fix:** Copy `<data>/github` (and `<state>/github-credential.key` on non-macOS) as a disposable copy — or block sign-out/re-auth mutations in sandbox mode and link `<state>/github-credential.key` on non-macOS; add the sandbox warning to `confirmPrivate`.

### M16. Terminal escape sequence injection via R-menu paste input, probe outputs, hostnames, and unfiltered `answer.screen`
- **Locations:** `packages/server/src/remote-setup/pane.ts:753`, `src/remote-pane.ts:753`, `src/remote-setup-client.ts:170-171`, `packages/server/src/remote-setup/probes.ts:30, 45`, `src/cloud.ts:301-307`
- **Mechanism:** `!key.startsWith(ESC)` accepts any pasted string starting with a printable character and containing embedded ANSI/OSC sequences (or C1 `\x9b`), immediately writing them to the operator's terminal (enabling OSC 52 clipboard writes, OSC 8 deceptive links, or screen spoofing) and persisting them into `cloud.json` via `normalizeHostname`. `probeCloudflared` fallback (`out.trim()`), `probeTailscale` (`Self.DNSName`), and `remote-setup-client.ts:171` (`output.write(answer.screen)`) also emit unsanitized sequences.
- **Fix:** Strip `[\u0000-\u001f\u007f-\u009f]` on form input, probe outputs, and `normalizeHostname`/`parseCloudConfig`; filter `answer.screen` in `remote-setup-client.ts` to allow only printable text, `\n`, and SGR sequences (`\x1b\[[0-9;]*m`).

### M17. Missing hostname, `cloudflared` flag-injection (`--`), and config-path validation in `parseCloudConfig`, `startTunnel`, and `connectRelay`
- **Locations:** `src/cloud.ts:239-260, 301-307, 560-567, 598-607`, `src/remote-setup-client.ts:197-205`, `src/relay-connection.ts:278`
- **Mechanism:**
  1. `startTunnel()` spawns `["tunnel", ..., "run", config.tunnel!]` with no `--` separator; a `tunnel` value starting with `-` (e.g., `--url=...`, `--token=...`) is parsed as a `cloudflared` flag, and `config` accepts any arbitrary file path for `--config`.
  2. `parseCloudConfig()` accepts any non-empty `hostname` (and does not check `hostname === "${claim}.${CLAIM_ZONE}"` for relay configs), allowing a crafted `RemoteSetupEffect` (`apply`) or `cloud.json` to make `connectRelay()` send a valid 5-minute Ed25519 `RelayHandshake` to an arbitrary attacker host. `connectRelay()` also transforms `relayOrigin` via regex replace without `new URL()` validation.
- **Fix:** Enforce strict RFC 1123 hostname validation in `normalizeHostname()` and `parseCloudConfig()`; reject leading `-`/control chars in `tunnel` and add `"--"` before `config.tunnel!`; restrict/disallow `config` in remote-setup `apply` effects; validate `relayOrigin` via `new URL()` (`https:` or loopback `http:`, no userinfo/path/query/hash) and enforce `hostname === "${claim}.${CLAIM_ZONE}"` unless `FRIZZ_REGISTRAR` is explicitly set.

### M18. Raw HTML `.ansi-esc` / `.ansi-hidden` allowed by Markdown sanitizer enables invisible-command pastejacking via Copy button
- **Locations:** `packages/web/src/lib/markdown.ts:340, 358-365`, `packages/web/src/styles.css:2556, 2563`, `packages/web/src/lib/copy-code.ts:30-35, 54`
- **Mechanism:** `ALLOWED_CLASS` permits `ansi-esc` (`display: none`), `ansi-hidden` (`visibility: hidden`), `md-code`, and `md-code-copy` on author-supplied raw HTML. A malicious Markdown author can render a normal-looking Frizz code block whose Copy button copies hidden commands via `codeOf(button)?.textContent`, breaking `quoteCopy.ts`'s documented visible-only clipboard invariant.
- **Fix:** Exclude `ansi-esc` and `ansi-hidden` (and `md-code` / `md-code-copy`) from author-supplied HTML classes, and exclude `.ansi-esc`/hidden nodes when copying code text.

### M19. Worker-level drift attestation & settings gaps in `workers-drift.mjs`
- **Locations:** `scripts/workers-drift.mjs:193-217, 259-265, 289-305, 314, 362, 372-385`, `.github/workflows/workers-deploy.yml:117-124`, `scripts/cloudflare-tokens.mjs:449`
- **Mechanism:**
  1. `notFromCi()` matches only commit message format, `author_id`, and a ~5-minute time window — not the exact `Worker Version ID` emitted by `workers-deploy.yml:121`.
  2. `patch_settings` suppression (`workers-drift.mjs:289-291, 304`) ignores *all* `patch_settings` calls by a deploy token across the full 2-hour lookback, allowing transient `tail_consumer`/`observability` toggles between 30-minute drift runs.
  3. Line 362 checks only `settings.observability?.enabled`, missing `observability?.logs?.enabled` and `observability?.traces?.enabled`.
  4. `bindingKey` (`line 314`) omits `b.script_name` on `durable_object_namespace` bindings.
  5. `checkClaims()` queries `GET /claim/<name>` (KV), not authoritative D1 (`CLAIMS_DB`), and `cloudflare-tokens.mjs:449` still hardcodes stale `WATCHED_CLAIM = "claim:colin"` instead of reading `BASELINE.claims` (`colinhacks`).
  6. `/versions` pagination stops silently at page 20 (1,000 versions).
- **Fix:** Pin exact deployed `version_id` from CI workflow metadata; narrow `patch_settings` suppression to the exact `Deploy` step window; check `observability.logs.enabled` and `traces.enabled`; include `script_name` in DO `bindingKey`; derive `WATCHED_CLAIM` from `BASELINE.claims`; warn on full page 20.

### M20. Incomplete client-side cleanup on sign-out & no automatic `401` session-expiry eviction across open tabs
- **Locations:** `packages/web/src/api/signOut.ts:67-70`, `packages/web/src/lib/drafts.ts:27`, `packages/web/index.html:117-134`, `packages/web/src/api/{rpc,socket,sse,consoleFeed}.ts`
- **Mechanism:** `leaveAfterSignOut()` clears only `frizz-project-icon:*`, leaving `frizz-drafts:v1` (unsent prompts, question answers, local paths, session IDs), `frizz-project-icons-seen-v2`, `openWith`, `prefs`, and `sessionStorage` intact for a subsequent browser user or future owner of a lapsed subdomain. Explicit sign-out also routes through `frizzNavigate`'s auto-nav rate limiter (`index.html:125`), which can refuse navigation after a slow async round-trip. Finally, none of the transport clients react to `401` on remote sessions, leaving cached boards/transcripts visible in open tabs indefinitely after remote revocation or expiry.
- **Fix:** Wipe all Frizz `localStorage` and `sessionStorage` keys on sign-out, broadcast to sibling tabs via `BroadcastChannel`/`storage`, navigate via direct `location.replace("/")`, and handle `401` in `rpc.ts`/`supervisorStatus.ts` by tearing down sockets, clearing caches, and redirecting to `/`.

---

## Low & informational findings

- **L1. 20-character `[a-z2-7]` GitHub usernames blocked from claiming/taking back their own name** (`packages/shared/src/claim.ts:119-124`, `packages/registrar/src/claim-handler.ts:208, 216-224, 253`): `handleClaim` classifies anonymous vs custom solely by regex, sending a 20-char lowercase GitHub username carrying a valid GitHub token into the derived-anonymous branch (`400 bad-version`) and excluding it from take-back. Fix: route claims carrying a `github` token (or explicit mode) through the custom branch.
- **L2. `/local-image` checks extension only on `rawPath`, not `realpath`, and omits `X-Content-Type-Options: nosniff`** (`packages/server/src/local-image.ts:58-90, 116-124`): A symlink named `x.png` pointing to a non-image file is served verbatim (unconfined for local/`full`; inside project for `read-and-answer`). Fix: re-check `CONTENT_TYPE[extname(real).toLowerCase()]` after `realpathSync` and send `x-content-type-options: nosniff`.
- **L3. `openLocalFile` and `localFileApps` launch host GUI apps / `osascript` from `full` remote sessions** (`packages/server/src/remote-gate.ts:175-176, 217`, `packages/server/src/router.ts:5557-5583`): Inconsistent with `openExternal: "deny"` and `pickerOnAnotherScreen` on `projectPick*`. Fix: mark both `"deny"` in `REMOTE_ACCESS` or refuse when `currentRequestOrigin()` is `public`/`network`.
- **L4. TOCTOU between `remoteReadablePath` gate and file read; `resolveLocalPaths` passes pre-resolved path** (`packages/server/src/app.ts:103, 254-272`, `packages/server/src/router.ts:5620-5621`): Callers coerce `remoteReadablePath()` to a boolean and re-resolve `rawPath` without `O_NOFOLLOW`; `resolveLocalPaths` resolves symlinks before calling `remoteReadablePath`, bypassing its `asked`-path symlink-name check. Fix: thread the canonical path directly into `O_RDONLY | O_NOFOLLOW` opens, and check pre-realpath paths in `resolveLocalPaths`.
- **L5. Tunnel run token exposed on process `argv`** (`src/cloud.ts:598-599`): `cloudflared tunnel --no-autoupdate run --token <token>` exposes the `0600` credential to local users via `ps`/`/proc/<pid>/cmdline`. Fix: pass via `TUNNEL_TOKEN` environment variable.
- **L6. Permissive umask / missing `chmodSync(0o600)` & `0700` dir modes on remote config/state files** (`src/cloud.ts:283-298`, `src/identity.ts:56-58`, `packages/server/src/access-codes.ts:502-506`, `packages/server/src/remote-setup/claim.ts:59-101`): `cloud.json` and `fresh-claims.json` are written world-readable (leaking private random hostnames on multi-user boxes); `tunnel-token`, `identity.key`, and `sessions.json` omit `chmodSync(0o600)` on overwrite, atomic temp+rename writes, and `0700` dir modes.
- **L7. Relay connection lifecycle races** (`src/relay-connection.ts:266-282, 355-395`, `src/relay-agent.ts:149-152, 306-317`): `stop()` called while `signRelayHandshake()` awaits leaks a live socket; `serveRelayWebSocket`'s `gone()` fires twice on `error`+`close` sending duplicate `ws-close`; `error` preceding `close` nulls `socket` and drops close code `4003` / displacement warning; displacement still schedules infinite reconnect retries.
- **L8. Windows CWD binary planting on unqualified `execFile`/`spawn`** (`packages/server/src/remote-setup/probes.ts`, `src/remote-detect.ts`, `src/cloud.ts:607`, `packages/server/src/github-credential.ts:649`): Bare `"cloudflared"`, `"tailscale"`, and `"gh"` search CWD before `PATH` on Windows. Fix: resolve via `findOnPath()` and pass a safe `cwd`.
- **L9. Unhandled async rejections in `handleControl` (`readJsonBody`) and `vite.transformIndexHtml` bypass `answerThrows`** (`packages/server/src/restart-supervisor.ts:358, 1147`, `packages/server/src/index.ts:1378`): Aborting a `POST /_frizz/control/sessions` mid-body or a `transformIndexHtml` error triggers an unhandled rejection that can terminate the process. Fix: catch stream errors in `readJsonBody` and attach `.catch()` handlers.
- **L10. Session expiry not enforced on long-lived open WS/SSE streams; `session-epoch-child.ts` bump race** (`packages/server/src/restart-supervisor.ts:1216-1232`, `packages/server/src/session-epoch-child.ts:33-54`): Revocation drops live streams immediately, but natural 30-day expiry does not sweep `sessionHolds` (and `handleLocalImage` is not registered in `sessionHolds`); `session-epoch-child.ts` writes disk epoch before confirming the loopback `signOutAll` POST succeeded (and only tries `127.0.0.1`, not `::1`).
- **L11. Missing `Referrer-Policy: no-referrer` on board HTML & `noreferrer` on outbound links** (`packages/server/src/local-origin.ts:109-113`, `packages/web/src/components/ProjectCrumb.tsx:146`, `packages/web/src/components/McpPlug.tsx:272`): Leaks `https://<name>.frizz.sh/` on middle-click or MCP OAuth popups. Fix: add `referrer-policy: no-referrer` to `DOCUMENT_ISOLATION_HEADERS` and `noreferrer` to both components.
- **L12. Overly permissive `HTML_PAGE_CSP` on `/_frizz/local-file` & minor `markdown.ts` raw-text tags** (`packages/server/src/local-file.ts:249-255`, `packages/web/src/lib/markdown.ts:431-434`): Add `object-src 'none'; frame-src 'none'; base-uri 'none'` to `HTML_PAGE_CSP`, and add `"noembed"`, `"noframes"`, `"plaintext"` to `DROP_WITH_CONTENT`.
- **L13. Defense-in-depth & ops hardening bundle:**
  - *Relay/Registrar:* case-insensitive `upgrade` header check (`relay/src/worker.ts:386, 431`); `Number.isFinite` on `issuedAt` (`relay/src/worker.ts:125`); bound `GET /claim/<name>` regex to `{3,63}` (`registrar/src/worker.ts:390`); validate numeric `MAX_NAMES` (`registrar/src/worker.ts:209, 335`); cap per-DO `pending`/`nested` concurrency; add `x-content-type-options: nosniff` on plain-text error responses and `serveStatic`.
  - *Server/Launcher:* use `secretsMatch` for `x-frizz-launch-token` (`app.ts:203, 217, 246`); fail closed if `req.headers[CALLER_HEADER]` is an array in `app-socket.ts:1487-1488`; use `projectFrizzDir` in `resolveLegacyThreadFile` (`dispatch.ts:144`); confine `readableTaskOutput` realpath (`background-shell-output.ts:40-47`); consider redacting `launchPrefix` under `read-and-answer` (`remote-gate.ts:76`); broaden `FRAME_CLAIMS` (`relay-agent.ts:36`) to strip all `x-frizz-*` except `x-frizz-call`; canonicalize `DEFAULT_REGISTRAR` comparison and enforce HTTPS for tunnel-token responses (`registrar-client.ts:109, 166-168`); reject quotes/backslashes/newlines in `keychain` path passed to `security -i` (`github-credential-seal.ts:107`); avoid unconsumed `cloudflared` stdout/stderr pipes (`cloud.ts:607`).
  - *Cloudflare ops:* move `d1.write` out of routine `deploy` OAuth sittings (`cloudflare-tokens.mjs:221`); revoke unexpected `refresh_token` immediately and guard double-`SIGINT` (`cloudflare-oauth.mjs:179-197`); add `chmod 700` and cleanup `trap` in `cloudflare-sitting.sh`; prune `WORKERS_CI_AUTHOR`/`WORKERS_MINTED_TOKENS` before hitting GitHub's 48 KB variable limit.

---

## Areas audited and verified sound

- **Relay listener & internal header isolation** (`packages/server/src/restart-supervisor.ts:225-254, 539-572`, `src/relay-agent.ts:36-56`): Dedicated loopback `relayListener()` tracked via `WeakSet` (`relayedSockets`); `admitRelayed()` unconditionally overwrites `Host` and rejects when `publicOrigin` is unset; `proxyHeaders` overwrites `x-frizz-caller`, deletes `x-frizz-vouched` and `FORWARDED_HEADERS`; unreadable stamps fail closed to `public` / `read-and-answer`.
- **Cryptographic primitives & handshake replay protection** (`packages/shared/src/{claim,relay-protocol}.ts`, `packages/relay/src/worker.ts:107-144, 394-398`, `packages/server/src/access-codes.ts:29-32, 258-305, 373-414`): Domain-separated Ed25519 signing, canonical single-spelling pubkeys, monotonic per-key `issuedAt` persisted in DO storage, 128-bit single-use synchronous access codes, 256-bit HMAC-SHA256 session cookies (`__Host-frizz_session`, `HttpOnly; Secure; SameSite=Lax`) bound to host and allowlisted session directory, immediate `dropSessionHolds` on revocation.
- **Exhaustive RPC & control-plane gating** (`packages/server/src/remote-gate.ts`, `packages/rpc/src/server.ts:148-267`, `packages/server/src/app.ts:95-102, 201-249`): `REMOTE_ACCESS` and `REMOTE_SOCKET_MESSAGES` are compile-time exhaustive and runtime default-deny; `read-and-answer` question answering (`remoteAnswerRefusal`) strictly validates every node and follow-up against DB-stored `AskedQuestion` (refusing free text, `secret`, `danger`, forged labels/questions); `setThreadSnooze` blocks remote `prompt` injection; phone folder browsing & project mutations are `"full"`; `/control/access-code`, `/control/sessions`, and `/control/remote-setup` are strictly machine-only (and `/control/remote-setup` is additionally gated by the `0600` `x-frizz-launch-token`, stripped from worker environments).
- **WebSocket upgrade smuggling & CSWSH defenses** (`packages/server/src/restart-supervisor.ts:1234-1293`, `packages/server/src/local-origin.ts:345-356`): Mandatory exact `Origin` check on upgrades; raw piping waits for `^HTTP/1\.[01] 101 ` before forwarding client bytes.
- **Sandboxed routes & core Markdown sanitizer** (`packages/server/src/{local-visualization,project-icon,attachment-intake}.ts`, `packages/web/src/lib/markdown.ts`, `packages/server/src/project-scope.ts`): Strict tag/scheme allowlist in `markdown.ts`, opaque-origin sandboxed `<iframe sandbox="allow-scripts">` + strict CSP on `/local-visualization`, sandboxed SVG CSP on `/project-icon`, SQLite `@project_id` enforcement in `ProjectScope`, `runsWhenOpened` executable guard on `openLocalFile`, and clean GitHub Actions workflow hygiene in `workers-{deploy,drift}.yml` (40-char pinned SHAs, no expression injection, `persist-credentials: false`).
