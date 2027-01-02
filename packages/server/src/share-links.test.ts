import assert from "node:assert/strict"
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { chmodSync, closeSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { createServer, request, type IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { RpcRefusal } from "@frizz/rpc/server"
import type { AuditRecord } from "./audit.ts"
import type { AppContext } from "./context.ts"
import { HTML_PAGE_CSP } from "./local-file.ts"
import { withPageScript } from "./page-sandbox.ts"
import { createRouter } from "./router.ts"
import { fileShareDirectory, MAX_SHARE_TTL_MS, memoryShareDirectory, openShare, serveShare, SHARE_PAGE_CSP, shareHeaders, shareablePath, sharesPathForStateDir, type ShareRecord } from "./share-links.ts"
import { launcherPublicOrigin, receiveLauncherMessage, setLauncherPublicOrigin } from "./share-origin.ts"
import { LAUNCHER_SHARES_ENV, PUBLIC_ORIGIN_MESSAGE, shareTokenOf } from "./share-route.ts"
import { createStorage } from "./storage.ts"

const HOUR = 60 * 60_000

function home() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "share-home-")))
  const file = (rel: string, body = "<p>hi</p>") => {
    const path = join(dir, rel)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, body)
    return path
  }
  return { dir, file, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test("a token opens its own record until it expires or is revoked, and nothing else", () => {
  let now = 1_000
  const shares = memoryShareDirectory([], () => now)
  const a = shares.mint("/a.html", HOUR)
  const b = shares.mint("/b.html", 2 * HOUR)
  assert.equal(shares.resolve(a.token)?.path, "/a.html")
  assert.equal(shares.resolve(b.token)?.path, "/b.html")
  // A token of the right shape that nobody minted, and one that is not a token at all.
  assert.equal(shares.resolve(a.token.slice(0, -1) + (a.token.endsWith("A") ? "B" : "A")), undefined)
  assert.equal(shares.resolve("../../etc/passwd"), undefined)

  now += HOUR
  assert.equal(shares.resolve(a.token), undefined, "expires at its own expiry, not a moment later")
  assert.deepEqual(shares.list().map((s) => s.id), [b.id])

  assert.equal(shares.revoke(b.id), true)
  assert.equal(shares.resolve(b.token), undefined)
  assert.equal(shares.revoke(b.id), false)
  assert.deepEqual(shares.list(), [])
})

test("a link always ends: no duration, a negative one or one past 30 days is refused", () => {
  const shares = memoryShareDirectory()
  assert.throws(() => shares.mint("/a.html", 0))
  assert.throws(() => shares.mint("/a.html", Number.NaN))
  assert.throws(() => shares.mint("/a.html", MAX_SHARE_TTL_MS + 1))
  assert.ok(shares.mint("/a.html", MAX_SHARE_TTL_MS).token)
})

test("the saved list survives a restart, keeps no usable token, and is private to the user", () => {
  const { dir, done } = home()
  try {
    const path = join(dir, "shares.json")
    const minted = fileShareDirectory(path).mint("/a.html", HOUR)
    const onDisk = readFileSync(path, "utf8")
    assert.ok(!onDisk.includes(minted.token), "the token itself must never be written down")
    assert.equal(statSync(path).mode & 0o777, 0o600)
    assert.equal(fileShareDirectory(path).resolve(minted.token)?.id, minted.id)
    // Two readers of one file see one list: every project's router, and the server an update starts.
    const other = fileShareDirectory(path)
    const second = other.mint("/b.html", HOUR)
    assert.equal(fileShareDirectory(path).resolve(second.token)?.id, second.id)
    assert.equal(other.revoke(second.id), true)

    // A revocation the disk refused is reported, and the link keeps working rather than coming back later.
    if (process.getuid?.() !== 0) {
      chmodSync(dir, 0o500)
      try {
        const shares = fileShareDirectory(path)
        assert.throws(() => shares.revoke(minted.id))
        assert.equal(shares.resolve(minted.token)?.id, minted.id, "a revocation that was not saved is not applied")
        assert.throws(() => shares.mint("/b.html", HOUR), "a link that could not be saved is not handed out")
        assert.deepEqual(shares.list().map((s) => s.id), [minted.id])
      } finally {
        chmodSync(dir, 0o700)
      }
      assert.equal(fileShareDirectory(path).resolve(minted.token)?.id, minted.id)

      // A list that cannot be read is not an empty one: a mint must not save itself alone over every link.
      chmodSync(path, 0o000)
      try {
        assert.throws(() => fileShareDirectory(path).mint("/c.html", HOUR))
        assert.throws(() => fileShareDirectory(path).revoke(minted.id))
      } finally {
        chmodSync(path, 0o600)
      }
      assert.equal(fileShareDirectory(path).resolve(minted.token)?.id, minted.id)
    }

    writeFileSync(path, "{not json")
    assert.equal(fileShareDirectory(path).resolve(minted.token), undefined, "an unreadable file opens nothing")
  } finally {
    done()
  }
})

test("only a file a remote reader could read can be shared: in a project or its scratch, never hidden or secret", () => {
  const h = home()
  const outside = home()
  try {
    const projects = [join(h.dir, "git/app")]
    const page = h.file("git/app/plans/proto.html")
    assert.deepEqual(shareablePath(page, projects), { path: page })
    // The path as given, never trimmed: these are two files.
    const report = h.file("git/app/report")
    const spaced = h.file("git/app/report ")
    assert.deepEqual(shareablePath(spaced, projects), { path: spaced })
    assert.deepEqual(shareablePath(report, projects), { path: report })
    // Where workers write their prototypes, under a project's own dot-folder.
    const scratch = h.file("git/app/.frizz/threads/abc/proto.html")
    assert.deepEqual(shareablePath(scratch, projects), { path: scratch })

    for (const refused of [
      h.file(".ssh/id_ed25519"),
      h.file("git/app/.env"),
      h.file("git/app/.frizz/state.json"),
      h.file("git/app/credentials.json"),
      h.file("git/app/server.pem"),
      // Under home but in no project: an app's private database, and a document.
      h.file("Library/Messages/chat.db"),
      h.file("Documents/taxes.pdf"),
      outside.file("proto.html"),
      join(h.dir, "git/app/plans"),
      join(h.dir, "missing.html"),
      "git/app/plans/proto.html",
    ]) {
      assert.ok("error" in shareablePath(refused, projects), `${refused} must not be shareable`)
    }

    // Judged on where a symlink leads AND on its own name.
    const key = h.file(".ssh/id_rsa")
    symlinkSync(key, join(h.dir, "git/app/plans/innocent.html"))
    assert.ok("error" in shareablePath(join(h.dir, "git/app/plans/innocent.html"), projects))
    symlinkSync(page, join(h.dir, "git/app/.env.local"))
    assert.ok("error" in shareablePath(join(h.dir, "git/app/.env.local"), projects))
  } finally {
    h.done()
    outside.done()
  }
})

test("a link stops opening its file once the file is gone or its path leads somewhere else", () => {
  const h = home()
  try {
    const page = h.file("plans/proto.html", "<h1>v1</h1>")
    const minted = memoryShareDirectory().mint(page, HOUR)
    const record: ShareRecord = { ...minted, tokenHash: "" }
    const opened = openShare(record, [h.dir])
    assert.equal(opened?.file.html, true)
    assert.equal(opened?.file.size, "<h1>v1</h1>".length)
    // What gets served is the descriptor that was checked: a later swap of the path cannot change it.
    unlinkSync(page)
    writeFileSync(page, "<h1>swapped in</h1>")
    assert.equal(readFileSync(opened!.fd, "utf8"), "<h1>v1</h1>")
    closeSync(opened!.fd)

    // A path swapped for a symlink to another file is not the file that was shared.
    const other = h.file("plans/other.html")
    unlinkSync(page)
    symlinkSync(other, page)
    assert.equal(openShare(record, [h.dir]), undefined)

    unlinkSync(page)
    assert.equal(openShare(record, [h.dir]), undefined)
  } finally {
    h.done()
  }
})

test("a file swapped for a symlink between the check and the open is never served", () => {
  const h = home()
  try {
    const page = h.file("plans/proto.html", "<h1>v1</h1>")
    const key = h.file(".ssh/id_ed25519", "SECRET")
    const record: ShareRecord = { ...memoryShareDirectory().mint(page, HOUR), tokenHash: "" }
    // Put in at the open, and swapped back for a regular file before the path is checked again.
    const opened = openShare(record, [h.dir], {
      beforeOpen: () => { unlinkSync(page); symlinkSync(key, page) },
      beforeRecheck: () => { unlinkSync(page); writeFileSync(page, "<h1>v1</h1>") },
    })
    assert.equal(opened, undefined)
  } finally {
    h.done()
  }
})

test("a FIFO swapped in at the open does not hold the server", { skip: process.platform === "win32" }, async () => {
  const h = home()
  // A writer arrives after two seconds, so an open that waits for one fails this test rather than hanging it.
  let writer: ChildProcess | undefined
  try {
    const page = h.file("plans/proto.html", "<h1>v1</h1>")
    const record: ShareRecord = { ...memoryShareDirectory().mint(page, HOUR), tokenHash: "" }
    let swapped = 0
    const opened = openShare(record, [h.dir], {
      beforeOpen: () => {
        unlinkSync(page)
        spawnSync("mkfifo", [page])
        writer = spawn("sh", ["-c", `sleep 2; exec 3>"$0"`, page], { stdio: "ignore" })
        swapped = Date.now()
      },
    })
    const waited = Date.now() - swapped
    assert.equal(opened, undefined)
    assert.ok(waited < 1_000, `the open waited ${waited}ms on the FIFO`)
  } finally {
    writer?.kill()
    h.done()
  }
})

test("a shared page loads nothing from the network, unlike the board's own preview of it", () => {
  assert.match(HTML_PAGE_CSP, /default-src https:/, "the board's preview allows a CDN; if that changed, this test is out of date")
  assert.doesNotMatch(SHARE_PAGE_CSP, /https:|http:|\*/)
  assert.match(SHARE_PAGE_CSP, /^sandbox allow-scripts /)
  assert.doesNotMatch(SHARE_PAGE_CSP, /allow-same-origin/)
  assert.match(SHARE_PAGE_CSP, /connect-src 'none'/)
  assert.match(SHARE_PAGE_CSP, /default-src data: blob: 'unsafe-inline' 'unsafe-eval'/)
})

test("a shared picture is sent as one, and an SVG, which can carry script, as a download", () => {
  const h = home()
  try {
    const sent = (name: string) => {
      const record: ShareRecord = { ...memoryShareDirectory().mint(h.file(name), HOUR), tokenHash: "" }
      const opened = openShare(record, [h.dir])!
      closeSync(opened.fd)
      return shareHeaders(opened.file)
    }
    const picture = sent("attachment card.PNG")
    assert.equal(picture["content-type"], "image/png")
    assert.equal(picture["content-disposition"], "inline; filename*=UTF-8''attachment%20card.PNG")
    assert.equal(picture["x-content-type-options"], "nosniff", "the type is the name's, so a page named .png must stay a broken picture")
    // Nothing it holds runs or loads; only the browser's own styles for a picture do.
    assert.equal(picture["content-security-policy"], "default-src 'none'; style-src 'unsafe-inline'; sandbox")
    for (const name of ["logo.svg", "notes.txt"]) {
      assert.equal(sent(name)["content-type"], "application/octet-stream", name)
      assert.match(sent(name)["content-disposition"]!, /^attachment; /, name)
      assert.equal(sent(name)["content-security-policy"], "default-src 'none'; sandbox", name)
    }
  } finally {
    h.done()
  }
})

test("the list is one file for the machine, and a new link points where the launcher last said it serves", () => {
  assert.equal(sharesPathForStateDir(join("/data", "projects", "p1")), join("/data", "shares.json"))
  try {
    assert.equal(launcherPublicOrigin(), undefined, "nothing said yet")
    receiveLauncherMessage({ type: PUBLIC_ORIGIN_MESSAGE, origin: "https://maple.frizz.sh" })
    assert.equal(launcherPublicOrigin(), "https://maple.frizz.sh")
    receiveLauncherMessage({ type: "something-else", origin: "https://elsewhere.example" })
    receiveLauncherMessage(null)
    assert.equal(launcherPublicOrigin(), "https://maple.frizz.sh", "only its own message")
    receiveLauncherMessage({ type: PUBLIC_ORIGIN_MESSAGE, origin: null })
    assert.equal(launcherPublicOrigin(), null, "remote access turned off, or a name that never came up")
  } finally {
    setLauncherPublicOrigin(undefined)
  }
})

async function fetchShare(port: number, path: string, method = "GET", headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string; headers: IncomingHttpHeaders }>((resolve, reject) => {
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

test("the server answers a link with the file under the share sandbox, one 404 for every miss, and an audit line without the token", async () => {
  const h = home()
  const audited: AuditRecord[] = []
  const shares = memoryShareDirectory()
  const page = h.file("app/proto.html", "<h1>v1</h1>")
  const minted = shares.mint(page, HOUR)
  const server = createServer((req, res) => serveShare(req, res, shareTokenOf(req.url)!, {
    shares,
    projectDirs: () => [join(h.dir, "app")],
    audit: { append: (record) => { audited.push(record) } },
  }))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  try {
    const opened = await fetchShare(port, `/s/${minted.token}`)
    assert.equal(opened.status, 200)
    // With the board's own script for what the sandbox refuses a page (page-sandbox.ts).
    assert.equal(opened.body, withPageScript(Buffer.from("<h1>v1</h1>")).toString())
    assert.equal(opened.headers["content-length"], String(opened.body.length))
    assert.equal(opened.headers["content-security-policy"], SHARE_PAGE_CSP)
    assert.equal(opened.headers["referrer-policy"], "no-referrer")
    assert.equal(opened.headers["x-robots-tag"], "noindex")

    const etag = String(opened.headers.etag)
    assert.equal((await fetchShare(port, `/s/${minted.token}`, "GET", { "if-none-match": etag })).status, 304)
    const head = await fetchShare(port, `/s/${minted.token}`, "HEAD")
    assert.equal(head.status, 200)
    assert.equal(head.body, "")
    assert.equal(audited.length, 1, "only a GET that sends the file is recorded")
    assert.equal(audited[0]!.action, "shareOpen")
    assert.ok(!JSON.stringify(audited).includes(minted.token), "the token is never written to the audit trail")

    // Unknown, revoked and deleted all answer the same page.
    const unknown = await fetchShare(port, `/s/${"A".repeat(43)}`)
    assert.equal(unknown.status, 404)
    assert.ok(!/frizz|board|agent/i.test(unknown.body))
    const gone = shares.mint(h.file("app/gone.html"), HOUR)
    unlinkSync(join(h.dir, "app/gone.html"))
    const revoked = shares.mint(page, HOUR)
    shares.revoke(revoked.id)
    for (const token of [gone.token, revoked.token]) {
      const miss = await fetchShare(port, `/s/${token}`)
      assert.equal(miss.status, 404)
      assert.equal(miss.body, unknown.body)
    }
    assert.equal(audited.length, 1)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    h.done()
  }
})

test("only this machine's server mints a link, on the board's public address, behind a launcher that lets it through", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "share-rpc-")))
  const dir = join(root, "app")
  const stateDir = join(root, "data", "projects", "p1")
  mkdirSync(stateDir, { recursive: true })
  mkdirSync(join(dir, "plans"), { recursive: true })
  const page = join(dir, "plans", "proto.html")
  writeFileSync(page, "<h1>proto</h1>")
  writeFileSync(join(dir, ".env"), "SECRET=1")
  const storage = createStorage(join(root, "ui.db"), "p1")
  const router = createRouter({
    project: { id: "p1", dir, stateDir }, storage,
    board: { refresh: () => undefined }, tailer: { get: () => undefined },
  } as unknown as AppContext)
  const mint = (path: string, ttlMs = HOUR) => router.shareFile.handler({ input: { path, ttlMs } })
  const before = process.env[LAUNCHER_SHARES_ENV]
  try {
    delete process.env[LAUNCHER_SHARES_ENV]
    setLauncherPublicOrigin("https://maple.frizz.sh")
    await assert.rejects(mint(page), RpcRefusal, "a launcher from before share links would never let a visitor through")

    process.env[LAUNCHER_SHARES_ENV] = "1"
    setLauncherPublicOrigin(undefined)
    await assert.rejects(mint(page), RpcRefusal, "the launcher has not said yet which address it serves")
    // A saved name the launcher could not bring up is not an address: only what it says it serves counts.
    writeFileSync(join(root, "data", "cloud.json"), JSON.stringify({ hostname: "taken.frizz.sh", claim: "taken", serve: "relay" }))
    setLauncherPublicOrigin(null)
    await assert.rejects(mint(page), RpcRefusal, "no public address, so a link would open nothing")
    assert.deepEqual((await router.listShares.handler({ input: {} })).shares, [], "a refused mint saves nothing")

    setLauncherPublicOrigin("https://maple.frizz.sh")
    const minted = await mint(page)
    assert.match(minted.url, /^https:\/\/maple\.frizz\.sh\/s\/[A-Za-z0-9_-]{43}$/)
    assert.equal(minted.path, page)
    const token = shareTokenOf(new URL(minted.url).pathname)!
    assert.equal(fileShareDirectory(join(root, "data", "shares.json")).resolve(token)?.id, minted.id, "kept in the machine's one list")

    await assert.rejects(mint(join(dir, ".env")), RpcRefusal)
    await assert.rejects(mint(page, MAX_SHARE_TTL_MS + 1), RpcRefusal)

    assert.deepEqual((await router.listShares.handler({ input: {} })).shares.map((s) => s.id), [minted.id])
    assert.deepEqual(await router.revokeShare.handler({ input: { id: minted.id } }), { revoked: true })
    assert.deepEqual(await router.revokeShare.handler({ input: { id: minted.id } }), { revoked: false })
    assert.deepEqual((await router.listShares.handler({ input: {} })).shares, [])
  } finally {
    if (before === undefined) delete process.env[LAUNCHER_SHARES_ENV]
    else process.env[LAUNCHER_SHARES_ENV] = before
    setLauncherPublicOrigin(undefined)
    storage.close()
    rmSync(root, { recursive: true, force: true })
  }
})
