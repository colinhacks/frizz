import assert from "node:assert/strict"
import { createServer, request, type IncomingHttpHeaders, type RequestListener } from "node:http"
import { connect as netConnect } from "node:net"
import { once } from "node:events"
import { test } from "node:test"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { ATTACHMENT_MAX_BASE64_CHARS } from "@frizz/shared"
import {
  RestartSupervisorProxy,
  SUPERVISOR_RESTART_PATH,
  SUPERVISOR_UPDATE_RESTART_PATH,
  SUPERVISOR_STATUS_PATH,
  SUPERVISOR_CHECK_UPDATE_PATH,
  SUPERVISOR_ACCESS_CODE_PATH,
  SUPERVISOR_SESSIONS_PATH,
  SUPERVISOR_SIGN_OUT_PATH,
  SUPERVISOR_OPEN_NOW_PATH,
  type RemoteLink,
  type RestartResult,
} from "./restart-supervisor.ts"
import { fileSessionDirectory, loadOrCreateSessionKey, readSessionEpoch, rotateSessionKey, SESSION_EPOCH } from "./access-codes.ts"
import { signOutOlderSessionEpoch } from "./session-epoch-child.ts"
import { CALLER_HEADER, decodeCallerStamp, encodeCallerStamp } from "./audit.ts"
import { ATTACHMENT_MAX_BODY_BYTES } from "./attachment-intake.ts"
import { projectStateDir } from "./frizz-paths.ts"
import { withPageKey } from "./page-key.ts"
import { registerProject } from "./project-registry.ts"
import { encodePng } from "./raster.ts"

async function listen(handler: RequestListener) {
  const server = createServer(handler)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address === "object")
  return {
    server,
    port: address.port,
    close: async () => {
      server.closeAllConnections()
      server.close()
      await once(server, "close")
    },
  }
}

async function get(port: number, path: string, method = "GET") {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path,
      method,
      headers: { origin: `http://127.0.0.1:${port}` },
    }, (res) => {
      let body = ""
      res.setEncoding("utf8")
      res.on("data", (chunk) => { body += chunk })
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.once("error", reject)
    req.end()
  })
}

async function getBytes(port: number, path: string, headers: Record<string, string> = {}, method = "GET") {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers, method }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => { chunks.push(chunk) })
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.once("error", reject)
    req.end()
  })
}

async function child(label: string) {
  return listen((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" })
    res.end(`${label}:${req.url}`)
  })
}

test("public restart supervisor preserves routes, does not restart initial/subresource requests, and recovers a dead child", async () => {
  let current = await child("one")
  let restarts = 0
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    restart: async (): Promise<RestartResult> => {
      restarts++
      await current.close().catch(() => undefined)
      current = await child(`generation-${restarts + 1}`)
      return { state: "ready" }
    },
  })
  try {
    await proxy.listen()
    assert.equal((await get(port, "/thread/demo?tab=terminal")).body, "one:/thread/demo?tab=terminal")
    assert.equal((await get(port, "/assets/app.css")).body, "one:/assets/app.css")
    assert.equal(restarts, 0, "ordinary initial and subresource requests never restart Frizz")

    assert.equal((await get(port, SUPERVISOR_RESTART_PATH, "POST")).status, 202)
    assert.equal((await get(port, "/thread/demo?tab=terminal")).body, "generation-2:/thread/demo?tab=terminal")

    // Simulate a crash that leaves the durable proxy still bound. Restart remains available without
    // talking to the dead child first.
    await current.close()
    assert.equal((await get(port, SUPERVISOR_RESTART_PATH, "POST")).status, 202)
    assert.equal((await get(port, "/thread/demo?tab=terminal")).body, "generation-3:/thread/demo?tab=terminal")
    assert.equal(restarts, 2)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("public supervisor serves local images without entering or requiring the disposable child", async () => {
  const image = Buffer.from("89504e470d0a1a0a", "hex")
  const imageDir = mkdtempSync(join(tmpdir(), "frizz-supervisor-image-"))
  const imagePath = join(imageDir, "handoff.png")
  writeFileSync(imagePath, image)

  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => undefined,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    const path = `/_frizz/local-image?path=${encodeURIComponent(imagePath)}`
    const served = await getBytes(port, path, { "sec-fetch-site": "same-origin" })
    assert.equal(served.status, 200)
    assert.equal(served.headers["content-type"], "image/png")
    assert.equal(served.headers["cache-control"], "private, max-age=60, no-transform")
    assert.deepEqual(served.body, image)

    const head = await getBytes(port, path, { "sec-fetch-site": "same-origin" }, "HEAD")
    assert.equal(head.status, 200)
    assert.equal(head.headers["content-length"], String(image.length))
    assert.equal(head.body.length, 0)

    const cors = await getBytes(port, path, { origin: `http://127.0.0.1:${port}` })
    assert.equal(cors.status, 200)
    assert.equal(cors.headers["access-control-allow-origin"], `http://127.0.0.1:${port}`)

    assert.equal((await getBytes(port, path)).status, 403, "missing browser authority stays forbidden")
    assert.equal((await getBytes(port, path, { origin: "http://attacker.invalid" })).status, 403)

    // The tab the board opened, loaded again from history: back, forward, or iOS reviving a discarded
    // tab, which WebKit marks `none`. The browser's own load, so it is served like the first open.
    const fromHistory = { "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }
    const revisited = await getBytes(port, path, fromHistory)
    assert.equal(revisited.status, 200, "a history load of the image tab is served")
    assert.deepEqual(revisited.body, image)
    assert.equal((await getBytes(port, path, { ...fromHistory, "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" })).status, 403, "`none` admits a navigation only")
    assert.equal((await getBytes(port, path, { ...fromHistory, "sec-fetch-dest": "iframe" })).status, 403, "and only into a tab")
    // Another site's link still lands on a refusal, now a page with a way back rather than a bare word.
    const linked = await getBytes(port, path, { ...fromHistory, "sec-fetch-site": "cross-site" })
    assert.equal(linked.status, 403)
    assert.match(String(linked.headers["content-type"]), /text\/html/)
    assert.equal(linked.headers["cross-origin-opener-policy"], "same-origin", "the page keeps no handle for the site that opened it")
    assert.match(linked.body.toString("utf8"), /href="\/"/)
    assert.equal((await getBytes(port, path, { "sec-fetch-site": "cross-site", "sec-fetch-dest": "image" })).body.toString("utf8"), "Forbidden", "a subresource keeps the plain refusal")
    assert.equal((await get(port, "/ordinary-route")).status, 503, "only local images bypass an unavailable child")

    // A lightbox video keeps playing through a restart: the supervisor answers its byte ranges too.
    const videoPath = join(imageDir, "flow.webm")
    const video = Buffer.from(Array.from({ length: 2048 }, (_, i) => i % 241))
    writeFileSync(videoPath, video)
    const videoUrl = `/_frizz/local-image?path=${encodeURIComponent(videoPath)}`
    const range = await getBytes(port, videoUrl, { "sec-fetch-site": "same-origin", range: "bytes=1024-1535" })
    assert.equal(range.status, 206)
    assert.equal(range.headers["content-type"], "video/webm")
    assert.equal(range.headers["content-range"], "bytes 1024-1535/2048")
    assert.equal(range.headers["accept-ranges"], "bytes")
    assert.deepEqual(range.body, video.subarray(1024, 1536))
    const past = await getBytes(port, videoUrl, { "sec-fetch-site": "same-origin", range: "bytes=2048-" })
    assert.equal(past.status, 416)
    assert.equal(past.headers["content-range"], "bytes */2048")
  } finally {
    await proxy.close().catch(() => undefined)
  }
})

test("public supervisor answers /local-image?w= as the app does: a shrunken copy, its tag, and a 304", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "frizz-supervisor-picture-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const rgba = new Uint8Array(1000 * 500 * 4)
  let state = 3
  for (let i = 0; i < rgba.length; i++) {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    rgba[i] = i % 4 === 3 ? 255 : (state >> 16) & 0xff
  }
  const original = encodePng({ width: 1000, height: 500, rgba })
  const shot = join(root, "wide.png")
  writeFileSync(shot, original)
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => undefined,
    restart: async () => ({ state: "ready" }),
    pictureRenditionDir: join(root, "cache"),
  })
  try {
    await proxy.listen()
    // The project-prefixed spelling, which every project's page builds.
    const path = `/_frizz/some-project/local-image?path=${encodeURIComponent(shot)}&w=320`
    const copy = await getBytes(port, path, { "sec-fetch-site": "same-origin" })
    assert.equal(copy.status, 200)
    assert.equal(copy.headers["content-type"], "image/png")
    assert.ok(copy.body.length < original.length, `${copy.body.length} < ${original.length}`)
    assert.equal(Number(copy.headers["content-length"]), copy.body.length)
    const etag = String(copy.headers.etag)
    assert.match(etag, /-w320\./)
    const again = await getBytes(port, path, { "sec-fetch-site": "same-origin", "if-none-match": etag })
    assert.equal(again.status, 304)
    assert.equal(again.body.length, 0)
    // The original is still the original, under the file's own tag rather than the copy's.
    const whole = await getBytes(port, `/_frizz/local-image?path=${encodeURIComponent(shot)}`, { "sec-fetch-site": "same-origin" })
    assert.deepEqual(whole.body, original)
    assert.ok(whole.headers.etag)
    assert.notEqual(whole.headers.etag, etag)
  } finally {
    await proxy.close().catch(() => undefined)
  }
})

test("repeat restart clicks coalesce and status is served by the public owner", async () => {
  const current = await child("one")
  let calls = 0
  let release!: (result: RestartResult) => void
  const waiting = new Promise<RestartResult>((resolve) => { release = resolve })
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    restart: () => { calls++; return waiting },
  })
  try {
    await proxy.listen()
    const first = get(port, SUPERVISOR_RESTART_PATH, "POST")
    const second = get(port, SUPERVISOR_RESTART_PATH, "POST")
    await eventually(() => calls === 1 ? calls : undefined, "the one coalesced restart action")
    assert.match((await get(port, SUPERVISOR_STATUS_PATH)).body, /restarting/)
    release({ state: "ready" })
    assert.deepEqual((await Promise.all([first, second])).map((response) => response.status), [202, 202])
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("an unchanged status is a bodiless 304, and a restart changes its tag", async () => {
  const current = await child("one")
  let release: ((result: RestartResult) => void) | undefined
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, childPort: () => current.port, restart: () => new Promise<RestartResult>((resolve) => { release = resolve }) })
  const origin = { origin: `http://127.0.0.1:${port}` }
  try {
    await proxy.listen()
    const first = await getBytes(port, SUPERVISOR_STATUS_PATH, origin)
    assert.equal(first.status, 200)
    assert.equal(first.headers["cache-control"], "private, no-cache, no-transform", "stored, and asked for every time")
    const etag = String(first.headers.etag)
    assert.match(etag, /^W\/"/)
    const again = await getBytes(port, SUPERVISOR_STATUS_PATH, { ...origin, "if-none-match": etag })
    assert.equal(again.status, 304)
    assert.equal(again.body.length, 0)
    assert.equal(again.headers.etag, etag)

    // A restart is a different answer: never the cached one.
    // The restart's own answer waits for the restart, which this test holds open until it has looked.
    const restart = getBytes(port, SUPERVISOR_RESTART_PATH, origin, "POST")
    await eventually(() => (release ? true : undefined), "the restart action")
    const during = await getBytes(port, SUPERVISOR_STATUS_PATH, { ...origin, "if-none-match": etag })
    assert.equal(during.status, 200)
    assert.match(during.body.toString(), /"state":"restarting"/)
    assert.notEqual(during.headers.etag, etag)
    release!({ state: "ready" })
    assert.equal((await restart).status, 202)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("public supervisor fails closed on a forbidden restart or occupied public port", async () => {
  const current = await child("one")
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    const denied = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: SUPERVISOR_RESTART_PATH, method: "POST" }, (res) => resolve(res.statusCode ?? 0))
      req.once("error", reject)
      req.end()
    })
    assert.equal(denied, 403)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }

  const blocker = await listen((_req, res) => res.end())
  const occupied = new RestartSupervisorProxy({ port: blocker.port, childPort: () => undefined, restart: async () => ({ state: "ready" }) })
  await assert.rejects(occupied.listen())
  await blocker.close()
})

test("update-and-restart is explicit and never falls through to an ordinary restart", async () => {
  const current = await child("one")
  const port = await freePort()
  let ordinary = 0
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    restart: async () => { ordinary++; return { state: "ready" } },
  })
  try {
    await proxy.listen()
    const response = await get(port, SUPERVISOR_UPDATE_RESTART_PATH, "POST")
    assert.equal(response.status, 409)
    assert.match(response.body, /immutable Frizz artifact/)
    assert.equal(ordinary, 0)
    assert.match((await get(port, SUPERVISOR_STATUS_PATH)).body, /"updateRestart":false/)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

// 2026-12-02: a phone offered an update while an agent's merge sat half-done in the checkout. By the
// click the checkout matched the running build again, the update refused, and the page drew a red
// "Restart failed" card over a healthy Frizz. Nothing to install is answered before anything starts.
test("an update with nothing to install is refused up front, marked current, and never started", async () => {
  const current = await child("one")
  const port = await freePort()
  let updates = 0
  let installable = false
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
    updateRestart: async () => { updates++; return { state: "restarting" } },
    alreadyCurrent: async () => installable ? undefined : "Frizz is already running this checkout (abc1234)",
  })
  try {
    await proxy.listen()
    const refused = await get(port, SUPERVISOR_UPDATE_RESTART_PATH, "POST")
    assert.equal(refused.status, 409)
    assert.deepEqual(JSON.parse(refused.body), { protocol: 1, state: "failed", current: true, message: "Frizz is already running this checkout (abc1234)" })
    assert.equal(updates, 0)
    // Nothing was attempted, so the board still reads ready rather than failed.
    assert.equal(JSON.parse((await get(port, SUPERVISOR_STATUS_PATH)).body).state, "ready")

    installable = true
    assert.equal((await get(port, SUPERVISOR_UPDATE_RESTART_PATH, "POST")).status, 202)
    await new Promise((resume) => setTimeout(resume, 10))
    assert.equal(updates, 1)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("a check that cannot answer lets the update go ahead", async () => {
  const current = await child("one")
  const port = await freePort()
  let updates = 0
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
    updateRestart: async () => { updates++; return { state: "restarting" } },
    alreadyCurrent: async () => { throw new Error("registry unreachable") },
  })
  try {
    await proxy.listen()
    assert.equal((await get(port, SUPERVISOR_UPDATE_RESTART_PATH, "POST")).status, 202)
    await new Promise((resume) => setTimeout(resume, 10))
    assert.equal(updates, 1)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("a check that has not answered within its limit lets the update go ahead without holding the click", async () => {
  const current = await child("one")
  const port = await freePort()
  let updates = 0
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
    updateRestart: async () => { updates++; return { state: "restarting" } },
    alreadyCurrent: () => new Promise(() => undefined),
    alreadyCurrentTimeoutMs: 50,
  })
  try {
    await proxy.listen()
    const started = Date.now()
    assert.equal((await get(port, SUPERVISOR_UPDATE_RESTART_PATH, "POST")).status, 202)
    assert.ok(Date.now() - started < 1_000, "the click was held past the check's limit")
    await new Promise((resume) => setTimeout(resume, 10))
    assert.equal(updates, 1)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("status advertises Update & Restart only when the durable supervisor owns that capability", async () => {
  const current = await child("one")
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
    updateRestart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    assert.match((await get(port, SUPERVISOR_STATUS_PATH)).body, /"updateRestart":true/)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

// The launcher is the ONLY thing that can answer "is this a development build". The client used to
// guess with `import.meta.env.DEV`, which is false in every artifact frizz-dev builds — so the dev-only
// Restart-worker verb was compiled out of the build its author ran all day. Absent must keep meaning
// "no", so a published Frizz never grows a dev affordance.
test("status reports a development build only when the launcher says so", async () => {
  for (const [name, dev, expected] of [
    ["frizz-dev / pnpm dev", true, /"dev":true/],
    ["the published frizz bin", undefined, /^(?!.*"dev")/s],
  ] as [string, boolean | undefined, RegExp][]) {
    const current = await child(`dev-${String(dev)}`)
    const port = await freePort()
    const proxy = new RestartSupervisorProxy({
      port,
      childPort: () => current.port,
      restart: async () => ({ state: "ready" }),
      ...(dev === undefined ? {} : { dev }),
    })
    try {
      await proxy.listen()
      assert.match((await get(port, SUPERVISOR_STATUS_PATH)).body, expected, name)
    } finally {
      await proxy.close().catch(() => undefined)
      await current.close().catch(() => undefined)
    }
  }
})

// Only a launcher that can name versions sends them, so the fields ride the same launcher-only contract
// as `updateAvailable`: absent for legacy supervisors, and `updateVersion` absent until the launcher has
// actually observed something newer.
test("status names the running and newer versions only when the launcher supplies them", async () => {
  const current = await child("versioned")
  const port = await freePort()
  let observed: string | undefined
  let running = "0.4.2"
  let newerLauncher: string | undefined
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
    version: () => running,
    launcherVersion: "0.4.0",
    updateVersion: () => observed,
    launcherUpdate: () => newerLauncher,
    launcherGlobalInstall: true,
    launcherUpdateCommands: ["npm i -g frizz@latest", "frizz restart"],
  })
  const barePort = await freePort()
  const bare = new RestartSupervisorProxy({
    port: barePort,
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    await bare.listen()
    const before = (await get(port, SUPERVISOR_STATUS_PATH)).body
    assert.match(before, /"version":"0\.4\.2"/)
    assert.match(before, /"launcherVersion":"0\.4\.0"/)
    assert.match(before, /"launcherGlobalInstall":true/)
    assert.doesNotMatch(before, /"updateVersion"/, "no observed newer version yet")
    assert.doesNotMatch(before, /"launcherUpdate/, "and no newer launcher seen, nor how to get one")
    newerLauncher = "0.4.1"
    const behind = JSON.parse((await get(port, SUPERVISOR_STATUS_PATH)).body)
    assert.equal(behind.launcherUpdate, "0.4.1", "a newer launcher is named once the launcher has seen one")
    assert.deepEqual(behind.launcherUpdateCommands, ["npm i -g frizz@latest", "frizz restart"])
    observed = "0.5.0"
    assert.match((await get(port, SUPERVISOR_STATUS_PATH)).body, /"updateVersion":"0\.5\.0"/)
    running = "0.4.3"
    assert.match((await get(port, SUPERVISOR_STATUS_PATH)).body, /"version":"0\.4\.3"/, "a child-only commit can update the running version without replacing the listener")
    const versionless = (await get(barePort, SUPERVISOR_STATUS_PATH)).body
    assert.doesNotMatch(versionless, /"version"|"launcherVersion"|"updateVersion"|"launcherUpdate|"launcherGlobalInstall"/, "a legacy supervisor stays byte-identical")
  } finally {
    await proxy.close().catch(() => undefined)
    await bare.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

// "Check for updates": the launcher looks now, and the answer carries the fresh reading. A launcher that
// cannot look says so with a 409 and never advertises the verb, and a failed look is the click's answer.
test("check-update runs the launcher's check and answers with the status it produced", async () => {
  const current = await child("checking")
  const port = await freePort()
  let observed: string | undefined
  let checkedAt: number | undefined
  let checks = 0
  let fail: string | undefined
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
    updateRestart: async () => ({ state: "ready" }),
    updateAvailable: () => observed !== undefined,
    version: "0.4.2",
    updateVersion: () => observed,
    updateCheckedAt: () => checkedAt,
    checkForUpdate: async () => {
      checks += 1
      if (fail) throw new Error(fail)
      observed = "0.4.3"
      checkedAt = 1_800_000_000_000
    },
  })
  const barePort = await freePort()
  const bare = new RestartSupervisorProxy({ port: barePort, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    await bare.listen()
    const before = (await get(port, SUPERVISOR_STATUS_PATH)).body
    assert.match(before, /"checkUpdate":true/, "a launcher that can look advertises it")
    assert.doesNotMatch(before, /"updateCheckedAt"/, "and has not looked yet")
    assert.equal((await get(port, SUPERVISOR_CHECK_UPDATE_PATH)).status, 405, "a GET changes nothing")
    const checked = await get(port, SUPERVISOR_CHECK_UPDATE_PATH, "POST")
    assert.equal(checked.status, 200)
    assert.equal(checks, 1)
    assert.match(checked.body, /"updateAvailable":true/)
    assert.match(checked.body, /"updateVersion":"0\.4\.3"/)
    assert.match(checked.body, /"updateCheckedAt":1800000000000/)
    fail = "registry unreachable"
    const failed = await get(port, SUPERVISOR_CHECK_UPDATE_PATH, "POST")
    assert.equal(failed.status, 502)
    assert.match(failed.body, /registry unreachable/)
    assert.doesNotMatch((await get(barePort, SUPERVISOR_STATUS_PATH)).body, /"checkUpdate"|"updateCheckedAt"/, "a launcher that cannot look stays byte-identical")
    assert.equal((await get(barePort, SUPERVISOR_CHECK_UPDATE_PATH, "POST")).status, 409)
  } finally {
    await proxy.close().catch(() => undefined)
    await bare.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

// Changed deliberately (audit 2026-09-11, finding 6). This test used to pin "restarting" for the whole
// update, prepare phase included — which put every open tab behind the blocking overlay for the entire
// npm install, while the old child underneath was healthy and serving. The 202 acknowledgement still
// says "restarting"; /status now reports what the OWNER's delegate reports, and stamps its "ready" as
// `preparing` (additive, absent otherwise) until the delegate itself says the drain has begun.
test("update acknowledgement is accepted, but status follows the owner delegate through prepare and drain", async () => {
  const current = await child("old-but-still-serving")
  const port = await freePort()
  let release!: (result: RestartResult) => void
  const building = new Promise<RestartResult>((resolve) => { release = resolve })
  let delegated: { state: "ready" | "restarting"; artifactDigest?: string } = { state: "ready", artifactDigest: "old-artifact" }
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    // The disposable child serves requests while the durable owner prepares its successor artifact.
    status: () => delegated,
    restart: async () => ({ state: "ready" }),
    updateRestart: () => building,
  })
  try {
    await proxy.listen()
    const update = await get(port, SUPERVISOR_UPDATE_RESTART_PATH, "POST")
    assert.equal(update.status, 202)
    assert.match(update.body, /"state":"restarting"/)
    const preparing = JSON.parse((await get(port, SUPERVISOR_STATUS_PATH)).body)
    assert.equal(preparing.state, "ready", "the old child is untouched while the candidate is prepared")
    assert.equal(preparing.preparing, true)
    assert.equal(preparing.artifactDigest, "old-artifact")
    assert.equal((await get(port, "/still-live")).body, "old-but-still-serving:/still-live")
    // The owner starts draining: its delegate says so, and the stamp leaves with the "ready" it qualified.
    delegated = { state: "restarting" }
    const draining = JSON.parse((await get(port, SUPERVISOR_STATUS_PATH)).body)
    assert.equal(draining.state, "restarting")
    assert.equal("preparing" in draining, false)
    delegated = { state: "ready", artifactDigest: "new-artifact" }
    release({ state: "ready" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const settled = JSON.parse((await get(port, SUPERVISOR_STATUS_PATH)).body)
    assert.equal(settled.state, "ready")
    assert.equal("preparing" in settled, false, "the stamp is an in-flight qualifier, not a state")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

// What a restart or an update is doing rides on the status the page already polls (2026-11-15): the
// delegate's `progress` beside "restarting" while a server boots, and beside the stamped "ready" while an
// update downloads ahead of its restart. `prepareProgress` tells the board an update will report that,
// so its click raises no overlay; frizz-dev reports none and keeps it.
test("status carries the delegate's progress, and says when an update's prepare phase reports it", async () => {
  const current = await child("serving")
  const port = await freePort()
  const view = (kind: "prepare" | "restart") => ({ kind, title: kind === "prepare" ? "Getting 0.15.56 ready" : "Restarting Frizz", elapsedMs: 1_000, steps: [], openNow: false })
  let delegated: { state: "ready" | "restarting"; progress?: ReturnType<typeof view> } = { state: "ready" }
  let release!: (result: RestartResult) => void
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    status: () => delegated,
    restart: async () => ({ state: "ready" }),
    updateRestart: () => new Promise<RestartResult>((resolve) => { release = resolve }),
    prepareProgress: true,
  })
  const devPort = await freePort()
  const dev = new RestartSupervisorProxy({ port: devPort, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    await dev.listen()
    assert.equal(JSON.parse((await get(port, SUPERVISOR_STATUS_PATH)).body).prepareProgress, true)
    assert.equal("prepareProgress" in JSON.parse((await get(devPort, SUPERVISOR_STATUS_PATH)).body), false, "frizz-dev's payload is unchanged")
    assert.equal((await get(port, SUPERVISOR_UPDATE_RESTART_PATH, "POST")).status, 202)
    delegated = { state: "ready", progress: view("prepare") }
    const preparing = JSON.parse((await get(port, SUPERVISOR_STATUS_PATH)).body)
    assert.equal(preparing.state, "ready")
    assert.equal(preparing.preparing, true)
    assert.equal(preparing.progress.title, "Getting 0.15.56 ready")
    delegated = { state: "restarting", progress: view("restart") }
    const booting = JSON.parse((await get(port, SUPERVISOR_STATUS_PATH)).body)
    assert.equal(booting.state, "restarting")
    assert.equal(booting.progress.kind, "restart")
    release({ state: "ready" })
  } finally {
    await proxy.close().catch(() => undefined)
    await dev.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("open now is a POST the launcher answers 202 when it asked the boot, 409 when it could not", async () => {
  const current = await child("booting")
  const port = await freePort()
  const asked: number[] = []
  let answer = { ok: true } as { ok: boolean; message?: string }
  const proxy = new RestartSupervisorProxy({
    port,
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
    openNow: () => { asked.push(Date.now()); return answer },
  })
  const oldPort = await freePort()
  const old = new RestartSupervisorProxy({ port: oldPort, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    await old.listen()
    const accepted = await get(port, SUPERVISOR_OPEN_NOW_PATH, "POST")
    assert.equal(accepted.status, 202)
    assert.equal(JSON.parse(accepted.body).ok, true)
    answer = { ok: false, message: "no boot is waiting on a download" }
    const refused = await get(port, SUPERVISOR_OPEN_NOW_PATH, "POST")
    assert.equal(refused.status, 409)
    assert.equal(JSON.parse(refused.body).message, "no boot is waiting on a download")
    assert.equal(asked.length, 2)
    assert.notEqual((await get(port, SUPERVISOR_OPEN_NOW_PATH, "GET")).status, 202, "only a POST asks")
    assert.equal(asked.length, 2)
    assert.equal((await get(oldPort, SUPERVISOR_OPEN_NOW_PATH, "POST")).status, 409, "a launcher that cannot ask its child says so")
  } finally {
    await proxy.close().catch(() => undefined)
    await old.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

// A RESTART drains the child the moment it is accepted, and a proxy with no owner delegate has nothing
// truer to say than the transition it acknowledged: both report "restarting" for the whole action,
// exactly as before, however long the delegate's stale "ready" lingers.
test("a plain restart, and an update with no owner delegate, report restarting throughout", async () => {
  const current = await child("draining")
  const restartPort = await freePort()
  const updatePort = await freePort()
  let releaseRestart!: (result: RestartResult) => void
  let releaseUpdate!: (result: RestartResult) => void
  const restarting = new RestartSupervisorProxy({
    port: restartPort,
    childPort: () => current.port,
    status: () => ({ state: "ready", artifactDigest: "stale" }),
    restart: () => new Promise<RestartResult>((resolve) => { releaseRestart = resolve }),
  })
  const updating = new RestartSupervisorProxy({
    port: updatePort,
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
    updateRestart: () => new Promise<RestartResult>((resolve) => { releaseUpdate = resolve }),
  })
  try {
    await restarting.listen()
    await updating.listen()
    const restart = get(restartPort, SUPERVISOR_RESTART_PATH, "POST")
    await new Promise((resolve) => setTimeout(resolve, 20))
    const midRestart = JSON.parse((await get(restartPort, SUPERVISOR_STATUS_PATH)).body)
    assert.equal(midRestart.state, "restarting", "the delegate's lingering ready never leaks through a restart")
    assert.equal("preparing" in midRestart, false)
    releaseRestart({ state: "ready" })
    assert.equal((await restart).status, 202)

    assert.equal((await get(updatePort, SUPERVISOR_UPDATE_RESTART_PATH, "POST")).status, 202)
    const midUpdate = JSON.parse((await get(updatePort, SUPERVISOR_STATUS_PATH)).body)
    assert.equal(midUpdate.state, "restarting", "no delegate: the acknowledged transition is all the proxy knows")
    assert.equal("preparing" in midUpdate, false)
    releaseUpdate({ state: "ready" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.match((await get(updatePort, SUPERVISOR_STATUS_PATH)).body, /"state":"ready"/)
  } finally {
    await restarting.close().catch(() => undefined)
    await updating.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

/** Reach the proxy with an arbitrary Host/Origin pair, the way a foreign browser would. */
async function proxied(
  port: number,
  path: string,
  headers: Record<string, string>,
  method = "GET",
): Promise<{ status: number; body: string; headers?: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let body = ""
      res.setEncoding("utf8")
      res.on("data", (chunk) => { body += chunk })
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }))
    })
    req.once("error", reject)
    req.end()
  })
}

test("the proxy refuses a foreign Origin instead of laundering it into the child's same-origin", async () => {
  // proxyHeaders REWRITES Host and Origin to the child's private loopback authority, so the child's
  // own gate sees a perfect same-origin request no matter who sent it. Without this check, any page
  // in any browser on this machine could drive the whole control plane.
  const current = await child("only")
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    const host = `127.0.0.1:${port}`
    assert.equal((await proxied(port, "/_frizz/rpc/x", { host, origin: `http://127.0.0.1:${port}` }, "POST")).status, 200)
    // A same-origin GET may legitimately omit Origin; the child still applies its own per-route rule.
    assert.equal((await proxied(port, "/assets/app.css", { host })).status, 200)
    for (const origin of ["http://evil.example", `http://localhost.evil:${port}`, `http://127.0.0.1:${port + 1}`]) {
      assert.equal((await proxied(port, "/_frizz/rpc/x", { host, origin }, "POST")).status, 403, origin)
    }
    // A Host naming somebody else is refused too, which is what stops DNS rebinding.
    assert.equal((await proxied(port, "/_frizz/rpc/x", { host: `frizz.evil:${port}` }, "POST")).status, 403)
    // ...and wordlessly: a loopback-only board has no operator arriving by name, only probes.
    assert.equal((await proxied(port, "/", { host: `frizz.evil:${port}` })).body, "Forbidden")
    assert.equal((await proxied(port, "/_frizz/rpc/x", { host, "x-forwarded-host": "evil.example" }, "POST")).status, 403)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("--host: a non-loopback bind accepts IP-literal authorities, and loopback still does not", async () => {
  const current = await child("only")
  const port = await freePort()
  // Bound to the wildcard so the test can still reach it over 127.0.0.1 while the POLICY is exposed.
  const proxy = new RestartSupervisorProxy({
    port,
    host: "0.0.0.0",
    allowedHosts: ["frizz.local"],
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    for (const authority of [`192.168.1.5:${port}`, `10.0.0.4:${port}`, `frizz.local:${port}`, `127.0.0.1:${port}`]) {
      const status = (await proxied(port, "/_frizz/rpc/x", { host: authority, origin: `http://${authority}` }, "POST")).status
      assert.equal(status, 200, authority)
    }
    // Exposure widens WHICH authority is legitimate, never the Origin-must-match-Host rule itself.
    assert.equal((await proxied(port, "/_frizz/rpc/x", { host: `192.168.1.5:${port}`, origin: "http://evil.example" }, "POST")).status, 403)
    assert.equal((await proxied(port, "/_frizz/rpc/x", { host: `evil.example:${port}` }, "POST")).status, 403)
    // Opening the board by an unlisted name is refused WITH the flag that would allow it — a bare
    // "Forbidden" sent the operator back to the IP and a guess.
    const byName = await proxied(port, "/", { host: `pupper:${port}` })
    assert.equal(byName.status, 403)
    assert.match(byName.headers?.["content-type"] ?? "", /text\/html/)
    assert.match(byName.body, /--allowed-host pupper/)
    assert.match(byName.body, /FRIZZ_ALLOWED_HOSTS=pupper/)
    // The name is echoed only when it parsed as a host — a port alias is a trick, not a typo.
    assert.equal((await proxied(port, "/", { host: `pupper:${port + 1}` })).body, "Forbidden")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("an exposed board supplies the Sec-Fetch stamp a LAN browser cannot send", async () => {
  // Chrome sends Sec-Fetch-* only to a potentially-trustworthy origin, which http://192.168.1.5 is
  // not. Frizz's missing-Origin rules ask for `sec-fetch-site: same-origin`, so without the proxy
  // vouching, --host served the shell and then 403'd every /rpc read the app made. Measured in
  // Chrome 151: the LAN request carried neither an origin nor a sec-fetch-site header.
  const seen: Array<Record<string, string | string[] | undefined>> = []
  const current = await listen((req, res) => {
    seen.push(req.headers)
    res.writeHead(200)
    res.end("ok")
  })
  const port = await freePort()
  const exposed = new RestartSupervisorProxy({ port, host: "0.0.0.0", childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await exposed.listen()
    assert.equal((await proxied(port, "/_frizz/rpc/board", { host: `192.168.1.5:${port}` })).status, 200)
    assert.equal(seen.at(-1)?.["sec-fetch-site"], "same-origin", "a LAN read is vouched for")
    assert.equal(seen.at(-1)?.["x-frizz-vouched"], "1", "and says so, so the child can ask an RPC read for the board's header")

    // Loopback is untouched even on an exposed board: the browser really can stamp that one, so the
    // real signal is forwarded and its absence stays meaningful.
    await proxied(port, "/_frizz/rpc/board", { host: `127.0.0.1:${port}`, "x-frizz-vouched": "1" })
    assert.equal(seen.at(-1)?.["sec-fetch-site"], undefined, "loopback keeps the browser's own signal")
    assert.equal(seen.at(-1)?.["x-frizz-vouched"], undefined, "and a vouch the caller wrote itself is dropped")

    // A stamp the caller supplied is never overwritten, in either direction.
    await proxied(port, "/_frizz/rpc/board", { host: `192.168.1.5:${port}`, "sec-fetch-site": "cross-site" })
    assert.equal(seen.at(-1)?.["sec-fetch-site"], "cross-site", "a declared cross-site request stays cross-site")

    // Vouching is for the Origin-LESS case only; a present Origin still has to match, and did.
    await proxied(port, "/_frizz/rpc/board", { host: `192.168.1.5:${port}`, origin: `http://192.168.1.5:${port}` })
    assert.equal(seen.at(-1)?.["sec-fetch-site"], undefined)
  } finally {
    await exposed.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("a loopback-bound proxy never vouches, so its missing-Origin posture is exactly as before", async () => {
  const seen: Array<Record<string, string | string[] | undefined>> = []
  const current = await listen((req, res) => {
    seen.push(req.headers)
    res.writeHead(200)
    res.end("ok")
  })
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    await proxied(port, "/_frizz/rpc/board", { host: `127.0.0.1:${port}` })
    assert.equal(seen.at(-1)?.["sec-fetch-site"], undefined, "the default posture invents no signal")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("a loopback-bound proxy rejects the LAN authority an exposed one would accept", async () => {
  const current = await child("only")
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    assert.equal((await proxied(port, "/_frizz/rpc/x", { host: `192.168.1.5:${port}` }, "POST")).status, 403)
    assert.equal((await proxied(port, "/_frizz/rpc/x", { host: `frizz.local:${port}` }, "POST")).status, 403)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

/** Send a raw WebSocket handshake and report whether the proxy forwarded it or hung up. */
async function upgrade(port: number, headers: Record<string, string>): Promise<"forwarded" | "refused"> {
  const socket = netConnect(port, "127.0.0.1")
  await once(socket, "connect")
  const lines = [
    "GET /ws HTTP/1.1",
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    "upgrade: websocket",
    "connection: Upgrade",
    "sec-websocket-version: 13",
    "sec-websocket-key: AQIDBAUGBwgJCgsMDQ4PEC==",
  ]
  socket.write(`${lines.join("\r\n")}\r\n\r\n`)
  try {
    let received = ""
    socket.setEncoding("utf8")
    const done = new Promise<"forwarded" | "refused">((resolve) => {
      socket.on("data", (chunk: string) => {
        received += chunk
        if (received.includes("\r\n\r\n")) resolve("forwarded")
      })
      socket.on("close", () => resolve(received.includes("\r\n\r\n") ? "forwarded" : "refused"))
      socket.on("error", () => resolve("refused"))
      // A gate that neither answers nor hangs up is its own failure. Bound it so a regression here
      // reports as a failed assertion instead of wedging the whole suite.
      setTimeout(() => resolve("refused"), 2_000).unref()
    })
    return await done
  } finally {
    socket.destroy()
  }
}

test("a WebSocket upgrade is gated at the proxy, where a browser Origin is mandatory", async () => {
  // The child requires an Origin on every upgrade, but proxyHeaders manufactures one, so the child
  // can never enforce that itself. The terminal socket is the most privileged surface Frizz has.
  const upstream = await listen((_req, res) => res.end())
  // An upgraded socket is DETACHED from the http server, so closeAllConnections() cannot reach it and
  // the server never emits 'close'. Hold them here and destroy them explicitly, or teardown hangs.
  const upgraded: import("node:stream").Duplex[] = []
  upstream.server.on("upgrade", (_req, socket) => {
    upgraded.push(socket)
    socket.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n")
  })
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    host: "0.0.0.0",
    childPort: () => upstream.port,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    assert.equal(await upgrade(port, { host: `192.168.1.5:${port}`, origin: `http://192.168.1.5:${port}` }), "forwarded")
    assert.equal(await upgrade(port, { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }), "forwarded")
    assert.equal(await upgrade(port, { host: `192.168.1.5:${port}` }), "refused", "no Origin")
    assert.equal(await upgrade(port, { host: `192.168.1.5:${port}`, origin: "http://evil.example" }), "refused")
    assert.equal(await upgrade(port, { host: `evil.example:${port}`, origin: `http://evil.example:${port}` }), "refused")

    // Regression: an upgraded socket is detached from the http server, so closeAllConnections() never
    // reaches it and close() waited on it forever. Frizz always has live WebSockets once a browser is
    // open, so this hung every shutdown that followed a real page load.
    await assert.doesNotReject(
      Promise.race([
        proxy.close(),
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error("proxy.close() hung on a live upgrade")), 3_000).unref()),
      ]),
    )
  } finally {
    await proxy.close().catch(() => undefined)
    for (const socket of upgraded) socket.destroy()
    await upstream.close().catch(() => undefined)
  }
})

async function freePort(): Promise<number> {
  const listener = await listen((_req, res) => res.end())
  const port = listener.port
  await listener.close()
  return port
}

async function eventually<T>(probe: () => T | undefined, description: string, timeoutMs = 1_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = probe()
    if (value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${description}`)
}

test("--public-origin: a tunnelled request is accepted and reaches the child with no forwarded claims", async () => {
  // The child keeps the strict loopback policy and refuses `x-forwarded-*` outright — it has to, since
  // proxyHeaders has already erased who really called. So the proxy must not just ACCEPT the tunnel's
  // request, it must strip the tunnel's headers on the way through, or every request 403s at the child.
  const seen: Array<Record<string, string | string[] | undefined>> = []
  const current = await listen((req, res) => {
    seen.push(req.headers)
    res.writeHead(200, { "content-type": "text/plain" })
    res.end("child")
  })
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://frizz.example.com",
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    // This test is about HEADER STRIPPING, not auth, so it redeems a real code for the session cookie
    // that gets past the gate. A public origin with no credential is 401 — see the bearer-gate test below.
    const minted = proxy.issueAccessCode()!
    const exchanged = await proxied(port, `/?frizz_code=${minted.code}`, { host: "frizz.example.com", origin: "https://frizz.example.com" })
    const session = String(exchanged.headers?.["set-cookie"]).split(";")[0]!
    // Exactly what cloudflared sends: the browser's Host and Origin verbatim, plus its own forwarding.
    // `x-forwarded-host` is Tailscale Serve's addition rather than cloudflared's — both are supported
    // fronts, so the accepted shape covers the union rather than one vendor's subset.
    const tunnelled = {
      host: "frizz.example.com",
      origin: "https://frizz.example.com",
      "x-forwarded-for": "203.0.113.7",
      "x-forwarded-proto": "https",
      "x-forwarded-host": "frizz.example.com",
      "sec-fetch-site": "same-origin",
      cookie: session,
    }
    assert.equal((await proxied(port, "/_frizz/rpc/x", tunnelled, "POST")).status, 200)
    const forwarded = seen.at(-1)!
    assert.equal(forwarded.host, `127.0.0.1:${current.port}`)
    assert.equal(forwarded.origin, `http://127.0.0.1:${current.port}`)
    for (const name of ["x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "x-forwarded-port", "forwarded"]) {
      assert.equal(forwarded[name], undefined, name)
    }
    // The board's own socket comes through the same gate.
    assert.equal(await upgrade(port, tunnelled), "forwarded")

    // The widening is exactly one origin wide. A neighbouring name, a scheme downgrade, and the
    // loopback caller trying to borrow the tunnel's forwarding licence are all still refused.
    assert.equal((await proxied(port, "/_frizz/rpc/x", { ...tunnelled, host: "frizz.example.com.evil", origin: "https://frizz.example.com.evil" }, "POST")).status, 403)
    assert.equal((await proxied(port, "/_frizz/rpc/x", { ...tunnelled, origin: "http://frizz.example.com" }, "POST")).status, 403)
    assert.equal(
      (await proxied(port, "/_frizz/rpc/x", { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, "x-forwarded-for": "203.0.113.7" }, "POST")).status,
      403,
    )
    // The operator's own tab on the box keeps working while a tunnel is declared.
    assert.equal((await proxied(port, "/_frizz/rpc/x", { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }, "POST")).status, 200)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

/**
 * The upgrade's real outcome: the HTTP status the proxy answered with, or "refused" if it hung up
 * without one. `upgrade()` above only asks "did any bytes come back", which cannot tell a 101 from
 * a 401 — and the bearer gate answers 401 rather than destroying the socket, so it needs this.
 */
async function upgradeStatus(port: number, headers: Record<string, string>): Promise<string> {
  const socket = netConnect(port, "127.0.0.1")
  await once(socket, "connect")
  const lines = [
    "GET /ws HTTP/1.1",
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    "upgrade: websocket",
    "connection: Upgrade",
    "sec-websocket-version: 13",
    "sec-websocket-key: AQIDBAUGBwgJCgsMDQ4PEC==",
  ]
  socket.write(`${lines.join("\r\n")}\r\n\r\n`)
  try {
    let received = ""
    socket.setEncoding("utf8")
    return await new Promise<string>((resolve) => {
      socket.on("data", (chunk: string) => {
        received += chunk
        const match = /^HTTP\/1\.1 (\d{3})/.exec(received)
        if (match) resolve(match[1]!)
      })
      socket.on("close", () => resolve(/^HTTP\/1\.1 (\d{3})/.exec(received)?.[1] ?? "refused"))
      socket.on("error", () => resolve("refused"))
      setTimeout(() => resolve("timeout"), 2_000).unref()
    })
  } finally {
    socket.destroy()
  }
}

test("a signed-out tab on a frizz.sh address is told the two ways in; a fetch or another public origin is told nothing", async () => {
  const current = await child("only")
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://maple.frizz.sh",
    command: "frizz-dev",
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
  })
  const tab = { "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }
  try {
    await proxy.listen()
    const path = "/_frizz/demo/local-file?path=%2FUsers%2Fme%2Fa%26b.html"
    const page = await proxied(port, path, { host: "maple.frizz.sh", ...tab })
    assert.equal(page.status, 401)
    assert.ok(page.body.includes(`<code>http://127.0.0.1:${port}${path}</code>`), "the same page at this board's own address and port")
    assert.ok(page.body.includes("<code>frizz-dev link</code>"), "the command this launcher was run as")

    // The address is copied and pasted, so a spent code must not ride along in it.
    const spent = await proxied(port, "/thread/x?tab=a&frizz_code=neverissued", { host: "maple.frizz.sh", ...tab })
    assert.equal(spent.status, 401)
    assert.ok(spent.body.includes(`<code>http://127.0.0.1:${port}/thread/x?tab=a</code>`))
    assert.doesNotMatch(spent.body, /neverissued/)

    const hostile = await proxied(port, "/x'<img/src=x>?q=<script>", { host: "maple.frizz.sh", ...tab })
    assert.doesNotMatch(hostile.body, /<img\/src|q=<script/)

    assert.doesNotMatch((await proxied(port, path, { host: "maple.frizz.sh" })).body, /frizz|127\.0\.0\.1/i)
    for (const origin of ["https://board.example.com", "https://notfrizz.sh", "https://a.b.frizz.sh"]) {
      proxy.setPublicOrigin(origin)
      const other = await proxied(port, "/", { host: new URL(origin).host, ...tab })
      assert.equal(other.status, 401)
      assert.doesNotMatch(other.body, /frizz|board|agent|127\.0\.0\.1/i, `${origin} must not name what lives there`)
    }
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("--public-origin without a session is not a reachable state: the gate covers page and socket", async () => {
  // Frizz has no accounts, so on a tunnelled board a session minted from a single-use code IS the
  // authorization. What must hold: loopback is never challenged, the public origin always is, and the
  // board socket is gated too — a shell reachable over ws:// without a session would make the page
  // gate theatre.
  const current = await child("only")
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://maple.frizz.sh",
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    const publicHeaders = { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" }

    // No session at all: refused, and the page must not advertise what lives here.
    const bare = await proxied(port, "/", publicHeaders)
    assert.equal(bare.status, 401)
    assert.ok(!/frizz|board|agent/i.test(bare.body), `401 page leaked product identity: ${bare.body.slice(0, 120)}`)

    // The one-time link is traded for a session cookie and bounced to a URL without the secret in it,
    // so it never lands in history, a Referer, or a screenshot.
    const minted = proxy.issueAccessCode()!
    const exchange = await proxied(port, `/thread/abc?frizz_code=${minted.code}`, publicHeaders)
    assert.equal(exchange.status, 302)
    assert.equal(exchange.headers?.location, "/thread/abc")
    // The bounce is to a path on this origin. `/.//host/` normalizes to `//host/`, which a browser
    // follows to that host: until 2026-11-09 this answered `Location: //evil.example/x?y=1`.
    const offOrigin = await proxied(port, `/.//evil.example/x?y=1&frizz_code=${proxy.issueAccessCode()!.code}`, publicHeaders)
    assert.equal(offOrigin.status, 302)
    assert.equal(offOrigin.headers?.location, "/evil.example/x?y=1")
    assert.match(String(exchange.headers?.["set-cookie"]), /__Host-frizz_session=/)
    assert.match(String(exchange.headers?.["set-cookie"]), /HttpOnly/)
    const session = String(exchange.headers?.["set-cookie"]).split(";")[0]!

    // The cookie the exchange set is accepted.
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: session })).status, 200)

    // A tampered session of the SAME LENGTH is refused — the signature, not the shape, is the proof.
    const flipped = session.slice(0, -1) + (session.endsWith("a") ? "b" : "a")
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: flipped })).status, 401)
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: "__Host-frizz_session=short" })).status, 401)

    // The key in an HTML page's address (page-key.ts) speaks for the origin alone: its reload still needs the session.
    const reload = { host: "maple.frizz.sh", "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }
    const keyed = `/_frizz/demo/local-file${withPageKey(join(mkdtempSync(join(tmpdir(), "frizz-page-key-")), "projects", "p1"), "?path=%2FUsers%2Fme%2Fa.html")}`
    assert.equal((await proxied(port, keyed, reload)).status, 401)
    assert.equal((await proxied(port, keyed, { ...reload, cookie: session })).status, 200)

    // The board socket and every terminal ride this gate too.
    assert.equal(await upgradeStatus(port, publicHeaders), "401")
    assert.equal(await upgrade(port, { ...publicHeaders, cookie: session }), "forwarded")

    // Loopback is NEVER challenged — the operator's own tab on the box keeps working untouched.
    const loopback = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }
    assert.equal((await proxied(port, "/", loopback)).status, 200)
    assert.equal(await upgrade(port, loopback), "forwarded")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("the proxy tells the child who called: loopback or public, and which session — never the cookie", async () => {
  // The child sees every request as loopback once Host and Origin are rewritten, so the audit trail
  // (audit.ts) can only attribute an action through what this proxy stamps. A relayed request arrives
  // here from loopback too, so the stamp must key on the authority, not the socket.
  const seen: (string | undefined)[] = []
  const current = await listen((req, res) => {
    seen.push(req.headers[CALLER_HEADER] as string | undefined)
    res.end("ok")
  })
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://maple.frizz.sh",
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    const loopback = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }
    const forged = encodeCallerStamp({ via: "loopback", remote: "127.0.0.1", session: "forged" })

    // The operator's own tab; a stamp the CLIENT sent is replaced, never forwarded.
    assert.equal((await proxied(port, "/", { ...loopback, [CALLER_HEADER]: forged })).status, 200)
    assert.deepEqual(decodeCallerStamp(seen.at(-1)), { via: "loopback", remote: "127.0.0.1", session: null })

    const publicHeaders = { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" }
    const exchange = await proxied(port, `/?frizz_code=${proxy.issueAccessCode()!.code}`, publicHeaders)
    const cookie = String(exchange.headers?.["set-cookie"]).split(";")[0]!
    const sessions = JSON.parse((await proxied(port, SUPERVISOR_SESSIONS_PATH, loopback)).body) as { sessions: { id: string }[] }
    const id = sessions.sessions[0]!.id

    // A relayed visitor: the public authority, the device's session RECORD id, the relay's claimed
    // client address — and a forged stamp of its own, which does not survive.
    const relayed = { ...publicHeaders, cookie, "cf-connecting-ip": "203.0.113.9", [CALLER_HEADER]: forged }
    assert.equal((await proxied(port, "/_frizz/rpc/projectsList", relayed)).status, 200)
    const stamp = decodeCallerStamp(seen.at(-1))
    assert.deepEqual(stamp, { via: "public", remote: "127.0.0.1", host: "maple.frizz.sh", clientIp: "203.0.113.9", session: id, access: "full" })
    const raw = Buffer.from(seen.at(-1)!, "base64url").toString("utf8")
    assert.ok(!raw.includes(cookie.slice("__Host-frizz_session=".length)), "the session value never leaves the proxy")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("an access code is spent once over HTTP: it mints a session, then stops working", async () => {
  // The end-to-end shape of the whole feature. The unit tests prove the store is single-use; this
  // proves the PROXY actually funnels through it, mints a session cookie, and does not keep honouring
  // the spent code just because it is still sitting in someone's URL bar.
  const current = await child("only")
  const port = await freePort()
  let consumed = 0
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://maple.frizz.sh",
    onCodeConsumed: () => { consumed++ },
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    const publicHeaders = { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" }
    const code = proxy.issueAccessCode()
    assert.ok(code, "a declared public origin can mint codes")
    assert.equal(proxy.accessUrl(code.code), `https://maple.frizz.sh/?frizz_code=${code.code}`)

    // No credential at all.
    assert.equal((await proxied(port, "/", publicHeaders)).status, 401)

    // Spending the code redirects, strips the secret from the URL, and hands back a session.
    const spent = await proxied(port, `/thread/x?frizz_code=${code.code}`, publicHeaders)
    assert.equal(spent.status, 302)
    assert.equal(spent.headers?.location, "/thread/x", "the code is stripped from the redirect target")
    const setCookie = String(spent.headers?.["set-cookie"])
    assert.match(setCookie, /__Host-frizz_session=/)
    assert.match(setCookie, /HttpOnly/)
    assert.match(setCookie, /SameSite=Lax/)
    assert.equal(consumed, 1, "consumption fires once, so a launcher can repaint the QR")

    // That session works.
    const session = /__Host-frizz_session=([^;]+)/.exec(setCookie)![1]!
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: `__Host-frizz_session=${session}` })).status, 200)
    assert.equal(await upgrade(port, { ...publicHeaders, cookie: `__Host-frizz_session=${session}` }), "forwarded")

    // The code does NOT. This is the property the standing secret never had.
    const replay = await proxied(port, `/?frizz_code=${code.code}`, publicHeaders)
    assert.equal(replay.status, 401)
    assert.match(replay.body, /already been used/, "says WHICH failure, so the operator knows to reissue")
    assert.equal(consumed, 1, "a refused replay does not fire consumption again")

    // On the device that spent it, a reopened link goes to its page: the session is what lets it in.
    const reopened = await proxied(port, `/thread/x?frizz_code=${code.code}`, { ...publicHeaders, cookie: `__Host-frizz_session=${session}` })
    assert.equal(reopened.status, 302)
    assert.equal(reopened.headers?.location, "/thread/x")
    assert.equal(reopened.headers?.["set-cookie"], undefined, "a dead code mints nothing")

    // A code that was never issued is refused without disclosing anything.
    const bogus = await proxied(port, "/?frizz_code=neverissued", publicHeaders)
    assert.equal(bogus.status, 401)
    assert.doesNotMatch(bogus.body, /frizz|board|agent/i, "the 401 page still names nothing")

    // Loopback remains completely ungated.
    assert.equal((await proxied(port, "/", { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })).status, 200)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("--link mints from loopback only: a tunnelled session cannot hand out further links", async () => {
  // The escalation this prevents: minting is how a NEW device gets in, so anyone who could mint from
  // the tunnel could turn one shared link into unlimited further links for people who were never let
  // in. Presence on the machine is the requirement, and a session is not presence.
  const current = await child("only")
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://maple.frizz.sh",
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    const loopback = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }

    const minted = await proxied(port, SUPERVISOR_ACCESS_CODE_PATH, loopback, "POST")
    assert.equal(minted.status, 200)
    const { url } = JSON.parse(minted.body) as { url: string }
    assert.match(url, /^https:\/\/maple\.frizz\.sh\/\?frizz_code=/)

    // And the link it hands back actually works, which is the only thing that makes --link useful.
    const code = new URL(url).searchParams.get("frizz_code")!
    const redeemed = await proxied(port, `/?frizz_code=${code}`, { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" })
    assert.equal(redeemed.status, 302)

    // From the tunnel: refused outright, session or no session.
    const publicHeaders = { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" }
    const session = /__Host-frizz_session=([^;]+)/.exec(String(redeemed.headers?.["set-cookie"]))![1]!
    // With no session the control plane's session gate answers first (see the control-plane gate test).
    assert.equal((await proxied(port, SUPERVISOR_ACCESS_CODE_PATH, publicHeaders, "POST")).status, 401)
    assert.equal(
      (await proxied(port, SUPERVISOR_ACCESS_CODE_PATH, { ...publicHeaders, cookie: `__Host-frizz_session=${session}` }, "POST")).status,
      403,
      "even a VALID session may not mint",
    )

    // GET is not a minting verb; minting has a side effect.
    assert.equal((await proxied(port, SUPERVISOR_ACCESS_CODE_PATH, loopback)).status, 405)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("--link on a board with no public origin says so instead of minting a useless code", async () => {
  const current = await child("only")
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    const res = await proxied(port, SUPERVISOR_ACCESS_CODE_PATH, { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }, "POST")
    assert.equal(res.status, 409)
    assert.match(res.body, /no public origin/)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("a board whose name the relay gave to another key issues no link to it, and one only reconnecting still does", async () => {
  const current = await child("only")
  const port = await freePort()
  let remote: RemoteLink = { hostname: "ada.frizz.sh", connected: false, since: 5 }
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://ada.frizz.sh",
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
    remote: () => remote,
  })
  try {
    await proxy.listen()
    const mint = () => proxied(port, SUPERVISOR_ACCESS_CODE_PATH, { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }, "POST")
    assert.equal((await mint()).status, 200)
    remote = { ...remote, gaveUp: true }
    const refused = await mint()
    assert.equal(refused.status, 409)
    assert.equal((JSON.parse(refused.body) as { url?: string }).url, undefined)
    assert.equal(proxy.issueAccessCode(), null, "the L key and the setup screen mint here too")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("setPublicOrigin flips the gate on a running board, and clearing it flips it back", async () => {
  // The R pane changes how a board is reached WITHOUT restarting it, so the proxy has to re-judge
  // every later request by the new origin: a name that was refused as a stranger becomes the gated
  // public front, and clearing the origin makes it a stranger again while loopback never notices.
  const current = await child("only")
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    const publicHeaders = { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" }
    const loopback = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }
    assert.equal(proxy.issueAccessCode(), null)
    assert.equal((await proxied(port, "/", publicHeaders)).status, 403)

    proxy.setPublicOrigin("https://maple.frizz.sh")
    assert.equal((await proxied(port, "/", publicHeaders)).status, 401)
    const minted = proxy.issueAccessCode()
    assert.ok(minted)
    const exchange = await proxied(port, `/?frizz_code=${minted.code}`, publicHeaders)
    assert.equal(exchange.status, 302)
    const session = String(exchange.headers?.["set-cookie"]).split(";")[0]!
    const lastUsed = () => proxy.signedInDeviceList()[0]!.usedAt!
    proxy.signedInDeviceList()[0]!.usedAt = 1
    assert.equal((await proxied(port, "/", loopback)).status, 200)
    assert.equal(lastUsed(), 1, "the computer's own tab is not the phone")
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: session })).status, 200)
    assert.ok(Date.now() - lastUsed() < 60_000, "the phone's request is a use of its sign-in")

    proxy.setPublicOrigin(undefined)
    assert.equal(proxy.issueAccessCode(), null)
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: session })).status, 403)
    assert.equal((await proxied(port, "/", loopback)).status, 200)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close()
  }
})

test("a cookie collected under a name the board left opens nothing on its new name, and a fresh claim ends it", async () => {
  // The board moves from ada to maple. Whoever claims ada next collects the cookies phones bookmarked
  // there still send, and replays one to the board on maple. Before 2026-11-12 it signed them in.
  const current = await child("only")
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    const ada = { host: "ada.frizz.sh", origin: "https://ada.frizz.sh" }
    const maple = { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" }
    proxy.setPublicOrigin("https://ada.frizz.sh")
    const exchange = await proxied(port, `/?frizz_code=${proxy.issueAccessCode()!.code}`, ada)
    const session = String(exchange.headers?.["set-cookie"]).split(";")[0]!
    assert.equal((await proxied(port, "/", { ...ada, cookie: session })).status, 200)

    proxy.setPublicOrigin("https://maple.frizz.sh")
    assert.equal((await proxied(port, "/", { ...maple, cookie: session })).status, 401, "replayed on the new name, it is refused")

    // Back on ada by a renewal, the phone's own cookie works again; claimed afresh, it is signed out.
    proxy.setPublicOrigin("https://ada.frizz.sh")
    assert.equal((await proxied(port, "/", { ...ada, cookie: session })).status, 200)
    assert.equal(proxy.forgetSessionsFor("ada.frizz.sh"), 1)
    assert.equal((await proxied(port, "/", { ...ada, cookie: session })).status, 401)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close()
  }
})

test("the board's public address and its connection are told to this machine only", async () => {
  const current = await child("only")
  const port = await freePort()
  const dir = mkdtempSync(join(tmpdir(), "frizz-remote-link-"))
  const proxy = new RestartSupervisorProxy({
    port,
    host: "0.0.0.0",
    publicOrigin: "https://maple.frizz.sh",
    sessionDirectory: fileSessionDirectory(dir),
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
    allowedHosts: ["frizz-box.local"],
    remote: () => ({ hostname: "maple.frizz.sh", connected: false, since: 5 }),
  })
  try {
    await proxy.listen()
    const read = async (headers: Record<string, string>) => {
      const answer = await proxied(port, SUPERVISOR_STATUS_PATH, headers)
      return { status: answer.status, remote: answer.status === 200 ? (JSON.parse(answer.body) as { remote?: unknown }).remote : undefined }
    }
    assert.deepEqual(await read({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }), {
      status: 200,
      remote: { hostname: "maple.frizz.sh", connected: false, since: 5 },
    })
    const publicHeaders = { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" }
    const exchange = await proxied(port, `/?frizz_code=${proxy.issueAccessCode()!.code}`, publicHeaders)
    const phone = String(exchange.headers?.["set-cookie"]).split(";")[0]!
    assert.deepEqual(await read({ ...publicHeaders, cookie: phone }), { status: 200, remote: undefined }, "a signed-in phone")
    // A loopback socket naming a host that is not loopback is how another machine on an exposed bind looks.
    const lan = { host: `frizz-box.local:${port}`, origin: `http://frizz-box.local:${port}` }
    assert.deepEqual(await read(lan), { status: 200, remote: undefined }, "another machine")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("sign out this device: a tunnelled session ends ITSELF, persisted, and can reach no other device", async () => {
  // The phone's Settings row. It is the one session-ending verb the tunnel may reach, and only because
  // it can end nothing but the credential on the request making it. What must hold: the caller's own id
  // lands on the SAME directory `--sign-out` writes (so a restart remembers it), the cookie is cleared,
  // the very next request with that cookie is refused, a body naming another id is ignored, and the
  // loopback-only rule for signing out OTHER devices is exactly as strict as before.
  const current = await child("only")
  const port = await freePort()
  const dir = mkdtempSync(join(tmpdir(), "frizz-sign-out-"))
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://maple.frizz.sh",
    sessionDirectory: fileSessionDirectory(dir),
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    const publicHeaders = { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" }
    const loopback = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }
    const redeem = async () => {
      const exchange = await proxied(port, `/?frizz_code=${proxy.issueAccessCode()!.code}`, publicHeaders)
      return String(exchange.headers?.["set-cookie"]).split(";")[0]!
    }
    const phone = await redeem()
    const laptop = await redeem()
    const idOf = (cookie: string) => cookie.split("=")[1]!.split(".")[1]!

    // Only a request that arrived publicly WITH a live session is told it has one to end.
    const statusOf = async (headers: Record<string, string>) =>
      JSON.parse((await proxied(port, SUPERVISOR_STATUS_PATH, headers)).body) as { remoteSession?: boolean }
    assert.equal((await statusOf({ ...publicHeaders, cookie: phone })).remoteSession, true)
    // No cookie through the tunnel: the control plane's session gate refuses status outright.
    assert.equal((await proxied(port, SUPERVISOR_STATUS_PATH, publicHeaders)).status, 401)
    assert.equal((await statusOf(loopback)).remoteSession, undefined, "the operator's own tab has none")
    assert.equal((await statusOf({ ...loopback, cookie: phone })).remoteSession, undefined, "a cookie on loopback is not a remote session")

    // It is a mutation, so it is a POST and nothing else.
    assert.equal((await proxied(port, SUPERVISOR_SIGN_OUT_PATH, { ...publicHeaders, cookie: phone })).status, 405)

    // CSRF: a cross-site page cannot drive it. A foreign Origin fails the authority gate before any
    // session is looked at, and so does a POST with no Origin at all.
    assert.equal((await proxied(port, SUPERVISOR_SIGN_OUT_PATH, { ...publicHeaders, origin: "https://evil.example", cookie: phone }, "POST")).status, 403)
    assert.equal((await proxied(port, SUPERVISOR_SIGN_OUT_PATH, { host: "maple.frizz.sh", cookie: phone }, "POST")).status, 403)
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: phone })).status, 200, "a refused attempt signed nothing out")

    // THE FEATURE. A body naming the LAPTOP's id is ignored — the id comes from the cookie, never the body.
    const signOut = await new Promise<{ status: number; body: string; headers: IncomingHttpHeaders }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: SUPERVISOR_SIGN_OUT_PATH, method: "POST", headers: { ...publicHeaders, cookie: phone, "content-type": "application/json" } }, (res) => {
        let body = ""
        res.setEncoding("utf8")
        res.on("data", (chunk) => { body += chunk })
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }))
      })
      req.once("error", reject)
      req.end(JSON.stringify({ id: idOf(laptop), all: true }))
    })
    assert.equal(signOut.status, 200)
    assert.deepEqual(JSON.parse(signOut.body), { protocol: 1, result: "signed-out", id: idOf(phone) })
    assert.match(String(signOut.headers["set-cookie"]), /^__Host-frizz_session=;.*Max-Age=0/, "the browser is told to drop the cookie")

    // The phone is refused on its very next request — page and socket — even holding the old cookie.
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: phone })).status, 401)
    assert.equal(await upgradeStatus(port, { ...publicHeaders, cookie: phone }), "401")
    // And the laptop, which the body named, is untouched.
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: laptop })).status, 200)

    // Persisted to the directory `--sign-out` uses, so a restart remembers it.
    const reloaded = fileSessionDirectory(dir)
    assert.notEqual(reloaded.get(idOf(phone))?.revokedAt, undefined)
    assert.equal(reloaded.get(idOf(laptop))?.revokedAt, undefined)

    // Replaying the dead cookie changes nothing and says so.
    const replay = await proxied(port, SUPERVISOR_SIGN_OUT_PATH, { ...publicHeaders, cookie: phone }, "POST")
    assert.equal(replay.status, 401)
    assert.equal(JSON.parse(replay.body).result, "no-remote-session")

    // Loopback with no session (the maintainer's own machine): a clear no-op, and no cookie is touched.
    const local = await proxied(port, SUPERVISOR_SIGN_OUT_PATH, loopback, "POST")
    assert.equal(local.status, 200)
    assert.deepEqual(JSON.parse(local.body), { protocol: 1, result: "no-remote-session" })
    assert.equal(local.headers?.["set-cookie"], undefined)
    // Even a loopback request carrying a live cookie ends nothing.
    assert.equal(JSON.parse((await proxied(port, SUPERVISOR_SIGN_OUT_PATH, { ...loopback, cookie: laptop }, "POST")).body).result, "no-remote-session")
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: laptop })).status, 200)

    // The loopback-only rule for signing out OTHER devices is unchanged: a live session still cannot.
    assert.equal((await proxied(port, SUPERVISOR_SESSIONS_PATH, { ...publicHeaders, cookie: laptop }, "POST")).status, 403)
    assert.equal((await proxied(port, SUPERVISOR_SESSIONS_PATH, { ...publicHeaders, cookie: laptop })).status, 403)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the control plane is behind the session gate: no session through the tunnel, no restart, no status", async () => {
  // handle() routes /_frizz/control/* to handleControl BEFORE its own session check, and handleControl
  // judged only Host and Origin — which a non-browser client sets freely. So anyone who knew a board's
  // public name could restart it, start an update, and read its status with no session at all. Found
  // while building the phone's sign-out. What must hold now: every control path refuses a public request
  // without a live session with a bare 401 and NO side effect; a valid session gets exactly today's
  // answer; loopback is untouched; sign-out keeps its own self-verifying handling.
  const current = await child("only")
  const port = await freePort()
  let restarts = 0
  let updates = 0
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://maple.frizz.sh",
    childPort: () => current.port,
    restart: async () => { restarts++; return { state: "ready" } },
    updateRestart: async () => { updates++; return { state: "ready" } },
  })
  try {
    await proxy.listen()
    const publicHeaders = { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" }
    const loopback = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }
    const exchange = await proxied(port, `/?frizz_code=${proxy.issueAccessCode()!.code}`, publicHeaders)
    const session = String(exchange.headers?.["set-cookie"]).split(";")[0]!
    const forged = session.slice(0, -1) + (session.endsWith("a") ? "b" : "a")
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

    const routes: Array<[string, string]> = [
      [SUPERVISOR_RESTART_PATH, "POST"],
      [SUPERVISOR_UPDATE_RESTART_PATH, "POST"],
      [SUPERVISOR_STATUS_PATH, "GET"],
      [SUPERVISOR_ACCESS_CODE_PATH, "POST"],
      [SUPERVISOR_SESSIONS_PATH, "GET"],
      [SUPERVISOR_SESSIONS_PATH, "POST"],
    ]
    // No session, a forged one, and the missing-Origin spelling a same-origin status read may use: all
    // refused before any per-path logic, with nothing in the body to say what lives here.
    const unauthenticated: Array<Record<string, string>> = [
      publicHeaders,
      { ...publicHeaders, cookie: forged },
      { host: "maple.frizz.sh", "sec-fetch-site": "same-origin" },
    ]
    for (const headers of unauthenticated) {
      for (const [path, method] of routes) {
        const refused = await proxied(port, path, headers, method)
        assert.equal(refused.status, 401, `${method} ${path} without a live session`)
        assert.equal(refused.body, "", `${method} ${path} leaked a body to an unauthenticated caller`)
      }
    }
    await settle()
    assert.equal(restarts, 0, "an unauthenticated restart ran")
    assert.equal(updates, 0, "an unauthenticated update ran")

    // A live session reads the status. Minting and the device list stay loopback-only even WITH a session.
    const authed = { ...publicHeaders, cookie: session }
    const status = await proxied(port, SUPERVISOR_STATUS_PATH, authed)
    assert.equal(status.status, 200)
    assert.equal(JSON.parse(status.body).protocol, 1)
    for (const [path, method] of [[SUPERVISOR_ACCESS_CODE_PATH, "POST"], [SUPERVISOR_SESSIONS_PATH, "GET"], [SUPERVISOR_SESSIONS_PATH, "POST"]] as const) {
      const refused = await proxied(port, path, authed, method)
      assert.equal(refused.status, 403, `${method} ${path}`)
      assert.equal(JSON.parse(refused.body).code, "remote_refused", `${method} ${path}`)
    }

    // Loopback is never asked for a session.
    const localStatus = await proxied(port, SUPERVISOR_STATUS_PATH, loopback)
    assert.equal(localStatus.status, 200)
    assert.equal(localStatus.body, status.body.replace(/,"remoteSession":true,"remoteHost":"[^"]*","remoteAccess":"full"/, ""), "loopback status changed shape")
    assert.equal((await proxied(port, SUPERVISOR_RESTART_PATH, loopback, "POST")).status, 202)
    assert.equal((await proxied(port, SUPERVISOR_ACCESS_CODE_PATH, loopback, "POST")).status, 200)
    assert.equal((await proxied(port, SUPERVISOR_SESSIONS_PATH, loopback)).status, 200)
    await settle()
    assert.equal(restarts, 1)
    assert.equal(updates, 0)

    // A session has full control here, since this is not the relay's listener, and that includes both of these.
    assert.equal((await proxied(port, SUPERVISOR_RESTART_PATH, authed, "POST")).status, 202)
    await settle()
    assert.equal((await proxied(port, SUPERVISOR_UPDATE_RESTART_PATH, authed, "POST")).status, 202)
    await settle()
    assert.equal(restarts, 2)
    assert.equal(updates, 1)

    // A foreign authority is still the authority check's 403, exactly as before.
    assert.equal((await proxied(port, SUPERVISOR_RESTART_PATH, { host: "evil.example", origin: "https://evil.example" }, "POST")).status, 403)

    // Sign-out is the exception: a dead cookie gets ITS 401, with a body and a cleared cookie.
    const dead = await proxied(port, SUPERVISOR_SIGN_OUT_PATH, { ...publicHeaders, cookie: forged }, "POST")
    assert.equal(dead.status, 401)
    assert.deepEqual(JSON.parse(dead.body), { protocol: 1, result: "no-remote-session" })
    assert.match(String(dead.headers?.["set-cookie"]), /^__Host-frizz_session=;.*Max-Age=0/)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("an epoch bump reaches a RUNNING launcher: the server child signs every older session out, once", async () => {
  // An in-app update replaces only the child, so the launcher holding the key keeps running. The child's
  // half (signOutOlderSessionEpoch) must end every pre-bump session on that live board, leave new ones
  // alone, and do nothing on the next start.
  const current = await child("only")
  const port = await freePort()
  const dir = mkdtempSync(join(tmpdir(), "frizz-epoch-live-"))
  const key = loadOrCreateSessionKey(dir)
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://maple.frizz.sh",
    sessionKey: key,
    rotateSessionKey: () => rotateSessionKey(dir),
    sessionDirectory: fileSessionDirectory(dir),
    childPort: () => current.port,
    restart: async () => ({ state: "ready" }),
  })
  try {
    await proxy.listen()
    const publicHeaders = { host: "maple.frizz.sh", origin: "https://maple.frizz.sh" }
    const redeem = async () => {
      const exchange = await proxied(port, `/?frizz_code=${proxy.issueAccessCode()!.code}`, publicHeaders)
      return String(exchange.headers?.["set-cookie"])
    }
    const phoneHeader = await redeem()
    // The cookie lives exactly as long as the session it carries: 30 days, not the old year.
    assert.match(phoneHeader, /; Max-Age=(2591999|2592000)(;|$)/)
    const phone = phoneHeader.split(";")[0]!
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: phone })).status, 200)

    // The launcher's own status file is how the child finds it; a different pid is not trusted.
    writeFileSync(join(dir, "dev-supervisor.lock"), JSON.stringify({ pid: process.pid, port }))
    const first = await signOutOlderSessionEpoch({ stateDir: dir, supervisorPid: process.pid })
    assert.deepEqual(first, { advance: { advanced: true, from: 0, to: SESSION_EPOCH, rotatedKey: true }, signedOut: 1 })
    assert.equal(readSessionEpoch(dir), SESSION_EPOCH)
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: phone })).status, 401, "a pre-epoch session still works")
    assert.equal(await upgradeStatus(port, { ...publicHeaders, cookie: phone }), "401")
    assert.equal((await proxied(port, "/", { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })).status, 200, "loopback was signed out")

    const tablet = (await redeem()).split(";")[0]!
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: tablet })).status, 200)
    // The next child start: the record is there, so nothing is rotated or revoked again.
    const second = await signOutOlderSessionEpoch({ stateDir: dir, supervisorPid: process.pid })
    assert.deepEqual(second, { advance: { advanced: false, epoch: SESSION_EPOCH }, signedOut: 0 })
    assert.equal((await proxied(port, "/", { ...publicHeaders, cookie: tablet })).status, 200, "a second start signed the new device out")
    // And the key the launcher would load on ITS next start is the one it is signing with now.
    const restartedPort = await freePort()
    const restarted = new RestartSupervisorProxy({
      port: restartedPort,
      publicOrigin: "https://maple.frizz.sh",
      sessionKey: loadOrCreateSessionKey(dir),
      sessionDirectory: fileSessionDirectory(dir),
      childPort: () => current.port,
      restart: async () => ({ state: "ready" }),
    })
    await restarted.listen()
    try {
      assert.equal((await proxied(restartedPort, "/", { ...publicHeaders, cookie: tablet })).status, 200)
    } finally {
      await restarted.close().catch(() => undefined)
    }
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the server child trusts only its own launcher's status file to name the port", async () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-epoch-pid-"))
  try {
    loadOrCreateSessionKey(dir)
    writeFileSync(join(dir, "dev-supervisor.lock"), JSON.stringify({ pid: process.pid + 1, port: 1 }))
    let asked = false
    const result = await signOutOlderSessionEpoch({
      stateDir: dir,
      supervisorPid: process.pid,
      fetcher: (async () => { asked = true; return new Response("{}") }) as typeof fetch,
    })
    assert.equal(asked, false)
    // The file is still rotated, so the launcher's next start refuses every older session regardless.
    assert.deepEqual(result, { advance: { advanced: true, from: 0, to: SESSION_EPOCH, rotatedKey: true }, signedOut: null })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A toy child that counts what reached it, keeps the stamp each request carried, and holds what it is asked to. */
async function countingChild() {
  const stamps: Array<ReturnType<typeof decodeCallerStamp>> = []
  let reached = 0
  const server = await listen((req, res) => {
    reached++
    stamps.push(decodeCallerStamp(req.headers[CALLER_HEADER] as string | undefined))
    res.writeHead(200, { "content-type": "text/plain" })
    // A stream that never ends, the way the board's event feed does not.
    if (req.url === "/stream") res.write("open\n")
    else res.end("child")
  })
  const upgraded = new Set<import("node:stream").Duplex>()
  server.server.on("upgrade", (req, socket) => {
    reached++
    stamps.push(decodeCallerStamp(req.headers[CALLER_HEADER] as string | undefined))
    upgraded.add(socket)
    socket.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n")
    socket.on("error", () => undefined)
  })
  return {
    ...server,
    stamps,
    get reached() { return reached },
    // An upgraded socket is detached from the server, and close() would wait for it forever.
    close: async () => {
      for (const socket of upgraded) socket.destroy()
      await server.close()
    },
  }
}

/** An upgrade held open. `closed` settles when either side hangs up. */
async function openUpgrade(port: number, headers: Record<string, string>) {
  const socket = netConnect(port, "127.0.0.1")
  await once(socket, "connect")
  const lines = ["GET /ws HTTP/1.1", ...Object.entries(headers).map(([n, v]) => `${n}: ${v}`), "upgrade: websocket", "connection: Upgrade", "sec-websocket-version: 13", "sec-websocket-key: AQIDBAUGBwgJCgsMDQ4PEC=="]
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()))
  socket.on("error", () => undefined)
  socket.write(`${lines.join("\r\n")}\r\n\r\n`)
  const first = await new Promise<string>((resolve) => {
    socket.once("data", (chunk) => resolve(String(chunk)))
    void closed.then(() => resolve(""))
  })
  return { socket, closed, status: /^HTTP\/1\.1 (\d{3})/.exec(first)?.[1] ?? "refused" }
}

/** A forwarded stream held open, its first bytes read. `closed` settles when the proxy ends it. */
async function openStream(port: number, headers: Record<string, string>) {
  return new Promise<{ closed: Promise<void>; destroy: () => void }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/stream", headers }, (res) => {
      const closed = new Promise<void>((done) => res.once("close", () => done()))
      res.on("error", () => undefined)
      res.once("data", () => resolve({ closed, destroy: () => req.destroy() }))
    })
    req.once("error", reject)
    req.end()
  })
}

const within = (ms: number, what: Promise<unknown>, label: string) =>
  Promise.race([what, new Promise((_, reject) => setTimeout(() => reject(new Error(`${label}: still open after ${ms}ms`)), ms).unref())])

const stillOpen = async (what: Promise<unknown>) =>
  Promise.race([what.then(() => false), new Promise((resolve) => setTimeout(() => resolve(true), 100))])

const PUBLIC = "https://maple.frizz.sh"
const publicVisitor = { host: "maple.frizz.sh", origin: PUBLIC }

async function redeemed(port: number, proxy: RestartSupervisorProxy) {
  const exchange = await proxied(port, `/?frizz_code=${proxy.issueAccessCode()!.code}`, publicVisitor)
  return String(exchange.headers?.["set-cookie"]).split(";")[0]!
}

test("the relay listener is public by construction: no header can read as loopback", async () => {
  const current = await countingChild()
  const port = await freePort()
  let restarts = 0
  const proxy = new RestartSupervisorProxy({ port, publicOrigin: PUBLIC, childPort: () => current.port, restart: async () => { restarts++; return { state: "ready" } } })
  try {
    await proxy.listen()
    proxy.setRelayAccess("read-and-answer")
    const relay = await proxy.relayListener()
    assert.equal(await proxy.relayListener(), relay, "one listener, however often it is asked for")
    const claims: Array<Record<string, string> & { host: string }> = [
      { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin" },
      { host: "localhost", origin: `http://localhost:${port}` },
      { host: "maple.frizz.sh", origin: PUBLIC },
    ]
    for (const headers of claims) {
      assert.equal((await proxied(relay, "/", headers)).status, 401, headers.host)
      assert.equal((await proxied(relay, SUPERVISOR_ACCESS_CODE_PATH, headers, "POST")).status, 401, headers.host)
      assert.equal((await proxied(relay, SUPERVISOR_RESTART_PATH, headers, "POST")).status, 401, headers.host)
      assert.equal((await proxied(relay, SUPERVISOR_SESSIONS_PATH, headers)).status, 401, headers.host)
      assert.equal(await upgradeStatus(relay, headers), "401", headers.host)
    }
    assert.equal(current.reached, 0, "a claim got through to the child")
    assert.equal(restarts, 0)

    // A real session, claiming to be the operator's own tab: it arrives as what it is, and a forged Origin
    // no longer agrees with the Host the listener forced.
    const cookie = await redeemed(port, proxy)
    const forged = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie }
    assert.equal((await proxied(relay, "/", forged)).status, 403)
    assert.equal(await upgradeStatus(relay, forged), "refused")
    assert.equal(current.reached, 0)
    const lying = { host: `127.0.0.1:${port}`, origin: PUBLIC, cookie }
    assert.equal((await proxied(relay, "/", lying)).status, 200)
    assert.equal(current.stamps.at(-1)?.via, "public")
    assert.equal(current.stamps.at(-1)?.host, "maple.frizz.sh")
    assert.equal(await upgradeStatus(relay, lying), "101")
    assert.equal(current.stamps.at(-1)?.via, "public")
    assert.equal((await proxied(relay, SUPERVISOR_ACCESS_CODE_PATH, lying, "POST")).status, 403)
    assert.equal((await proxied(relay, SUPERVISOR_RESTART_PATH, lying, "POST")).status, 403)
    assert.equal(restarts, 0)

    // A code redeems here as well, since this is where a phone's link arrives.
    const phone = await proxied(relay, `/?frizz_code=${proxy.issueAccessCode()!.code}`, publicVisitor)
    assert.equal(phone.status, 302)

    // No origin declared, which is every relayed request's position before the launcher declares one.
    proxy.setPublicOrigin(undefined)
    const before = current.reached
    assert.equal((await proxied(relay, "/", lying)).status, 403)
    assert.equal((await proxied(relay, "/", { host: `127.0.0.1:${port}` })).status, 403)
    assert.equal(await upgradeStatus(relay, lying), "403")
    assert.equal(current.reached, before, "with no origin, the relay's door still looked like loopback")

    // The operator's own port is unmoved by any of this.
    assert.equal((await proxied(port, "/", { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })).status, 200)
    assert.equal(current.stamps.at(-1)?.via, "loopback")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("what a relay session may do is the launcher's to say: the same cookie is judged by the door it came through", async () => {
  const current = await countingChild()
  const port = await freePort()
  let restarts = 0
  let updates = 0
  const proxy = new RestartSupervisorProxy({
    port, publicOrigin: PUBLIC, childPort: () => current.port,
    restart: async () => { restarts++; return { state: "ready" } },
    updateRestart: async () => { updates++; return { state: "ready" } },
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50))
  try {
    await proxy.listen()
    const relay = await proxy.relayListener()
    const cookie = await redeemed(port, proxy)
    const visitor = { ...publicVisitor, cookie }
    const said = async (door: number) => {
      const status = JSON.parse((await proxied(door, SUPERVISOR_STATUS_PATH, visitor)).body) as { remoteSession?: boolean; remoteAccess?: string }
      assert.equal((await proxied(door, "/", visitor)).status, 200)
      return { status: status.remoteAccess, stamp: current.stamps.at(-1)?.access, via: current.stamps.at(-1)?.via, session: status.remoteSession }
    }
    const machineOnly = async (door: number) => {
      for (const [path, method] of [[SUPERVISOR_ACCESS_CODE_PATH, "POST"], [SUPERVISOR_SESSIONS_PATH, "GET"], [SUPERVISOR_SESSIONS_PATH, "POST"]] as const) {
        const refused = await proxied(door, path, visitor, method)
        assert.equal(refused.status, 403, `${method} ${path}`)
        assert.equal(JSON.parse(refused.body).code, "remote_refused", `${method} ${path}`)
      }
    }

    // Never asked is full control: a board claimed before there was a question keeps working.
    assert.deepEqual(await said(relay), { status: "full", stamp: "full", via: "public", session: true })
    await machineOnly(relay)
    assert.equal((await proxied(relay, SUPERVISOR_RESTART_PATH, visitor, "POST")).status, 202)
    await settle()
    assert.equal((await proxied(relay, SUPERVISOR_UPDATE_RESTART_PATH, visitor, "POST")).status, 202)
    await settle()
    assert.deepEqual([restarts, updates], [1, 1])

    proxy.setRelayAccess("read-and-answer")
    assert.deepEqual(await said(relay), { status: "read-and-answer", stamp: "read-and-answer", via: "public", session: true })
    await machineOnly(relay)
    for (const path of [SUPERVISOR_RESTART_PATH, SUPERVISOR_UPDATE_RESTART_PATH]) {
      const refused = await proxied(relay, path, visitor, "POST")
      assert.equal(refused.status, 403, path)
      assert.equal(JSON.parse(refused.body).code, "remote_refused", path)
    }
    await settle()
    assert.deepEqual([restarts, updates], [1, 1], "a limited session restarted the board")

    // A stamp of its own, an answer of its own, and every door a client could guess at change nothing.
    const claimsFull = { ...visitor, [CALLER_HEADER]: encodeCallerStamp({ via: "loopback", remote: "127.0.0.1", session: null, access: "full" }), "x-frizz-relay-access": "full" }
    assert.equal((await proxied(relay, "/", claimsFull)).status, 200)
    assert.equal(current.stamps.at(-1)?.access, "read-and-answer")
    assert.equal(current.stamps.at(-1)?.via, "public")
    for (const path of ["/_frizz/control/relay-access", "/_frizz/control/access", "/_frizz/relay-access", "/_frizz/control/settings"]) {
      await proxied(relay, path, visitor, "POST")
    }
    assert.deepEqual((await said(relay)).status, "read-and-answer")

    // The same cookie carried around the relay to the board's own port, naming the public host, gets no more
    // than the relay gives it: the relay saw that cookie, so the limit would otherwise be one exposed port wide
    // (security review 2, finding 12). The machine's own tab is not told any of this.
    assert.deepEqual(await said(port), { status: "read-and-answer", stamp: "read-and-answer", via: "public", session: true })
    const local = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }
    assert.equal(JSON.parse((await proxied(port, SUPERVISOR_STATUS_PATH, local)).body).remoteAccess, undefined)
    assert.equal((await proxied(port, "/", local)).status, 200)
    assert.equal(current.stamps.at(-1)?.via, "loopback")
    assert.equal(current.stamps.at(-1)?.access, undefined)

    proxy.setRelayAccess("full")
    assert.deepEqual(await said(relay), { status: "full", stamp: "full", via: "public", session: true })
    await machineOnly(relay)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("a change of what a relay session may do closes what it opened under the old answer, and only a real change does", async () => {
  const current = await countingChild()
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, publicOrigin: PUBLIC, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    const relay = await proxy.relayListener()
    const cookie = await redeemed(port, proxy)
    const socket = await openUpgrade(relay, { ...publicVisitor, cookie })
    const stream = await openStream(relay, { ...publicVisitor, cookie, "sec-fetch-site": "same-origin" })
    const local = await openUpgrade(port, { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })
    assert.equal(socket.status, "101")
    assert.equal(local.status, "101")

    proxy.setRelayAccess("full")
    proxy.setRelayAccess(undefined)
    assert.equal(await stillOpen(socket.closed), true, "unset and full control are the same answer")
    assert.equal(await stillOpen(stream.closed), true)

    proxy.setRelayAccess("read-and-answer")
    await within(2_000, socket.closed, "the socket opened under full control")
    await within(2_000, stream.closed, "the stream opened under full control")
    assert.equal(await stillOpen(local.closed), true, "the machine's own tab is not a session")

    const again = await openUpgrade(relay, { ...publicVisitor, cookie })
    assert.equal(again.status, "101")
    assert.equal(current.stamps.at(-1)?.access, "read-and-answer", "it comes back under the new answer")
    proxy.setRelayAccess("read-and-answer")
    assert.equal(await stillOpen(again.closed), true)
    local.socket.destroy()
    again.socket.destroy()
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("a sign-out ends what is already open: that device's sockets and streams at once, every device's with all", async () => {
  const current = await countingChild()
  const port = await freePort()
  const signedIn: Array<{ label: string; devices: number }> = []
  const proxy = new RestartSupervisorProxy({ port, publicOrigin: PUBLIC, onDeviceSignedIn: (device) => signedIn.push(device), childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  const loopback = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }
  try {
    await proxy.listen()
    const phone = await redeemed(port, proxy)
    const laptop = await redeemed(port, proxy)
    assert.deepEqual(signedIn.at(-1), { label: "unknown device", devices: 2 }, "the launcher hears about each device")
    const sessionId = (cookie: string) => cookie.split("=")[1]!.split(".")[1]!

    const phoneSocket = await openUpgrade(port, { ...publicVisitor, cookie: phone })
    const phoneStream = await openStream(port, { ...publicVisitor, cookie: phone, "sec-fetch-site": "same-origin" })
    const laptopSocket = await openUpgrade(port, { ...publicVisitor, cookie: laptop })
    const laptopStream = await openStream(port, { ...publicVisitor, cookie: laptop, "sec-fetch-site": "same-origin" })
    const localSocket = await openUpgrade(port, loopback)
    assert.equal(phoneSocket.status, "101")
    assert.equal(laptopSocket.status, "101")
    assert.equal(localSocket.status, "101")

    // One device, by the name `frizz --sign-out` takes.
    const one = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: SUPERVISOR_SESSIONS_PATH, method: "POST", headers: { ...loopback, "content-type": "application/json" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      req.once("error", reject)
      req.end(JSON.stringify({ id: sessionId(phone) }))
    })
    assert.equal(one, 200)
    await within(2_000, phoneSocket.closed, "the signed-out device's socket")
    await within(2_000, phoneStream.closed, "the signed-out device's stream")
    assert.equal(await stillOpen(laptopSocket.closed), true, "signing the phone out closed the laptop's socket")
    assert.equal(await stillOpen(laptopStream.closed), true, "signing the phone out closed the laptop's stream")

    // A device signing itself out closes its own, the same way.
    const tablet = await redeemed(port, proxy)
    const tabletSocket = await openUpgrade(port, { ...publicVisitor, cookie: tablet })
    assert.equal((await proxied(port, SUPERVISOR_SIGN_OUT_PATH, { ...publicVisitor, cookie: tablet }, "POST")).status, 200)
    await within(2_000, tabletSocket.closed, "the device that signed itself out")
    assert.equal(await stillOpen(laptopSocket.closed), true)

    // Everyone.
    const all = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: SUPERVISOR_SESSIONS_PATH, method: "POST", headers: { ...loopback, "content-type": "application/json" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      req.once("error", reject)
      req.end(JSON.stringify({ all: true }))
    })
    assert.equal(all, 200)
    await within(2_000, laptopSocket.closed, "sign out all, a socket")
    await within(2_000, laptopStream.closed, "sign out all, a stream")
    assert.equal(await stillOpen(localSocket.closed), true, "the operator's own tab is no session and was not touched")
    localSocket.socket.destroy()
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("the launcher can sign every device out, and its readout hears each sign-out", async () => {
  const current = await countingChild()
  const port = await freePort()
  const signedOut: Array<{ label: string | null; devices: number }> = []
  const proxy = new RestartSupervisorProxy({ port, publicOrigin: PUBLIC, onDeviceSignedOut: (device) => signedOut.push(device), childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  const loopback = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }
  try {
    await proxy.listen()
    const phone = await redeemed(port, proxy)
    const laptop = await redeemed(port, proxy)
    assert.equal(proxy.signedInDevices(), 2)
    assert.equal((await proxied(port, "/", { ...publicVisitor, cookie: laptop })).status, 200)

    // One device by id, the way `frizz --sign-out <id>` does it.
    const id = phone.split("=")[1]!.split(".")[1]!
    assert.equal((await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: SUPERVISOR_SESSIONS_PATH, method: "POST", headers: { ...loopback, "content-type": "application/json" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      req.once("error", reject)
      req.end(JSON.stringify({ id }))
    })), 200)
    assert.deepEqual(signedOut, [{ label: "unknown device", devices: 1 }])

    // Everyone, from the launcher itself, with a code still waiting on a screen.
    const waiting = proxy.issueAccessCode()!.code
    assert.equal(proxy.signOutAllDevices(), 1)
    assert.deepEqual(signedOut.at(-1), { label: null, devices: 0 })
    assert.equal(proxy.signedInDevices(), 0)
    assert.equal((await proxied(port, "/", { ...publicVisitor, cookie: laptop })).status, 401, "the laptop's cookie still worked")
    assert.equal((await proxied(port, "/", { ...publicVisitor, cookie: phone })).status, 401)
    assert.equal((await proxied(port, `/?frizz_code=${waiting}`, publicVisitor)).status, 401, "a code minted before the sign-out still signed a device in")
    assert.equal((await proxied(port, "/", loopback)).status, 200, "the operator's own tab was touched")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("loopback can always list and end sessions, even with no public origin declared", async () => {
  const current = await countingChild()
  const port = await freePort()
  let rotated = 0
  const proxy = new RestartSupervisorProxy({ port, publicOrigin: PUBLIC, rotateSessionKey: () => { rotated++; return Buffer.alloc(32, rotated) }, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  const loopback = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }
  try {
    await proxy.listen()
    const phone = await redeemed(port, proxy)
    // The relay turned off in a hurry. Those cookies are good again the moment it comes back on.
    proxy.setPublicOrigin(undefined)
    assert.equal(JSON.parse((await proxied(port, SUPERVISOR_SESSIONS_PATH, loopback)).body).sessions.length, 1)
    const all = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: SUPERVISOR_SESSIONS_PATH, method: "POST", headers: { ...loopback, "content-type": "application/json" } }, (res) => {
        let body = ""
        res.on("data", (chunk) => { body += chunk })
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
      })
      req.once("error", reject)
      req.end(JSON.stringify({ all: true }))
    })
    assert.deepEqual([all.status, JSON.parse(all.body)], [200, { signedOut: 1 }])
    assert.equal(rotated, 1, "the key rotated")
    proxy.setPublicOrigin(PUBLIC)
    assert.equal((await proxied(port, "/", { ...publicVisitor, cookie: phone })).status, 401)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("the supervisor's own pages refuse to be framed, or to stay in reach of a page that opened them", async () => {
  const port = await freePort()
  let childPort: number | undefined
  const proxy = new RestartSupervisorProxy({ port, publicOrigin: PUBLIC, childPort: () => childPort, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    const framing = (answer: { headers?: IncomingHttpHeaders }) => [answer.headers?.["x-frame-options"], answer.headers?.["content-security-policy"], answer.headers?.["cross-origin-opener-policy"]]
    const refused = ["DENY", "frame-ancestors 'none'", "same-origin"]
    const stranger = await proxied(port, "/", publicVisitor)
    assert.equal(stranger.status, 401)
    assert.deepEqual(framing(stranger), refused, "the sign-in page")
    assert.deepEqual(framing(await proxied(port, "/?frizz_code=spent", publicVisitor)), refused, "a dead link's page")
    const cookie = await redeemed(port, proxy)
    const recovery = await proxied(port, "/", { ...publicVisitor, cookie })
    assert.equal(recovery.status, 503)
    assert.deepEqual(framing(recovery), refused, "the recovery page")
    childPort = await freePort()
    const unreachable = await proxied(port, "/", { ...publicVisitor, cookie })
    assert.deepEqual(framing(unreachable), refused, "the page for a child that does not answer")
    proxy.setPublicOrigin(undefined)
    const unlisted = await proxied(port, "/", { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })
    assert.equal(unlisted.status, 503)
    assert.deepEqual(framing(unlisted), refused, "the loopback recovery page")
  } finally {
    await proxy.close().catch(() => undefined)
  }
})

test("a child that answers an upgrade as plain HTTP never sees the visitor's next bytes, which no stamp covers", async () => {
  const seen: Array<{ url: string | undefined; stamp: ReturnType<typeof decodeCallerStamp> }> = []
  // A server with no `upgrade` listener: Node treats the handshake as an ordinary keep-alive request.
  const child = await listen((req, res) => {
    seen.push({ url: req.url, stamp: decodeCallerStamp(req.headers[CALLER_HEADER] as string | undefined) })
    res.writeHead(200, { "content-type": "text/plain", "content-length": "5" })
    res.end("child")
  })
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, childPort: () => child.port, restart: async () => ({ state: "ready" }) })
  await proxy.listen()
  const socket = netConnect(port, "127.0.0.1")
  try {
    await once(socket, "connect")
    socket.on("error", () => undefined)
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()))
    const host = `127.0.0.1:${port}`
    const handshake = `GET /first HTTP/1.1\r\nhost: ${host}\r\norigin: http://${host}\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n`
    const smuggled = `POST /_frizz/rpc/dispatch HTTP/1.1\r\nhost: 127.0.0.1:${child.port}\r\ncontent-length: 0\r\n\r\n`
    socket.write(handshake + smuggled)
    await once(socket, "data")
    socket.write(smuggled)
    await closed
    assert.deepEqual(seen.map((request) => request.url), ["/first"])
    assert.equal(seen[0]!.stamp?.via, "loopback")
  } finally {
    socket.destroy()
    await proxy.close()
    await child.close()
  }
})

function attachableProject() {
  const home = mkdtempSync(join(tmpdir(), "frizz-supervisor-attach-"))
  const dir = join(home, "checkout")
  mkdirSync(dir)
  const id = "3f6d2a58-6f1e-4c0b-9a57-0d7f6d0c1e11"
  const { entry } = registerProject({ dir, id }, home)
  assert.ok(entry)
  const stateDir = projectStateDir(id, home)
  return {
    home,
    id,
    slug: entry.slug,
    attachments: join(stateDir, "attachments"),
    stored: () => { try { return readdirSync(join(stateDir, "attachments")).length } catch { return 0 } },
  }
}

async function posted(port: number, path: string, headers: Record<string, string>, body: string | Buffer) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/json", ...headers } }, (res) => {
      let text = ""
      res.setEncoding("utf8")
      res.on("data", (chunk) => { text += chunk })
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }))
    })
    req.once("error", reject)
    req.end(body)
  })
}

const attachment = (name: string, text: string) => JSON.stringify({ name, data: Buffer.from(text).toString("base64") })

test("the launcher takes an upload with the child frozen or gone, under the same gates as the child's own route", async () => {
  const project = attachableProject()
  // A child that accepts and never answers: what the browser's upload waited on while its thread was stalled.
  let reached = 0
  const frozen = await listen(() => { reached++ })
  let childPort: number | undefined = frozen.port
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, registryHome: project.home, childPort: () => childPort, restart: async () => ({ state: "ready" }) })
  const route = `/_frizz/${project.slug}/attach`
  const browser = { origin: `http://127.0.0.1:${port}` }
  try {
    await proxy.listen()
    const answer = await within(5_000, posted(port, route, browser, attachment("Screenshot 2026-11-06 at 9.41.23 AM.png", "picture")), "the upload") as { status: number; body: string }
    assert.equal(answer.status, 200, answer.body)
    const { path } = JSON.parse(answer.body) as { path: string }
    assert.equal(basename(path), "Screenshot 2026-11-06 at 9.41.23 AM.png", "it keeps the name it was uploaded under, spaces plain")
    assert.equal(dirname(dirname(path)), project.attachments)
    assert.equal(readFileSync(path, "utf8"), "picture")
    assert.equal(reached, 0, "the child was asked")

    // A project is addressed by its id as well as its slug, and the browser's same-origin stamp stands in for
    // an Origin it left off, as it does on the child.
    const byId = await posted(port, `/_frizz/${project.id}/attach`, { "sec-fetch-site": "same-origin" }, attachment("notes.md", "# hi"))
    assert.equal(byId.status, 200, byId.body)
    assert.equal(project.stored(), 2)

    // A file too large for one relayed request comes in pieces, each answered here too, then joined by its commit.
    const upload = "00112233445566778899aabbccddeeff"
    for (const [part, text] of [[1, "second half"], [0, "first half, "]] as const) {
      const piece = await posted(port, `${route}/piece`, browser, JSON.stringify({ upload, part, data: Buffer.from(text).toString("base64") }))
      assert.equal(piece.status, 200, piece.body)
    }
    assert.equal(project.stored(), 2, "a piece is not a file")
    const joined = await posted(port, `${route}/commit`, browser, JSON.stringify({ upload, parts: 2, name: "IMG_7630.PNG" }))
    assert.equal(joined.status, 200, joined.body)
    assert.equal(readFileSync((JSON.parse(joined.body) as { path: string }).path, "utf8"), "first half, second half")
    assert.equal(project.stored(), 3)
    assert.equal((await posted(port, `${route}/piece`, {}, JSON.stringify({ upload, part: 0, data: "eA==" }))).status, 403, "a piece without browser authority")

    // The same, as the file's own bytes, which the status tells the page it may send (lib/attachmentUpload.ts).
    const status = await fetch(`http://127.0.0.1:${port}/_frizz/control/status`, { headers: browser })
    assert.equal(((await status.json()) as { attachBinary?: boolean }).attachBinary, true)
    const bytes = { ...browser, "content-type": "application/octet-stream" }
    const binary = await posted(port, `${route}?name=${encodeURIComponent("Shot #3.png")}`, bytes, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]))
    assert.equal(binary.status, 200, binary.body)
    assert.ok(readFileSync((JSON.parse(binary.body) as { path: string }).path).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])))
    const binaryUpload = "ffeeddccbbaa99887766554433221100"
    for (const [part, text] of [[1, "second"], [0, "first "]] as const) {
      const piece = await posted(port, `${route}/piece?upload=${binaryUpload}&part=${part}`, bytes, Buffer.from(text))
      assert.equal(piece.status, 200, piece.body)
    }
    const binaryJoined = await posted(port, `${route}/commit`, browser, JSON.stringify({ upload: binaryUpload, parts: 2, name: "IMG_7631.PNG" }))
    assert.equal(readFileSync((JSON.parse(binaryJoined.body) as { path: string }).path, "utf8"), "first second")
    assert.equal(project.stored(), 5)
    assert.equal((await posted(port, `${route}/piece?upload=${binaryUpload}&part=0`, { "content-type": "application/octet-stream" }, Buffer.from("x"))).status, 403, "bytes without browser authority")

    // Nobody who could not reach the child's route gets a write out of this one.
    assert.equal((await posted(port, route, {}, attachment("a.md", "x"))).status, 403, "no browser authority at all")
    assert.equal((await posted(port, route, { origin: "http://attacker.invalid" }, attachment("a.md", "x"))).status, 403)
    assert.equal((await posted(port, route, { origin: "http://attacker.invalid", "sec-fetch-site": "same-origin" }, attachment("a.md", "x"))).status, 403)
    assert.equal((await posted(port, route, { "sec-fetch-site": "cross-site" }, attachment("a.md", "x"))).status, 403)
    assert.equal((await posted(port, route, { ...browser, "x-forwarded-for": "198.51.100.7" }, attachment("a.md", "x"))).status, 403, "a forwarded claim")

    // The refusals the prompt box can meet, each answered rather than cut off.
    const refusal = async (body: string) => {
      const res = await posted(port, route, browser, body)
      assert.equal(res.status, 400, body.slice(0, 40))
      return (JSON.parse(res.body) as { error: string }).error
    }
    assert.equal(await refusal(attachment("run.exe", "x")), "unsupported file type")
    assert.equal(await refusal(JSON.stringify({ data: "eA==" })), "unsupported file type")
    assert.equal(await refusal("null"), "unsupported file type")
    assert.equal(await refusal("{not json"), "invalid json")
    assert.equal(await refusal(JSON.stringify({ name: "a.md", data: 7 })), "bad payload")
    assert.equal(await refusal(JSON.stringify({ name: "a.md", data: "x".repeat(ATTACHMENT_MAX_BASE64_CHARS + 1) })), "bad payload")
    assert.equal(await refusal(`{"name":"a.md","data":"${"x".repeat(ATTACHMENT_MAX_BODY_BYTES)}"}`), "bad payload", "past the body cap")
    assert.equal(project.stored(), 5, "a refusal wrote something")
    assert.equal(reached, 0, "a refusal was passed on")

    // What it cannot name stays the child's to answer: an unregistered project, and the unprefixed spelling,
    // which means the launching project.
    childPort = undefined
    assert.equal((await posted(port, "/_frizz/no-such-project/attach", browser, attachment("a.md", "x"))).status, 503)
    assert.equal((await posted(port, "/_frizz/attach", browser, attachment("a.md", "x"))).status, 503)
    assert.equal((await posted(port, `/_frizz/${project.slug}/attach/more`, browser, attachment("a.md", "x"))).status, 503)

    // And it needs no child at all, which is a restart's position.
    assert.equal((await posted(port, `${route}?retry=1`, browser, attachment("during-restart.md", "x"))).status, 200)
    assert.equal(project.stored(), 6)
  } finally {
    await proxy.close().catch(() => undefined)
    await frozen.close().catch(() => undefined)
    rmSync(project.home, { recursive: true, force: true })
  }
})

test("a remote upload follows what that session may do: full control is answered here, anything less goes to the child to refuse", async () => {
  const project = attachableProject()
  const current = await countingChild()
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, publicOrigin: PUBLIC, registryHome: project.home, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  const route = `/_frizz/${project.slug}/attach`
  try {
    await proxy.listen()
    const relay = await proxy.relayListener()
    assert.equal((await posted(relay, route, publicVisitor, attachment("a.md", "x"))).status, 401, "no session")
    assert.equal(project.stored(), 0)

    const visitor = { ...publicVisitor, cookie: await redeemed(port, proxy) }
    proxy.setRelayAccess("full")
    assert.equal((await posted(relay, route, visitor, attachment("phone.png", "x"))).status, 200)
    assert.equal(project.stored(), 1)
    assert.equal(current.reached, 0)

    // The child is the one that refuses and writes the refusal down (remote-gate.ts).
    proxy.setRelayAccess("read-and-answer")
    assert.equal((await posted(relay, route, visitor, attachment("phone.png", "x"))).body, "child")
    assert.equal(current.reached, 1)
    assert.equal(current.stamps.at(-1)?.access, "read-and-answer")
    assert.equal(project.stored(), 1, "a limited session wrote a file")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
    rmSync(project.home, { recursive: true, force: true })
  }
})

test("a request target the URL parser refuses is answered, not thrown out of the listener", async () => {
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, publicOrigin: PUBLIC, childPort: () => undefined, restart: async () => ({ state: "ready" }) })
  const raw = (to: number, target: string) => new Promise<string>((resolve, reject) => {
    const socket = netConnect(to, "127.0.0.1", () => socket.write(`GET ${target} HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\nconnection: close\r\n\r\n`))
    let text = ""
    socket.on("data", (chunk) => { text += chunk })
    socket.once("close", () => resolve(text.split("\r\n")[0] ?? ""))
    socket.once("error", reject)
  })
  try {
    await proxy.listen()
    const relay = await proxy.relayListener()
    for (const to of [port, relay]) {
      assert.match(await raw(to, "//"), /^HTTP\/1\.1 400 /)
      assert.match(await raw(to, "//x:y"), /^HTTP\/1\.1 400 /)
    }
    assert.equal((await proxied(port, "/ordinary-route", { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` })).status, 503, "still serving")
  } finally {
    await proxy.close().catch(() => undefined)
  }
})

test("every answer either listener gives says no-transform, so no CDN in front of a board rewrites it", async () => {
  // Cloudflare injected its analytics beacon into every page under frizz.sh, and the board reloaded itself
  // every two seconds over it (2026-11-18). A response marked no-transform is one Cloudflare leaves alone.
  const current = await listen((_req, res) => {
    res.writeHead(200, { "content-type": "text/html", "Cache-Control": "public, max-age=31536000, immutable" })
    res.end("<!doctype html>")
  })
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({ port, publicOrigin: PUBLIC, childPort: () => current.port, restart: async () => ({ state: "ready" }) })
  try {
    await proxy.listen()
    const relay = await proxy.relayListener()
    const loopback = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }
    const cacheControl = async (at: number, path: string, headers: Record<string, string>) => {
      const answer = await proxied(at, path, headers)
      return `${answer.status} ${answer.headers?.["cache-control"] ?? "(none)"}`
    }
    // The board's own answer keeps every directive it gave.
    assert.equal(await cacheControl(port, "/", loopback), "200 public, max-age=31536000, immutable, no-transform")
    // The proxy's own pages, the ones a visitor without a session sees through the relay.
    assert.equal(await cacheControl(relay, "/", { host: "maple.frizz.sh", origin: PUBLIC }), "401 no-store, no-transform")
    assert.equal(await cacheControl(port, "/", { host: "maple.frizz.sh", origin: PUBLIC }), "401 no-store, no-transform")
    // A recovery page, while the board itself is down.
    await current.close()
    assert.equal(await cacheControl(port, "/", loopback), "503 no-store, no-transform")
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})

test("a share link reaches a server that answers it with no session, and nothing else gets past the gate", async () => {
  const seen: Array<{ url: string; headers: IncomingHttpHeaders }> = []
  const current = await listen((req, res) => {
    seen.push({ url: req.url ?? "", headers: req.headers })
    res.writeHead(200, { "content-type": "text/plain" })
    res.end(`child:${req.url}`)
  })
  let serves: boolean | undefined = true
  const port = await freePort()
  const proxy = new RestartSupervisorProxy({
    port,
    publicOrigin: "https://maple.frizz.sh",
    childPort: () => current.port,
    childServesShares: () => serves,
    restart: async () => ({ state: "ready" }),
  })
  const link = `/s/${"a".repeat(43)}`
  const visitor = { host: "maple.frizz.sh" }
  try {
    await proxy.listen()
    const exchange = await proxied(port, `/?frizz_code=${proxy.issueAccessCode()!.code}`, { ...visitor, origin: "https://maple.frizz.sh" })
    const session = String(exchange.headers?.["set-cookie"]).split(";")[0]!

    // The server judges the token, so the request reaches it, carrying no credential of the visitor's.
    const opened = await proxied(port, `${link}?v=2`, { ...visitor, cookie: session, authorization: "Bearer x" })
    assert.equal(opened.status, 200)
    assert.equal(opened.body, `child:${link}?v=2`)
    const forwarded = seen.at(-1)!.headers
    assert.equal(forwarded.cookie, undefined)
    assert.equal(forwarded.authorization, undefined)
    assert.equal(decodeCallerStamp(String(forwarded[CALLER_HEADER]))?.via, "public")
    assert.equal((await proxied(port, link, visitor)).status, 200, "no session at all")
    assert.equal((await proxied(port, link, visitor, "HEAD")).status, 200)

    // Nothing else is let through: the board, another method on the same path, a near miss.
    const reached = seen.length
    assert.equal((await proxied(port, "/", visitor)).status, 401)
    assert.equal((await proxied(port, link, visitor, "POST")).status, 401)
    for (const near of [`/s/${"a".repeat(42)}`, `/s/${"a".repeat(44)}`, `${link}/`, `/x${link}`, `/s/${"a".repeat(40)}%2F.`]) {
      assert.equal((await proxied(port, near, visitor)).status, 401, near)
    }
    // And only on an address this board serves.
    assert.equal((await proxied(port, link, { host: "elsewhere.example" })).status, 403)
    assert.equal(seen.length, reached)

    // A server from before share links is never asked, since it would answer with its app; one that has
    // not said yet (starting) is a moment's wait.
    serves = false
    assert.equal((await proxied(port, link, visitor)).status, 404)
    serves = undefined
    assert.equal((await proxied(port, link, visitor)).status, 503)
    assert.equal(seen.length, reached)
  } finally {
    await proxy.close().catch(() => undefined)
    await current.close().catch(() => undefined)
  }
})
