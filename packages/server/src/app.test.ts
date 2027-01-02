import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync, symlinkSync, existsSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { Script } from "node:vm"
import { brotliDecompressSync } from "node:zlib"
import { basename, dirname, join } from "node:path"
import { pageScript, withPageScript } from "./page-sandbox.ts"
import { createApp, EVENTS_MAX_QUEUED_BYTES, resolveLocalImage, type AppOptions } from "./app.ts"
import { encodePng } from "./raster.ts"
import type { AppContext } from "./context.ts"
import { CALLER_HEADER, encodeCallerStamp } from "./audit.ts"
import { ATTACHMENT_MAX_PIECES, ATTACHMENT_PIECE_BYTES, ATTACHMENT_PIECE_MAX_BASE64_CHARS } from "@frizz/shared/attachments"

// A 1x1 PNG's leading bytes are enough — the route serves the bytes verbatim, it doesn't decode.
const PNG = Buffer.from("89504e470d0a1a0a", "hex")

/** A real PNG whose noise no encoder flattens, so a shrunken copy is smaller than it. */
function noisyPng(width: number, height: number): Buffer {
  const rgba = new Uint8Array(width * height * 4)
  let state = 1
  for (let i = 0; i < rgba.length; i++) {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    rgba[i] = i % 4 === 3 ? 255 : (state >> 16) & 0xff
  }
  return encodePng({ width, height, rgba })
}

function originTestApp(port: number, onDispatch?: () => void, options: Partial<AppOptions> = {}, stateDir = "/tmp/origin-test-state", overrides: Partial<AppContext> = {}) {
  const inert = new Proxy({}, { get: () => () => {} })
  const ctx = {
    bootId: "origin-test-boot",
    project: {
      id: "origin-test-project",
      dir: "/tmp/origin-test-project",
      stateDir,
      cwdSlug: "-tmp-origin-test-project",
      name: "origin-test",
      label: "local/origin-test",
    },
    bus: inert,
    transcriptChange: inert,
    storage: inert,
    interactions: inert,
    board: inert,
    tailer: inert,
    dispatcher: onDispatch
      ? {
          dispatch: async () => {
            onDispatch()
            return { slug: "authority-probe", sessionId: "authority-probe-session" }
          },
        }
      : inert,
    backendFor: () => inert,
    scheduler: inert,
    permissionController: inert,
    getSettings: () => ({}),
    setSettings: (settings: unknown) => settings,
    resetSettings: () => ({}),
    ...overrides,
  } as unknown as AppContext
  return createApp(ctx, { port, ...options })
}

test("HTTP control plane accepts exact local origins and intentional no-Origin CLI probes", async () => {
  const port = 49_177
  const app = originTestApp(port)
  const request = (headers: Record<string, string>) => app.request(`http://127.0.0.1:${port}/_frizz/health`, { headers })

  const cli = await request({ host: `127.0.0.1:${port}` })
  assert.equal(cli.status, 200, "native local health probes intentionally carry no Origin")

  const missingOriginControl = await app.request(`http://127.0.0.1:${port}/_frizz/local-image`, {
    headers: { host: `127.0.0.1:${port}` },
  })
  assert.equal(missingOriginControl.status, 403, "no-Origin compatibility is not control-plane-wide")

  const sameOriginBrowser = await app.request(`http://127.0.0.1:${port}/_frizz/local-image`, {
    headers: { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" },
  })
  assert.equal(sameOriginBrowser.status, 400, "same-origin browser metadata reaches the route (which then rejects its missing path)")

  // A LAN browser sends no Fetch Metadata, so the launcher vouches for it and says so. A vouched RPC read
  // must also carry the header the board sets and no other site can: some reads start a process.
  const host = `127.0.0.1:${port}`
  const rpcRead = (headers: Record<string, string>) => app.request(`http://${host}/_frizz/rpc/noSuchProcedure`, { headers: { host, ...headers } })
  const vouched = { "sec-fetch-site": "same-origin", "x-frizz-vouched": "1" }
  assert.equal((await rpcRead(vouched)).status, 403, "an <img> on another page, vouched on a LAN board")
  assert.notEqual((await rpcRead({ ...vouched, "x-frizz-call": "1" })).status, 403, "the board's own read")
  assert.notEqual((await rpcRead({ "sec-fetch-site": "same-origin" })).status, 403, "a browser's own same-origin needs no header")
  const vouchedImage = await app.request(`http://${host}/_frizz/local-image`, { headers: { host, ...vouched } })
  assert.equal(vouchedImage.status, 400, "an image the board draws is not an RPC read, and stays vouched")

  for (const [host, origin] of [
    [`127.0.0.1:${port}`, `http://127.0.0.1:${port}`],
    [`localhost:${port}`, `http://localhost:${port}`],
    [`[::1]:${port}`, `http://[::1]:${port}`],
  ]) {
    const response = await request({ host, origin })
    assert.equal(response.status, 200, origin)
    assert.equal(response.headers.get("access-control-allow-origin"), origin)
  }
})

test("token-bound health and stop control never expose or accept a forged owner capability", async () => {
  const port = 49_177
  const stops: (string | undefined)[] = []
  const app = originTestApp(port, undefined, {
    ownerProof: "project-bound-proof",
    controlToken: "owner-capability",
    requestOwnerStop: (restart) => { stops.push(restart) },
  })
  const health = await app.request(`http://127.0.0.1:${port}/_frizz/health`, {
    headers: { host: `127.0.0.1:${port}` },
  })
  assert.deepEqual(await health.json(), {
    ok: true,
    projectId: "origin-test-project",
    projectDir: "/tmp/origin-test-project",
    bootId: "origin-test-boot",
    ownerProof: "project-bound-proof",
  })

  const forged = await app.request(`http://127.0.0.1:${port}/_frizz/control/stop`, {
    method: "POST",
    headers: { host: `127.0.0.1:${port}`, "x-frizz-launch-token": "forged" },
  })
  assert.equal(forged.status, 403)
  const crossOrigin = await app.request(`http://127.0.0.1:${port}/_frizz/control/stop`, {
    method: "POST",
    headers: {
      host: `127.0.0.1:${port}`,
      origin: `http://localhost:${port}`,
      "x-frizz-launch-token": "owner-capability",
    },
  })
  assert.equal(crossOrigin.status, 403)
  // A `restart` says who runs the board next; any other stop, or a word this server does not know, says nothing.
  for (const runner of [undefined, "service", "terminal", "elsewhere"]) {
    const accepted = await app.request(`http://127.0.0.1:${port}/_frizz/control/stop`, {
      method: "POST",
      headers: { host: `127.0.0.1:${port}`, "x-frizz-launch-token": "owner-capability", ...(runner ? { "x-frizz-restart-runner": runner } : {}) },
    })
    assert.equal(accepted.status, 202)
    await new Promise((resolve) => setTimeout(resolve, 35))
  }
  assert.deepEqual(stops, [undefined, "service", "terminal", undefined])
})

test("the launch route answers a launcher holding either owner token, and nobody else", async () => {
  const port = 49_176
  const opened: string[] = []
  const home = mkdtempSync(join(tmpdir(), "frizz-launch-route-"))
  const elsewhere = join(home, "elsewhere")
  mkdirSync(elsewhere)
  const app = originTestApp(port, undefined, {
    controlToken: "host-capability",
    machineToken: "machine-capability",
    launchRouting: {
      home,
      open: (dir) => { opened.push(dir); throw new Error("nothing here is a project") },
      notices: (request) => request.sandbox ? [] : ["a line about this machine"],
    },
  })
  const ask = (headers: Record<string, string>, body: unknown = { protocol: 1, dir: elsewhere }) =>
    app.request(`http://127.0.0.1:${port}/_frizz/control/launch`, {
      method: "POST",
      headers: { host: `127.0.0.1:${port}`, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    })

  // A launcher is not a browser and sends no Origin; the token is what it is known by.
  for (const token of ["host-capability", "machine-capability"]) {
    const answered = await ask({ "x-frizz-launch-token": token })
    assert.equal(answered.status, 200, token)
    assert.deepEqual(await answered.json(), { protocol: 1, path: "/", notices: ["a line about this machine"] })
  }
  // A sandbox's notices are the server's to leave out, and an answer with none carries no list.
  assert.deepEqual(await (await ask({ "x-frizz-launch-token": "machine-capability" }, { protocol: 1, dir: elsewhere, sandbox: true })).json(), { protocol: 1, path: "/" })
  assert.equal((await ask({})).status, 403)
  assert.equal((await ask({ "x-frizz-launch-token": "forged" })).status, 403)
  // A page on another loopback name cannot borrow the token it has no way to read anyway.
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability", origin: `http://localhost:${port}` })).status, 403)
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability" }, { protocol: 2, dir: elsewhere })).status, 400)
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability" }, { protocol: 1, dir: "relative" })).status, 400)
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability" }, { protocol: 1, dir: join(home, "gone") })).status, 400)
  assert.deepEqual(opened, [], "a folder that is not a project is never opened")

  // No token configured at all — a server nothing launched — answers nobody.
  const bare = originTestApp(port)
  const refused = await bare.request(`http://127.0.0.1:${port}/_frizz/control/launch`, {
    method: "POST",
    headers: { host: `127.0.0.1:${port}`, "x-frizz-launch-token": "" },
    body: JSON.stringify({ protocol: 1, dir: elsewhere }),
  })
  assert.equal(refused.status, 403)
})

test("the R menu's route answers the launcher holding an owner token, and nobody else, nor anyone from away", async () => {
  const port = 49_178
  const app = originTestApp(port, undefined, {
    controlToken: "host-capability",
    machineToken: "machine-capability",
    remoteSetup: { probes: { cloudflared: async () => ({ version: null }), tailscale: async () => ({ installed: false, dnsName: null }) }, githubLogin: () => null },
  })
  const context = { port, columns: 80, rows: 24, current: null, devices: [], sandbox: false }
  const ask = (headers: Record<string, string>, body: unknown = { protocol: 1, event: { type: "open" }, context }) =>
    app.request(`http://127.0.0.1:${port}/_frizz/control/remote-setup`, {
      method: "POST",
      headers: { host: `127.0.0.1:${port}`, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    })
  for (const token of ["host-capability", "machine-capability"]) {
    const answered = await ask({ "x-frizz-launch-token": token })
    assert.equal(answered.status, 200, token)
    const menu = (await answered.json()) as { session: string; screen: string }
    assert.match(menu.screen, /Reach this board from other devices/)
    const closed = await ask({ "x-frizz-launch-token": token }, { protocol: 1, session: menu.session, event: { type: "key", key: "q" }, context })
    assert.equal(((await closed.json()) as { close?: boolean }).close, true)
  }
  assert.equal((await ask({})).status, 403)
  assert.equal((await ask({ "x-frizz-launch-token": "forged" })).status, 403)
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability", origin: `http://localhost:${port}` })).status, 403)
  // Through the relay, even with full control and the token, the route is not there: it answers the
  // terminal the board runs in and nothing else.
  const away = encodeCallerStamp({ via: "public", remote: "127.0.0.1", host: "maple.frizz.sh", session: "s1", access: "full" })
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability", [CALLER_HEADER]: away })).status, 403)
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability" }, { protocol: 2, event: { type: "open" }, context })).status, 400)
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability" }, { protocol: 1, session: "gone", event: { type: "key", key: "q" }, context })).status, 404)
})

test("the machine checks answer the launcher holding an owner token, and nobody else, nor anyone from away", async () => {
  const port = 49_179
  const asked: Array<{ command: string; port: number }> = []
  const app = originTestApp(port, undefined, {
    controlToken: "host-capability",
    machineToken: "machine-capability",
    awayChecks: async (request) => {
      asked.push(request)
      return [{ id: "sleep", status: "fail", summary: "a summary", fix: ["a fix"] }]
    },
  })
  const ask = (headers: Record<string, string>, body: unknown = { protocol: 1, command: "frizz-dev", port: 9393 }) =>
    app.request(`http://127.0.0.1:${port}/_frizz/control/away`, {
      method: "POST",
      headers: { host: `127.0.0.1:${port}`, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    })
  for (const token of ["host-capability", "machine-capability"]) {
    const answered = await ask({ "x-frizz-launch-token": token })
    assert.equal(answered.status, 200, token)
    const { protocol, lines } = (await answered.json()) as { protocol: number; lines: string[] }
    assert.equal(protocol, 1)
    assert.ok(lines.some((line) => line.includes("a summary")))
    assert.ok(lines.some((line) => line.includes("a fix")))
  }
  assert.deepEqual(asked[0], { command: "frizz-dev", port: 9393 }, "the fixes name the launcher and the board's public port")
  // A launcher that sends neither gets the registry launcher's name and this server's port.
  await ask({ "x-frizz-launch-token": "machine-capability" }, { protocol: 1 })
  assert.deepEqual(asked.at(-1), { command: "npx frizz", port })
  assert.equal((await ask({})).status, 403)
  assert.equal((await ask({ "x-frizz-launch-token": "forged" })).status, 403)
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability", origin: `http://localhost:${port}` })).status, 403)
  const away = encodeCallerStamp({ via: "public", remote: "127.0.0.1", host: "maple.frizz.sh", session: "s1", access: "full" })
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability", [CALLER_HEADER]: away })).status, 403)
  assert.equal((await ask({ "x-frizz-launch-token": "machine-capability" }, { protocol: 2 })).status, 400)
  assert.equal(asked.length, 3, "a refused request reads nothing")
})

test("HTTP/CORS rejects every cross-loopback Host/Origin pair before reads, preflights, or mutation bodies", async () => {
  const port = 49_177
  let dispatchCalls = 0
  const app = originTestApp(port, () => { dispatchCalls++ })
  const authorities = [
    { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` },
    { host: `localhost:${port}`, origin: `http://localhost:${port}` },
    { host: `[::1]:${port}`, origin: `http://[::1]:${port}` },
  ]

  for (const target of authorities) {
    for (const source of authorities) {
      if (target.host === source.host) continue
      const headers = { host: target.host, origin: source.origin }

      const read = await app.request(`http://127.0.0.1:${port}/_frizz/health`, { headers })
      assert.equal(read.status, 403, `read ${source.origin} -> ${target.host}`)
      assert.equal(read.headers.get("access-control-allow-origin"), null)

      const preflight = await app.request(`http://127.0.0.1:${port}/_frizz/rpc/dispatch`, {
        method: "OPTIONS",
        headers: {
          ...headers,
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      })
      assert.equal(preflight.status, 403, `preflight ${source.origin} -> ${target.host}`)
      assert.equal(preflight.headers.get("access-control-allow-origin"), null)

      const mutation = await app.request(`http://127.0.0.1:${port}/_frizz/rpc/dispatch`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ prompt: "must not dispatch", slug: "must-not-dispatch" }),
      })
      assert.equal(mutation.status, 403, `mutation ${source.origin} -> ${target.host}`)
      assert.equal(mutation.headers.get("access-control-allow-origin"), null)
    }
  }
  assert.equal(dispatchCalls, 0, "rejected cross-authority bodies never reach the RPC handler")
})

test("HTTP/CORS preserves same-authority desktop/PWA preflights and valid mutation routing", async () => {
  const port = 49_177
  let dispatchCalls = 0
  const app = originTestApp(port, () => { dispatchCalls++ })
  for (const { host, origin } of [
    { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` },
    { host: `localhost:${port}`, origin: `http://localhost:${port}` },
    { host: `[::1]:${port}`, origin: `http://[::1]:${port}` },
  ]) {
    const preflight = await app.request(`http://127.0.0.1:${port}/_frizz/rpc/dispatch`, {
      method: "OPTIONS",
      headers: {
        host,
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    })
    assert.equal(preflight.status, 204, origin)
    assert.equal(preflight.headers.get("access-control-allow-origin"), origin)
    assert.match(preflight.headers.get("access-control-allow-headers") ?? "", /content-type/i)

    const mutation = await app.request(`http://127.0.0.1:${port}/_frizz/rpc/dispatch`, {
      method: "POST",
      headers: { host, origin, "content-type": "application/json" },
      body: JSON.stringify({ prompt: "same-authority dispatch", slug: "authority-probe" }),
    })
    assert.equal(mutation.status, 200, `${origin} reaches the typed mutation handler`)
    assert.equal(mutation.headers.get("access-control-allow-origin"), origin)
  }
  const sameOriginMetadataOnly = await app.request(`http://127.0.0.1:${port}/_frizz/rpc/dispatch`, {
    method: "POST",
    headers: {
      host: `127.0.0.1:${port}`,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify({ prompt: "same-origin metadata dispatch", slug: "authority-probe" }),
  })
  assert.equal(sameOriginMetadataOnly.status, 200, "same-origin Fetch Metadata preserves the no-Origin PWA path")
  assert.equal(dispatchCalls, 4)
})

// A rejected input must name what was wrong. The envelope used to carry zod's nested `format()` OBJECT,
// which the web client cannot render — every validation failure app-wide surfaced as the opaque
// "RPC <name> failed", and that is what hid a real snooze timer-format bug from the operator.
test("a rejected RPC input returns a readable string message, not an unrenderable object", async () => {
  const port = 49_177
  const app = originTestApp(port)
  const res = await app.request(`http://127.0.0.1:${port}/_frizz/rpc/setThreadSnooze`, {
    method: "POST",
    headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
    body: JSON.stringify({ slug: "some-thread", until: "2026-07-24T17:00:00Z" }),
  })
  assert.equal(res.status, 400)
  const body = (await res.json()) as { error: unknown }
  assert.equal(typeof body.error, "string", "the web client only surfaces a string error verbatim")
  assert.match(body.error as string, /until: .*ISO-8601 UTC instant/)
})

test("HTTP control plane rejects hostile/prefix/port/Host/forwarded origin tricks", async () => {
  const port = 49_177
  const app = originTestApp(port)
  const request = (headers: Record<string, string>) => app.request(`http://127.0.0.1:${port}/_frizz/health`, { headers })
  const validHost = `127.0.0.1:${port}`

  const hostileOrigins = [
    "http://evil.example",
    `http://localhost.evil.example:${port}`,
    `http://127.0.0.1.evil.example:${port}`,
    `http://127.0.0.1:${port + 1}`,
    `http://127.1:${port}`,
    `http://2130706433:${port}`,
    `http://0177.0.0.1:${port}`,
    `HTTP://LOCALHOST:${port}`,
    `http://localhost:${port}/`,
    `http://xn--localhst-sbh:${port}`,
    `http://%6cocalhost:${port}`,
    `http://[0:0:0:0:0:0:0:1]:${port}`,
    `http://[::ffff:127.0.0.1]:${port}`,
    "null",
  ]
  for (const origin of hostileOrigins) {
    assert.equal((await request({ host: validHost, origin })).status, 403, origin)
    const preflight = await app.request(`http://127.0.0.1:${port}/_frizz/rpc/dispatch`, {
      method: "OPTIONS",
      headers: {
        host: validHost,
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    })
    assert.equal(preflight.status, 403, `preflight ${origin}`)
    assert.equal(preflight.headers.get("access-control-allow-origin"), null)
  }
  const hostileHosts = [
    `localhost.evil.example:${port}`,
    `127.0.0.1.evil.example:${port}`,
    `127.0.0.1:${port + 1}`,
    `127.1:${port}`,
    `2130706433:${port}`,
    `0177.0.0.1:${port}`,
    `xn--localhst-sbh:${port}`,
    `%6cocalhost:${port}`,
    `[0:0:0:0:0:0:0:1]:${port}`,
    `[::ffff:127.0.0.1]:${port}`,
  ]
  for (const host of hostileHosts) {
    assert.equal((await request({ host })).status, 403, host)
    const preflight = await app.request(`http://127.0.0.1:${port}/_frizz/rpc/dispatch`, {
      method: "OPTIONS",
      headers: {
        host,
        origin: `http://127.0.0.1:${port}`,
        "access-control-request-method": "POST",
      },
    })
    assert.equal(preflight.status, 403, `preflight Host ${host}`)
  }
  for (const name of [
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-port",
    "x-forwarded-proto",
  ]) {
    assert.equal((await request({
      host: validHost,
      origin: `http://127.0.0.1:${port}`,
      [name]: name === "forwarded" ? "" : "attacker-controlled",
    })).status, 403, name)
  }
  assert.equal((await app.request(`http://127.0.0.1:${port}/_frizz/local-image`, {
    headers: { host: validHost, "sec-fetch-site": "cross-site" },
  })).status, 403, "a cross-site browser cannot use the CLI's missing-Origin exception")
  // A history load of a tab the board opened (back, forward, iOS reviving a discarded tab) says `none`.
  const fromHistory = { host: validHost, "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }
  assert.notEqual((await app.request(`http://127.0.0.1:${port}/_frizz/local-file?path=x`, { headers: fromHistory })).status, 403, "a history load of a file tab passes the gate")
  assert.notEqual((await app.request(`http://127.0.0.1:${port}/_frizz/local-image?path=x`, { headers: fromHistory })).status, 403, "a history load of an image tab passes the gate")
  assert.equal((await app.request(`http://127.0.0.1:${port}/_frizz/rpc/board`, { headers: fromHistory })).status, 403, "`none` opens no RPC")
  assert.equal((await app.request(`http://127.0.0.1:${port}/_frizz/local-file?path=x`, { method: "POST", headers: fromHistory })).status, 403, "nor a write")
  assert.equal((await app.request(`http://127.0.0.1:${port}/_frizz/local-image?path=x`, { headers: { ...fromHistory, "sec-fetch-dest": "iframe" } })).status, 403, "nor a frame some other page holds")
})

function fixtures() {
  const root = mkdtempSync(join(tmpdir(), "frizz-img-"))
  const img = join(root, "shot.png")
  writeFileSync(img, PNG)
  return { root, img }
}

test("allowed: absolute png → 200 with content-type", () => {
  const { img } = fixtures()
  const r = resolveLocalImage(img)
  assert.equal(r.status, 200)
  if (r.status === 200) {
    assert.equal(r.contentType, "image/png")
    assert.equal(r.size, PNG.length)
  }
})

test("unconfined: an image ANYWHERE on disk renders → 200 (no trusted-root gate)", () => {
  // The proxy deliberately renders any readable local image, not just workspace/tmp ones — a
  // screenshot under ~/Desktop, /var/folders, wherever. This is the behavior the maintainer asked for.
  const outside = mkdtempSync(join(tmpdir(), "frizz-anywhere-"))
  const img = join(outside, "anywhere.png")
  writeFileSync(img, PNG)
  assert.equal(resolveLocalImage(img).status, 200)
})

test("non-image path → 400 (wrong extension, e.g. /etc/passwd)", () => {
  assert.equal(resolveLocalImage("/etc/passwd").status, 400)
})

test("relative path → 400", () => {
  assert.equal(resolveLocalImage("shot.png").status, 400)
})

test("non-image extension → 400", () => {
  const { root } = fixtures()
  const txt = join(root, "note.txt")
  writeFileSync(txt, "hi")
  assert.equal(resolveLocalImage(txt).status, 400)
})

test("missing file → 404", () => {
  const { root } = fixtures()
  assert.equal(resolveLocalImage(join(root, "nope.png")).status, 404)
})

test("/_frizz/local-image route serves an agent screenshot under /tmp end-to-end", async (t) => {
  const port = 49_233
  const app = originTestApp(port)
  // A Claude-Code-scratchpad-shaped screenshot under the shared temp tree, driven through the REAL route.
  // Named /tmp on purpose, so the suite's own TMPDIR does not hold it and it is removed here.
  const scratch = mkdtempSync(join("/tmp", "claude-501-worker-"))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const shot = join(scratch, "summary-dark-crop.png")
  writeFileSync(shot, PNG)
  const served = await app.request(`http://127.0.0.1:${port}/_frizz/local-image?path=${encodeURIComponent(shot)}`, {
    headers: { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" },
  })
  assert.equal(served.status, 200, "worker screenshot serves")
  assert.equal(served.headers.get("content-type"), "image/png")
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), PNG)
})

test("/_frizz/local-image?w= answers a shrunken copy with a tag, and a 304 to a page that holds it", async (t) => {
  const port = 49_236
  const root = mkdtempSync(join(tmpdir(), "frizz-picture-route-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const app = originTestApp(port, undefined, { pictureRenditionDir: join(root, "cache") })
  const shot = join(root, "wide.png")
  const original = noisyPng(1000, 500)
  writeFileSync(shot, original)
  const url = `http://127.0.0.1:${port}/_frizz/local-image?path=${encodeURIComponent(shot)}&w=320`
  const headers = { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" }
  const copy = await app.request(url, { headers })
  assert.equal(copy.status, 200)
  assert.equal(copy.headers.get("content-type"), "image/png")
  const etag = copy.headers.get("etag")
  assert.match(etag ?? "", /-w320\./)
  const body = Buffer.from(await copy.arrayBuffer())
  assert.ok(body.length < original.length, `${body.length} < ${original.length}`)
  assert.equal(Number(copy.headers.get("content-length")), body.length)
  const again = await app.request(url, { headers: { ...headers, "if-none-match": etag! } })
  assert.equal(again.status, 304)
  assert.equal((await again.arrayBuffer()).byteLength, 0)
})

test("/_frizz/local-image route plays a video: byte ranges, a HEAD with no body, a 416 past the end", async () => {
  const port = 49_235
  const app = originTestApp(port)
  const dir = mkdtempSync(join(tmpdir(), "frizz-video-route-"))
  const video = join(dir, "flow.webm")
  const bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 253))
  writeFileSync(video, bytes)
  const url = `http://127.0.0.1:${port}/_frizz/local-image?path=${encodeURIComponent(video)}`
  const headers = { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" }

  // What a <video> sends first, and then for a seek.
  const opening = await app.request(url, { headers: { ...headers, range: "bytes=0-" } })
  assert.equal(opening.status, 206)
  assert.equal(opening.headers.get("content-range"), "bytes 0-4095/4096")
  assert.deepEqual(Buffer.from(await opening.arrayBuffer()), bytes)
  const seek = await app.request(url, { headers: { ...headers, range: "bytes=1000-1999" } })
  assert.equal(seek.status, 206)
  assert.equal(seek.headers.get("content-type"), "video/webm")
  assert.equal(seek.headers.get("content-length"), "1000")
  assert.equal(seek.headers.get("accept-ranges"), "bytes")
  assert.deepEqual(Buffer.from(await seek.arrayBuffer()), bytes.subarray(1000, 2000))

  const whole = await app.request(url, { headers })
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get("accept-ranges"), "bytes")
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), bytes)

  const head = await app.request(url, { method: "HEAD", headers })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get("content-length"), "4096")
  assert.equal((await head.arrayBuffer()).byteLength, 0)

  const past = await app.request(url, { headers: { ...headers, range: "bytes=4096-" } })
  assert.equal(past.status, 416)
  assert.equal(past.headers.get("content-range"), "bytes */4096")
})

test("/_frizz/local-file serves a PDF inline, an HTML page as a sandboxed document, everything else as a sandboxed download, and nothing outside the roots", async () => {
  const port = 49_236
  // No thread has registered a checkout, so the readers' roots are the directory ones alone.
  const app = originTestApp(port, undefined, {}, undefined, { storage: { registeredCheckoutPaths: () => [] } as unknown as AppContext["storage"] })
  const dir = mkdtempSync(join(tmpdir(), "frizz-local-file-route-"))
  const headers = { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" }
  const get = (path: string, init: RequestInit = {}) =>
    app.request(`http://127.0.0.1:${port}/_frizz/local-file?path=${encodeURIComponent(path)}`, { headers, ...init })
  const pdfBytes = Buffer.from("%PDF-1.7\n%âã\n1 0 obj\n<<>>\nendobj\n\u0000trailer\n%%EOF\n", "latin1")
  writeFileSync(join(dir, "report (final).pdf"), pdfBytes)
  // A page that RUNS, and would own the board if it were served on Frizz's origin unsandboxed.
  writeFileSync(join(dir, "page.html"), "<script>parent.document.title = 'owned'</script>")
  writeFileSync(join(dir, "data.txt"), "<script>alert(1)</script>")
  // An `.html` name on bytes that are not one, the HTML twin of decoy.pdf below.
  symlinkSync(join(dir, "data.txt"), join(dir, "decoy.html"))
  writeFileSync(join(dir, "archive.zip"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]))
  writeFileSync(join(dir, "empty.bin"), "")
  // A `.pdf` name on bytes that are not one: the PDF shape needs the CANONICAL path to be a PDF too.
  symlinkSync(join(dir, "page.html"), join(dir, "decoy.pdf"))

  const pdf = await get(join(dir, "report (final).pdf"))
  assert.equal(pdf.status, 200)
  assert.equal(pdf.headers.get("content-type"), "application/pdf")
  assert.equal(pdf.headers.get("content-disposition"), "inline; filename*=UTF-8''report%20%28final%29.pdf")
  assert.equal(pdf.headers.get("x-content-type-options"), "nosniff")
  assert.equal(pdf.headers.get("content-security-policy"), null, "a sandbox keeps Chrome's PDF viewer from loading")
  assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), pdfBytes)

  // An HTML page is a document the browser shows, in a sandbox with no `allow-same-origin`: its scripts
  // run on an opaque origin, which the origin gate refuses like any other site, and nothing may frame it.
  const page = await get(join(dir, "page.html"))
  assert.equal(page.status, 200)
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8")
  assert.equal(page.headers.get("content-disposition"), "inline; filename*=UTF-8''page.html")
  const csp = page.headers.get("content-security-policy") ?? ""
  assert.match(csp, /^sandbox allow-scripts /u)
  assert.doesNotMatch(csp, /allow-same-origin|allow-top-navigation/u)
  assert.match(csp, /frame-ancestors 'none'/u)
  // And it sends nothing back to Frizz: nothing it loads may name the board or plain `http:`, and no
  // fetch, socket or form submission goes anywhere.
  const directives = new Map(csp.split(/;\s*/u).map((d) => { const [name, ...values] = d.trim().split(/\s+/u); return [name!, values] as const }))
  assert.deepEqual(directives.get("default-src")?.filter((v) => /^(?:'self'|http:|\*)$/u.test(v)), [])
  assert.deepEqual(directives.get("connect-src"), ["'none'"])
  assert.deepEqual(directives.get("form-action"), ["'none'"])
  assert.equal(page.headers.get("referrer-policy"), "no-referrer")
  assert.equal(page.headers.get("x-content-type-options"), "nosniff")
  // What that page's own requests look like to the gate: a POST stamped `Origin: null`.
  const fromPage = await app.request(`http://127.0.0.1:${port}/_frizz/rpc/x`, { method: "POST", headers: { host: `127.0.0.1:${port}`, origin: "null", "sec-fetch-site": "cross-site" } })
  assert.equal(fromPage.status, 403)

  // The page is sent with the script that stands in for what the sandbox refuses it (page-sandbox.ts), and every
  // header speaks of that, not of the file.
  const sent = withPageScript(Buffer.from("<script>parent.document.title = 'owned'</script>"), pageScript())
  assert.equal(page.headers.get("content-length"), String(sent.length))
  assert.equal((await get(join(dir, "page.html"), { method: "HEAD" })).headers.get("content-length"), String(sent.length))

  // The page as Frizz frames it to take comments (`feedback=1`): the same bytes with one script after them, in
  // the same sandbox but for who may frame it, and an entity of its own to a cache. Nothing else has that shape.
  const feedback = (name: string) => app.request(`http://127.0.0.1:${port}/_frizz/local-file?path=${encodeURIComponent(join(dir, name))}&feedback=1`, { headers })
  const framed = await feedback("page.html")
  assert.equal(framed.headers.get("content-security-policy"), csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"))
  assert.notEqual(framed.headers.get("etag"), page.headers.get("etag"))
  const framedBody = await framed.text()
  const ownBody = await page.text()
  assert.equal(ownBody, sent.toString())
  assert.ok(framedBody.startsWith(ownBody))
  const [, script] = /^<script>([^]*)<\/script>$/u.exec(framedBody.slice(ownBody.length)) ?? []
  assert.ok(script && !script.includes("</script"), "one script, that nothing in it closes early")
  assert.doesNotThrow(() => new Script(script))
  for (const name of ["data.txt", "decoy.html"]) {
    assert.equal((await feedback(name)).headers.get("content-security-policy"), "default-src 'none'; sandbox", name)
  }

  for (const name of ["data.txt", "archive.zip", "decoy.pdf", "decoy.html"]) {
    const download = await get(join(dir, name))
    assert.equal(download.status, 200, name)
    assert.equal(download.headers.get("content-type"), "application/octet-stream", name)
    assert.match(download.headers.get("content-disposition") ?? "", /^attachment; filename\*=UTF-8''/u, name)
    assert.equal(download.headers.get("content-security-policy"), "default-src 'none'; sandbox", name)
    assert.equal(download.headers.get("x-content-type-options"), "nosniff", name)
  }

  const head = await get(join(dir, "report (final).pdf"), { method: "HEAD" })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get("content-length"), String(pdfBytes.length))
  assert.equal((await head.arrayBuffer()).byteLength, 0)
  const empty = await get(join(dir, "empty.bin"))
  assert.equal(empty.status, 200)
  assert.equal((await empty.arrayBuffer()).byteLength, 0)

  // One answer for every refusal: gone, relative, outside home and the temp trees, and no path at all.
  for (const path of [join(dir, "gone.pdf"), "report.pdf", "/etc/hosts", ""]) {
    assert.equal((await get(path)).status, 404, path)
  }
  // And the origin gate in front of it, like every route: a cross-site page cannot pull a file.
  assert.equal((await get(join(dir, "report (final).pdf"), { headers: { host: `127.0.0.1:${port}`, origin: "https://evil.example" } })).status, 403)
})

test("an HTML page opened in a tab gets the key to its own address, and nobody else's address opens with it", async () => {
  const port = 49_239
  const data = mkdtempSync(join(tmpdir(), "frizz-page-key-"))
  const stateDir = join(data, "projects", "p1")
  mkdirSync(stateDir, { recursive: true })
  const app = originTestApp(port, undefined, {}, stateDir, { storage: { registeredCheckoutPaths: () => [] } as unknown as AppContext["storage"] })
  writeFileSync(join(data, "a&b.html"), "<button onclick='location.reload()'>Start over</button>")
  writeFileSync(join(data, "other.html"), "<p>Another page</p>")
  writeFileSync(join(data, "report.pdf"), "%PDF-1.7\n")
  const at = (name: string) => `?path=${encodeURIComponent(join(data, name))}`
  const load = (search: string, site: string, extra: Record<string, string> = {}) => app.request(`http://127.0.0.1:${port}/_frizz/local-file${search}`, {
    headers: { host: `127.0.0.1:${port}`, "sec-fetch-site": site, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", ...extra },
  })

  const opened = await load(`${at("a&b.html")}&step=2`, "same-origin")
  assert.equal(opened.status, 302)
  const keyed = opened.headers.get("location")!
  assert.ok(keyed.startsWith(`${at("a&b.html")}&step=2&page-key=`), "the page's own query is left as it was")
  const page = await load(keyed, "same-origin")
  assert.equal(page.status, 200)
  assert.equal((await load(keyed, "same-origin", { "if-none-match": page.headers.get("etag")! })).status, 304)

  // What `location.reload()` in the sandbox, and the browser's own reload, send.
  assert.equal((await load(keyed, "cross-site")).status, 200)
  assert.equal((await load(at("a&b.html"), "cross-site")).status, 403, "another site's link")
  const key = keyed.slice(keyed.indexOf("&page-key="))
  assert.equal((await load(at("other.html") + key, "cross-site")).status, 403, "one page's key opens no other")
  assert.equal((await load(`${at("a&b.html")}&page-key=`, "cross-site")).status, 403)
  assert.equal((await load(`${keyed}x`, "cross-site")).status, 403)
  // A key from another machine, or an old one, is replaced rather than sent round again, however it is spelled.
  for (const stale of ["page-key=stale", "page-key", "page%2Dkey=stale"]) {
    assert.equal((await load(`${at("a&b.html")}&${stale}`, "same-origin")).headers.get("location"), at("a&b.html") + key, stale)
  }

  // Only a page can reload itself as another site, and only in a tab: the board's own reads go nowhere.
  assert.equal((await load(at("report.pdf"), "same-origin")).status, 200)
  assert.equal((await load(at("a&b.html"), "same-origin", { "sec-fetch-dest": "iframe" })).status, 200)
  assert.equal((await load(at("gone.html"), "same-origin")).status, 404)
})

test("/_frizz/local-file revalidates: an unchanged file is a bodiless 304, a rewritten one is new, and a page goes out compressed", async () => {
  const port = 49_238
  const app = originTestApp(port, undefined, {}, undefined, { storage: { registeredCheckoutPaths: () => [] } as unknown as AppContext["storage"] })
  const dir = mkdtempSync(join(tmpdir(), "frizz-local-file-etag-"))
  const headers = { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" }
  const get = (path: string, extra: Record<string, string> = {}) =>
    app.request(`http://127.0.0.1:${port}/_frizz/local-file?path=${encodeURIComponent(path)}`, { headers: { ...headers, ...extra } })
  // A worker's mockup: markup repeated, as a page of cards is.
  const markup = `<!doctype html><title>Options</title>${"<section class=card><h2>Option</h2><p>A card a worker drew.</p></section>".repeat(400)}`
  const page = join(dir, "options.html")
  writeFileSync(page, markup)

  const first = await get(page, { "accept-encoding": "gzip, deflate, br" })
  assert.equal(first.status, 200)
  assert.equal(first.headers.get("cache-control"), "private, no-cache")
  assert.equal(first.headers.get("content-encoding"), "br")
  assert.equal(first.headers.get("content-length"), null, "the file's length is not the compressed body's")
  const compressed = Buffer.from(await first.arrayBuffer())
  assert.ok(compressed.length < markup.length / 10, `${compressed.length} bytes for a ${markup.length}-byte page`)
  assert.equal(brotliDecompressSync(compressed).toString(), withPageScript(Buffer.from(markup), pageScript()).toString())
  // The sandbox and the rest of the page's headers ride along unchanged.
  assert.match(first.headers.get("content-security-policy") ?? "", /^sandbox allow-scripts /u)
  const etag = first.headers.get("etag") ?? ""
  assert.match(etag, /^W\/"/u)

  assert.match(first.headers.get("vary") ?? "", /\bAccept-Encoding\b/u)
  const again = await get(page, { "if-none-match": etag, "accept-encoding": "br" })
  assert.equal(again.status, 304)
  assert.match(again.headers.get("vary") ?? "", /\bAccept-Encoding\b/u, "a 304 names what the answer varies with, as its 200 did")
  assert.equal((await again.arrayBuffer()).byteLength, 0)
  assert.equal(again.headers.get("etag"), etag)

  // Rewritten in place, even to the same length: a new tag, and the new bytes.
  writeFileSync(page, markup.replace("Options", "Choices"))
  const rewritten = await get(page, { "if-none-match": etag })
  assert.equal(rewritten.status, 200)
  assert.notEqual(rewritten.headers.get("etag"), etag)
  assert.equal(rewritten.headers.get("content-encoding"), null, "no accept-encoding, no compression")
  assert.match(rewritten.headers.get("vary") ?? "", /\bAccept-Encoding\b/u, "the uncompressed page varies too")
  assert.match(await rewritten.text(), /<title>Choices<\/title>/u)

  // A PDF is compressed inside already: whole, as before, but revalidated the same way.
  const pdf = join(dir, "report.pdf")
  writeFileSync(pdf, Buffer.from("%PDF-1.7\n" + "x".repeat(4000)))
  const report = await get(pdf, { "accept-encoding": "br" })
  assert.equal(report.headers.get("content-encoding"), null)
  assert.doesNotMatch(report.headers.get("vary") ?? "", /Accept-Encoding/u, "a PDF is never compressed, so it varies with nothing")
  assert.equal(report.headers.get("content-length"), "4009")
  assert.equal((await get(pdf, { "if-none-match": report.headers.get("etag") ?? "" })).status, 304)
})

test("/_frizz/local-visualization binds a directive basename to the owning thread session", async () => {
  const port = 49_234
  const projectDir = mkdtempSync(join(tmpdir(), "frizz-inline-vis-route-"))
  const dir = join(projectDir, ".codex", "visualizations", "2026", "07", "22", "session-a")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "spend-chart.html"), "<section>bound visualization</section>")
  const app = originTestApp(port, undefined, {}, "/tmp/origin-test-state", {
    project: {
      id: "origin-test-project",
      dir: projectDir,
      stateDir: "/tmp/origin-test-state",
      cwdSlug: "-tmp-origin-test-project",
      name: "origin-test",
      label: "local/origin-test",
    },
    storage: { getSession: (slug: string) => slug === "spend-thread" ? { session_id: "session-a" } : undefined } as AppContext["storage"],
  })
  const headers = { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" }
  const served = await app.request(`http://127.0.0.1:${port}/_frizz/local-visualization?slug=spend-thread&file=spend-chart.html`, { headers })
  assert.equal(served.status, 200)
  assert.match(served.headers.get("content-security-policy") ?? "", /default-src 'none'/)
  assert.equal(served.headers.get("x-content-type-options"), "nosniff")
  assert.match(await served.text(), /bound visualization/)

  const probe = await app.request(`http://127.0.0.1:${port}/_frizz/local-visualization?slug=spend-thread&file=spend-chart.html`, { method: "HEAD", headers })
  assert.equal(probe.status, 200)
  assert.equal(await probe.text(), "")

  const unowned = await app.request(`http://127.0.0.1:${port}/_frizz/local-visualization?slug=other&file=spend-chart.html`, { headers })
  assert.equal(unowned.status, 400)
})

test("symlink to a real image resolves and renders → 200; a dangling symlink → 404", () => {
  const { root } = fixtures()
  const outside = mkdtempSync(join(tmpdir(), "frizz-out-"))
  writeFileSync(join(outside, "real.png"), PNG)
  const link = join(root, "link.png")
  symlinkSync(join(outside, "real.png"), link)
  assert.equal(resolveLocalImage(link).status, 200) // realpath resolves to a real image → served
  const dangling = join(root, "dangling.png")
  symlinkSync(join(outside, "gone.png"), dangling)
  assert.equal(resolveLocalImage(dangling).status, 404) // realpath throws on a dangling link → clean 404
})

test("/_frizz/attach accepts the allowlist (docs, office, data, archives), rejects extensionless/unknown/oversized, and keeps the uploaded name", async () => {
  const port = 49_231
  const stateDir = mkdtempSync(join(tmpdir(), "frizz-attach-"))
  const app = originTestApp(port, undefined, {}, stateDir)
  const b64 = (s: string) => Buffer.from(s).toString("base64")
  const attach = (body: unknown) =>
    app.request(`http://127.0.0.1:${port}/_frizz/attach`, {
      method: "POST",
      headers: { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin", "content-type": "application/json" },
      body: JSON.stringify(body),
    })

  const pathOf = async (body: unknown) => {
    const res = await attach(body)
    assert.equal(res.status, 200)
    return (await res.json() as { path: string }).path
  }

  // A document (PDF): accepted and on disk under the name it was uploaded with — spaces, dots and case
  // intact — in a folder of its own. Separator-agnostic: path.join gives `\attachments\…` on win32.
  const pdfPath = await pathOf({ name: "My Report v2.PDF", data: b64("%PDF-1.4 hello") })
  assert.match(pdfPath, /[\\/]attachments[\\/]\d+-[0-9a-f]{8}[\\/]My Report v2\.PDF$/)
  assert.equal(readFileSync(pdfPath, "utf8"), "%PDF-1.4 hello")

  // The same name twice: two paths, both still called what was uploaded, neither overwriting the other.
  const again = await pathOf({ name: "My Report v2.PDF", data: b64("second") })
  assert.notEqual(again, pdfPath)
  assert.equal(basename(again), "My Report v2.PDF")
  assert.equal(readFileSync(pdfPath, "utf8"), "%PDF-1.4 hello")

  // A macOS screenshot's narrow no-break space reads as the plain space it looks like, which is the
  // only space the transcript's path grammar takes; a newline or a backtick, which would break the
  // message line the path rides on, becomes a dash.
  assert.equal(basename(await pathOf({ name: "Screenshot 2026-10-15 at 9.41.23 AM.png", data: b64("\x89PNG") })), "Screenshot 2026-10-15 at 9.41.23 AM.png")
  assert.equal(basename(await pathOf({ name: "a`b\u0000c.md", data: b64("x") })), "a-b-c.md")

  // A client path never leaves the folder: only its last segment is kept.
  const escaped = await pathOf({ name: "../../../etc/evil.md", data: b64("x") })
  assert.equal(basename(escaped), "evil.md")
  assert.equal(basename(dirname(dirname(escaped))), "attachments")
  assert.equal(basename(await pathOf({ name: "..\\..\\.png", data: b64("x") })), "file.png")

  // A name past the filesystem's 255-byte limit is cut, keeping its extension.
  const long = basename(await pathOf({ name: `${"é".repeat(200)}.csv`, data: b64("x") }))
  assert.ok(Buffer.byteLength(long) <= 255)
  assert.match(long, /^é+\.csv$/)

  // A text/code file and an image are both allowed.
  assert.equal((await attach({ name: "notes.md", data: b64("# hi") })).status, 200)
  assert.equal((await attach({ name: "main.ts", data: b64("export {}") })).status, 200)
  assert.equal((await attach({ name: "shot.png", data: b64("\x89PNG") })).status, 200)

  // Office, data and archive formats are allowed too — a worker installs openpyxl/duckdb/unzip and
  // reads them. Refusing them only moved the conversion onto the person dropping the file.
  assert.equal((await attach({ name: "sheet.xlsx", data: b64("x") })).status, 200)
  assert.equal((await attach({ name: "doc.docx", data: b64("x") })).status, 200)
  assert.equal((await attach({ name: "deck.pptx", data: b64("x") })).status, 200)
  assert.equal((await attach({ name: "events.parquet", data: b64("x") })).status, 200)
  assert.equal((await attach({ name: "app.sqlite3", data: b64("x") })).status, 200)
  assert.equal((await attach({ name: "logs.tar.gz", data: b64("x") })).status, 200)
  assert.equal((await attach({ name: "archive.zip", data: b64("x") })).status, 200)

  // Extension-less and off-list types are still rejected — the allowlist is still an allowlist.
  assert.equal((await attach({ name: "README", data: b64("x") })).status, 400)
  assert.equal((await attach({ name: "installer.dmg", data: b64("x") })).status, 400)
  assert.equal((await attach({ name: "tool.exe", data: b64("x") })).status, 400)

  // The base64 payload cap is enforced (ATTACHMENT_MAX_BASE64_CHARS = 25_000_000).
  assert.equal((await attach({ name: "big.pdf", data: "A".repeat(25_000_001) })).status, 400)
})

test("/_frizz/attach/piece and /commit join a file sent in pieces, in any order, and refuse one that does not add up", async () => {
  const port = 49_237
  const stateDir = mkdtempSync(join(tmpdir(), "frizz-attach-pieces-"))
  const app = originTestApp(port, undefined, {}, stateDir)
  const post = async (route: string, body: unknown) => {
    const res = await app.request(`http://127.0.0.1:${port}/_frizz/${route}`, {
      method: "POST",
      headers: { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin", "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    return { status: res.status, json: (await res.json()) as { path?: string; piece?: number; error?: string } }
  }
  const upload = "0123456789abcdef0123456789abcdef"
  const file = Buffer.alloc(ATTACHMENT_PIECE_BYTES * 2 + 1000)
  for (let i = 0; i < file.length; i++) file[i] = (i * 7) % 251
  const pieces = [0, 1, 2].map((part) => file.subarray(part * ATTACHMENT_PIECE_BYTES, (part + 1) * ATTACHMENT_PIECE_BYTES).toString("base64"))

  // Out of order, as three pieces in flight at once arrive. A piece answers with its number and is no file yet.
  for (const part of [2, 0]) assert.deepEqual(await post("attach/piece", { upload, part, data: pieces[part] }), { status: 200, json: { piece: part } })
  assert.ok(!existsSync(join(stateDir, "attachments")), "a piece landed where a worker could be handed it")
  // A commit before every piece is in is refused, and keeps what it has for the piece still coming.
  assert.deepEqual(await post("attach/commit", { upload, parts: 3, name: "IMG_7630.PNG" }), { status: 400, json: { error: "missing piece" } })
  assert.equal((await post("attach/piece", { upload, part: 1, data: pieces[1] })).status, 200)
  const done = await post("attach/commit", { upload, parts: 3, name: "IMG_7630.PNG" })
  assert.equal(done.status, 200, JSON.stringify(done.json))
  assert.equal(basename(done.json.path ?? ""), "IMG_7630.PNG")
  assert.equal(basename(dirname(dirname(done.json.path ?? ""))), "attachments")
  assert.ok(readFileSync(done.json.path ?? "").equals(file), "the joined file is not the file sent")
  assert.ok(!existsSync(join(stateDir, "attachment-pieces", upload)), "the pieces outlived their commit")
  // Committed once: a second commit of the same upload has nothing to join.
  assert.equal((await post("attach/commit", { upload, parts: 3, name: "IMG_7630.PNG" })).json.error, "missing piece")

  // The commit holds the whole-file gates: the type allowlist, and pieces that are what the browser says they are.
  const other = "fedcba9876543210fedcba9876543210"
  assert.equal((await post("attach/piece", { upload: other, part: 0, data: pieces[0] })).status, 200)
  assert.equal((await post("attach/commit", { upload: other, parts: 1, name: "tool.exe" })).json.error, "unsupported file type")
  assert.equal((await post("attach/piece", { upload: other, part: 1, data: pieces[1] })).status, 200)
  assert.equal((await post("attach/commit", { upload: other, parts: 1, name: "a.png" })).json.error, "bad payload", "a piece past the count")
  assert.ok(!existsSync(join(stateDir, "attachment-pieces", other)), "a refused upload kept its pieces")

  // A piece names its upload and its place exactly, and carries no more than a piece.
  for (const body of [
    { upload: "../../etc", part: 0, data: "eA==" },
    { upload: upload.toUpperCase(), part: 0, data: "eA==" },
    { upload, part: -1, data: "eA==" },
    { upload, part: 1.5, data: "eA==" },
    { upload, part: ATTACHMENT_MAX_PIECES, data: "eA==" },
    { upload, part: 0, data: "" },
    { upload, part: 0, data: "A".repeat(ATTACHMENT_PIECE_MAX_BASE64_CHARS + 4) },
  ]) assert.deepEqual(await post("attach/piece", body), { status: 400, json: { error: "bad payload" } }, JSON.stringify(body).slice(0, 80))
  assert.equal((await post("attach/commit", { upload, parts: ATTACHMENT_MAX_PIECES + 1, name: "a.png" })).json.error, "bad payload")
  assert.equal((await post("attach/commit", { upload, parts: 0, name: "a.png" })).json.error, "bad payload")
})

test("/_frizz/attach and /attach/piece take a file's own bytes, its name or place in the query, under the same gates", async () => {
  const port = 49_239
  const stateDir = mkdtempSync(join(tmpdir(), "frizz-attach-binary-"))
  const app = originTestApp(port, undefined, {}, stateDir)
  const put = async (route: string, bytes: Buffer) => {
    const res = await app.request(`http://127.0.0.1:${port}/_frizz/${route}`, {
      method: "POST",
      headers: { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin", "content-type": "application/octet-stream" },
      body: new Uint8Array(bytes),
    })
    return { status: res.status, json: (await res.json()) as { path?: string; piece?: number; error?: string } }
  }
  const file = Buffer.alloc(ATTACHMENT_PIECE_BYTES * 2 + 1000)
  for (let i = 0; i < file.length; i++) file[i] = (i * 7) % 251

  // Whole: the bytes as sent, under the name as uploaded (a `#` and spaces survive the query).
  const small = file.subarray(0, 5000)
  const whole = await put(`attach?name=${encodeURIComponent("Screenshot #2 at 9.41.png")}`, small)
  assert.equal(whole.status, 200, JSON.stringify(whole.json))
  assert.equal(basename(whole.json.path ?? ""), "Screenshot #2 at 9.41.png")
  assert.ok(readFileSync(whole.json.path ?? "").equals(small))
  assert.equal((await put("attach?name=tool.exe", small)).json.error, "unsupported file type")
  assert.equal((await put("attach", small)).json.error, "unsupported file type", "no name")

  // Pieces: binary bodies, joined by the same JSON commit.
  const upload = "0123456789abcdef0123456789abcdef"
  for (const part of [2, 0, 1]) {
    const piece = file.subarray(part * ATTACHMENT_PIECE_BYTES, (part + 1) * ATTACHMENT_PIECE_BYTES)
    assert.deepEqual(await put(`attach/piece?upload=${upload}&part=${part}`, piece), { status: 200, json: { piece: part } })
  }
  const commit = await app.request(`http://127.0.0.1:${port}/_frizz/attach/commit`, {
    method: "POST",
    headers: { host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin", "content-type": "application/json" },
    body: JSON.stringify({ upload, parts: 3, name: "IMG_7630.PNG" }),
  })
  const done = (await commit.json()) as { path?: string }
  assert.ok(readFileSync(done.path ?? "").equals(file), "the joined file is not the file sent")

  for (const query of [`upload=../../etc&part=0`, `upload=${upload}&part=-1`, `upload=${upload}&part=1.5`, `upload=${upload}&part=${ATTACHMENT_MAX_PIECES}`, `upload=${upload}`]) {
    assert.deepEqual(await put(`attach/piece?${query}`, small), { status: 400, json: { error: "bad payload" } }, query)
  }
  assert.deepEqual(await put(`attach/piece?upload=${upload}&part=0`, Buffer.alloc(0)), { status: 400, json: { error: "bad payload" } }, "an empty piece")
  assert.deepEqual(await put(`attach/piece?upload=${upload}&part=0`, Buffer.alloc(ATTACHMENT_PIECE_BYTES + 1)), { status: 400, json: { error: "bad payload" } }, "more than a piece")
})

// The /events board stream was the single reason a healthy Ctrl-C never finished: Hono wires
// `c.req.raw.signal` → `stream.abort()` ONLY on old Bun, so on Node the sole way to end a streaming
// handler is CANCELLING its response body. index.ts's pipeToApp therefore cancels the reader when the
// request aborts. Pin BOTH halves — the trap and the fix — so that cancel can never be "simplified"
// back into an AbortController that this handler cannot hear.
test("/_frizz/events ends when its response body is cancelled, and an aborted request signal alone does not", async () => {
  const port = 49_181
  let unsubscribed = 0
  const app = originTestApp(port, undefined, {}, "/tmp/origin-test-state", {
    bus: { subscribe: () => () => { unsubscribed++ } },
    board: { snapshotState: async () => ({ board: {}, seq: 0 }) },
  } as unknown as Partial<AppContext>)

  const controller = new AbortController()
  const res = await app.request(`http://127.0.0.1:${port}/_frizz/events`, {
    headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` },
    signal: controller.signal,
  })
  assert.equal(res.status, 200)
  const reader = res.body!.getReader()
  await reader.read() // the connect keyframe

  controller.abort()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(unsubscribed, 0, "aborting the request signal alone leaves a hono stream running on Node")

  await reader.cancel()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(unsubscribed, 1, "cancelling the response body is what actually ends the stream")
})

// A subscriber that stops reading had every board delta queued for it in the server for as long as it
// stayed connected. It is closed once what waits for it passes the cap, and reconnects to a keyframe.
test("/_frizz/events closes a subscriber that stops reading once what waits for it passes the cap", async () => {
  const port = 49_182
  let publish: (event: unknown) => void = () => {}
  let unsubscribed = 0
  const app = originTestApp(port, undefined, {}, "/tmp/origin-test-state", {
    bus: { subscribe: (fn: (event: unknown) => void) => { publish = fn; return () => { unsubscribed++ } } },
    board: { snapshotState: async () => ({ board: {}, seq: 0 }) },
  } as unknown as Partial<AppContext>)
  const res = await app.request(`http://127.0.0.1:${port}/_frizz/events`, {
    headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` },
  })
  const reader = res.body!.getReader() // nothing is read until the cap is passed
  await new Promise((resolve) => setTimeout(resolve, 20)) // the keyframe is queued
  const delta = { type: "notify", text: "x".repeat(256 * 1024) }
  const deltas = Math.ceil(EVENTS_MAX_QUEUED_BYTES / (256 * 1024)) + 8
  for (let i = 0; i < deltas; i++) publish(delta)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(unsubscribed, 1, "the subscriber is closed")
  let frames = 0
  for (;;) {
    const { done } = await reader.read()
    if (done) break
    frames++
  }
  assert.ok(frames < deltas, `the stream ends without the ${deltas} deltas a stalled subscriber was sent (read ${frames})`)
})

// A client gone while the connect keyframe was read aborted the stream before anything listened for it,
// and its bus subscription and heartbeat ran for as long as the server did.
test("/_frizz/events lets go of its subscription when its client leaves before the keyframe", async () => {
  const port = 49_183
  let unsubscribed = 0
  let releaseBoard: () => void = () => {}
  const app = originTestApp(port, undefined, {}, "/tmp/origin-test-state", {
    bus: { subscribe: () => () => { unsubscribed++ } },
    board: { snapshotState: () => new Promise((resolve) => { releaseBoard = () => resolve({ board: {}, seq: 0 }) }) },
  } as unknown as Partial<AppContext>)
  const res = await app.request(`http://127.0.0.1:${port}/_frizz/events`, {
    headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` },
  })
  await res.body!.cancel()
  releaseBoard()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(unsubscribed, 1)
})
