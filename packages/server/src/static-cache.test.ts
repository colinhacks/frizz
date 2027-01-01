import assert from "node:assert/strict"
import { createServer } from "node:http"
import { connect } from "node:net"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { brotliCompressSync, brotliDecompressSync, constants, gunzipSync, gzipSync } from "node:zlib"
import { after, before, test } from "node:test"
import { compress } from "./compression.ts"
import { holdStaticCompression, serveStatic, staticCompressionSettled, warmStaticCompression } from "./index.ts"
import { documentScriptPolicy } from "./local-origin.ts"

// Driven through a REAL node http server and real fetch, because every claim here is about wire
// behaviour a fake req/res cannot show: which validator the browser gets back, whether a conditional
// request is answered 304 with no body, and whether a rebuilt index.html is picked up rather than
// served from the client's cache. The regression this pins is the one that hurts most — an
// immutably-cached shell would leave a user on the old build after Frizz promotes a new artifact and
// restarts, with no way out but a manual cache clear.

let dist: string
let origin: string
let server: ReturnType<typeof createServer>

before(async () => {
  dist = mkdtempSync(join(tmpdir(), "frizz-static-"))
  mkdirSync(join(dist, "assets"))
  writeFileSync(join(dist, "index.html"), "<!doctype html><script src=\"/assets/index-AAAA.js\"></script>")
  // Over MIN_COMPRESS_BYTES, or the compressor declines and the encoding assertions below prove nothing.
  writeFileSync(join(dist, "assets", "index-AAAA.js"), `globalThis.build = "one"; // ${"x".repeat(4096)}`)
  server = createServer((req, res) => serveStatic(dist, req, res))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`
})

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(dist, { recursive: true, force: true })
})

test("a hashed asset is immutable; the shell that names it is not", async () => {
  const asset = await fetch(`${origin}/assets/index-AAAA.js`)
  assert.equal(asset.status, 200)
  assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable")
  assert.ok(asset.headers.get("etag"), "a validator is what makes the second load free")

  const shell = await fetch(`${origin}/`)
  assert.equal(shell.status, 200)
  assert.equal(shell.headers.get("cache-control"), "no-cache")
  assert.ok(shell.headers.get("etag"))
})

// The root is the projects page, and the launcher sends an unknown folder there as `/?add=<dir>`.
// On Windows the platform `normalize` turns "/" into "\", which missed the root test, resolved the
// URL to the dist directory itself, and answered "not found" — while every other route worked, so
// only the grid was broken and only there (2026-09-09).
test("no document can be framed, or keep a handle on a board it opened, a revalidated one included", async () => {
  const shell = await fetch(`${origin}/`)
  assert.equal(shell.headers.get("x-frame-options"), "DENY")
  assert.match(shell.headers.get("content-security-policy") ?? "", /^frame-ancestors 'none';/)
  assert.equal(shell.headers.get("cross-origin-opener-policy"), "same-origin")
  const again = await fetch(`${origin}/`, { headers: { "if-none-match": shell.headers.get("etag")! } })
  assert.equal(again.status, 304)
  assert.equal(again.headers.get("x-frame-options"), "DENY")
  assert.match(again.headers.get("content-security-policy") ?? "", /^frame-ancestors 'none';/)
  assert.equal(again.headers.get("cross-origin-opener-policy"), "same-origin")
  // An asset is not a document: nothing runs in it, and it only refuses to be framed.
  const asset = await fetch(`${origin}/assets/index-AAAA.js`)
  assert.equal(asset.headers.get("content-security-policy"), "frame-ancestors 'none'")
})

test("a document says which scripts may run in it: this origin's, and its own inline ones by hash", async () => {
  // The fixture shell has no inline script, so nothing is named but the origin.
  const plain = await fetch(`${origin}/`)
  assert.equal(plain.headers.get("content-security-policy"), "frame-ancestors 'none'; script-src 'self'; object-src 'none'; base-uri 'none'")

  // A shell with two inline scripts, one of them with CR LF line ends (the parser gives the browser LF),
  // beside the module script it loads by URL, which is covered by 'self' and gets no hash.
  const theme = "\n  document.documentElement.dataset.theme = 'dark'\n"
  const second = "window.booted = true"
  const sha = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`
  const html = `<!doctype html><head><script>${theme.replace(/\n/g, "\r\n")}</script><SCRIPT type="text/javascript">${second}</SCRIPT></head><script type="module" crossorigin src="/assets/index-AAAA.js"></script>`
  writeFileSync(join(dist, "index.html"), html)
  const future = new Date(Date.now() + 60_000)
  utimesSync(join(dist, "index.html"), future, future) // a new version of the file, whatever the clock's grain
  try {
    const shell = await fetch(`${origin}/project/some-project`)
    assert.equal(shell.status, 200)
    const policy = `frame-ancestors 'none'; script-src 'self' ${sha(theme)} ${sha(second)}; object-src 'none'; base-uri 'none'`
    assert.equal(shell.headers.get("content-security-policy"), policy)
    assert.equal(documentScriptPolicy(html), policy)
    const again = await fetch(`${origin}/`, { headers: { "if-none-match": shell.headers.get("etag")! } })
    assert.equal(again.status, 304)
    assert.equal(again.headers.get("content-security-policy"), policy, "the revalidated copy keeps the same policy")
  } finally {
    writeFileSync(join(dist, "index.html"), "<!doctype html><script src=\"/assets/index-AAAA.js\"></script>")
    const later = new Date(Date.now() + 120_000)
    utimesSync(join(dist, "index.html"), later, later)
  }
  assert.equal((await fetch(`${origin}/`)).headers.get("content-security-policy"), plain.headers.get("content-security-policy"), "and a rebuilt shell gets its own")
})

test("the real dashboard document's inline script is the one the policy names", () => {
  // The source index.html is what the build copies its inline script out of, byte for byte.
  const html = readFileSync(join(import.meta.dirname, "..", "..", "web", "index.html"), "utf8")
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!)
  assert.equal(inline.length, 4, "the theme bootstrap, the boot watchdog, the Home Screen's viewport and the phone's boot mark, and nothing else inline")
  for (const script of inline) {
    assert.ok(documentScriptPolicy(html).includes(`'sha256-${createHash("sha256").update(script).digest("base64")}'`))
  }
  assert.doesNotMatch(documentScriptPolicy(html), /unsafe-inline|unsafe-eval/)
})

test("the root URL is the shell on every platform, with or without a query string", async () => {
  for (const path of ["/", "/?add=D%3A%5Cscratch", "/?unknown=gone"]) {
    const res = await fetch(`${origin}${path}`)
    assert.equal(res.status, 200, path)
    assert.match(await res.text(), /index-AAAA\.js/, path)
  }
})

test("a hashed asset that does not exist is a 404 nobody keeps, never the SPA shell", async () => {
  // Only a page running an earlier build asks for one. Answered with the shell, its chunk failed as a
  // module of the wrong MIME type; sent `immutable`, the shell would be pinned under an /assets/ URL.
  const res = await fetch(`${origin}/assets/threadSurfaces-GONE.js`)
  assert.equal(res.status, 404)
  assert.equal(res.headers.get("cache-control"), "no-store")
  assert.doesNotMatch(await res.text(), /<script/)
  // Negative control: a route that is not a file still gets the shell.
  const route = await fetch(`${origin}/project/acme/thread/gone`)
  assert.equal(route.status, 200)
  assert.match(await route.text(), /index-/)
})

test("a conditional request is answered 304 with no body", async () => {
  const first = await fetch(`${origin}/assets/index-AAAA.js`)
  const etag = first.headers.get("etag")!
  await first.arrayBuffer()

  const second = await fetch(`${origin}/assets/index-AAAA.js`, { headers: { "if-none-match": etag } })
  assert.equal(second.status, 304)
  assert.equal((await second.arrayBuffer()).byteLength, 0)

  // Negative control: without the validator the same URL still costs the full body.
  const third = await fetch(`${origin}/assets/index-AAAA.js`)
  assert.equal(third.status, 200)
  assert.ok((await third.arrayBuffer()).byteLength > 4096)
})

// A long-hidden tab gives its board's memory back by going to a page no browser may run in the board's
// process (web lib/parking.ts). These two headers are what says so; without either, the page loads, looks right
// and keeps the board's process alive, which is the whole cost back with nothing on screen to show for it.
test("the parked page is cross-origin isolated, and the board is not", async () => {
  writeFileSync(join(dist, "parked.html"), "<!doctype html><html data-frizz-parked><script>1</script>")
  const parked = await fetch(`${origin}/parked.html`)
  assert.equal(parked.headers.get("cross-origin-opener-policy"), "same-origin")
  assert.equal(parked.headers.get("cross-origin-embedder-policy"), "require-corp")
  assert.match(parked.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'; script-src 'self' 'sha256-/)
  const revalidated = await fetch(`${origin}/parked.html`, { headers: { "if-none-match": parked.headers.get("etag")! } })
  assert.equal(revalidated.status, 304)
  assert.equal(revalidated.headers.get("cross-origin-embedder-policy"), "require-corp")
  for (const path of ["/", "/project/acme", "/assets/index-AAAA.js"]) {
    assert.equal((await fetch(`${origin}${path}`)).headers.get("cross-origin-embedder-policy"), null, path)
  }
})

// HALF THE PROOF, AND ONLY HALF. This says the server answers a stale validator with the new shell;
// it CANNOT say the browser asks. Whether a reload revalidates at all is decided by the
// `cache-control` the test above pins, inside the browser's cache — flip index.html to `immutable`
// and this test still passes while every real reload serves the old build from disk. The other half
// was driven in Chrome (2026-09-04, .frizz notes): rebuild, reload, new asset hash fetched.
test("a rebuilt shell is served rather than revalidated, so a promoted artifact is picked up", async () => {
  const before = await fetch(`${origin}/`)
  const etag = before.headers.get("etag")!
  assert.match(await before.text(), /index-AAAA\.js/)

  // What `frizz-update` does: a new artifact with different asset hashes, then a restart. The
  // browser comes back holding the old shell's validator.
  writeFileSync(join(dist, "index.html"), "<!doctype html><script src=\"/assets/index-BBBB.js\"></script>")

  const after = await fetch(`${origin}/`, { headers: { "if-none-match": etag } })
  assert.equal(after.status, 200, "no-cache means revalidate, and the shell changed")
  assert.match(await after.text(), /index-BBBB\.js/)
})

test("text is compressed when the client asks, and left alone when it does not", async () => {
  const plain = await fetch(`${origin}/assets/index-AAAA.js`, { headers: { "accept-encoding": "identity" } })
  assert.equal(plain.headers.get("content-encoding"), null)
  assert.equal(plain.headers.get("vary"), "Accept-Encoding")

  // undici decodes transparently, so read the encoded bytes off a raw socket request instead.
  const gzipped = await new Promise<{ headers: string; body: Buffer }>((resolve, reject) => {
    const port = Number(new URL(origin).port)
    const socket = connect(port, "127.0.0.1", () => {
      socket.write("GET /assets/index-AAAA.js HTTP/1.1\r\nHost: localhost\r\nAccept-Encoding: gzip\r\nConnection: close\r\n\r\n")
    })
    const chunks: Buffer[] = []
    socket.on("data", (chunk) => chunks.push(chunk))
    socket.on("error", reject)
    socket.on("end", () => {
      const raw = Buffer.concat(chunks)
      const split = raw.indexOf("\r\n\r\n")
      resolve({ headers: raw.subarray(0, split).toString("latin1"), body: raw.subarray(split + 4) })
    })
  })
  assert.match(gzipped.headers, /content-encoding: gzip/i)
  assert.match(gunzipSync(gzipped.body).toString("utf8"), /globalThis\.build = "one"/)
})

// A backslash must not be a way OUT of the root. On Windows the native `join` reads `\` as a
// separator, so a `..\` segment that POSIX normalization left alone walks up — and a sibling that
// shares the root's name prefix passed a bare `startsWith(distDir)` (pullfrog on #34). The request
// goes over a raw socket because fetch turns `\` into `/` before sending.
test("a backslash traversal to a prefix-sharing sibling gets the shell, never the sibling's file", async () => {
  const sibling = `${dist}-private`
  mkdirSync(sibling)
  writeFileSync(join(sibling, "secret.txt"), "SECRET")
  const name = basename(sibling)
  const rawGet = (path: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const port = Number(new URL(origin).port)
      const socket = connect(port, "127.0.0.1", () => {
        socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`)
      })
      const chunks: Buffer[] = []
      socket.on("data", (chunk) => chunks.push(chunk))
      socket.on("error", reject)
      socket.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8")
        const status = Number(/^HTTP\/1\.1 (\d{3})/u.exec(raw)?.[1])
        resolve({ status, body: raw.slice(raw.indexOf("\r\n\r\n") + 4) })
      })
    })
  try {
    for (const path of [`/..\\${name}\\secret.txt`, `/assets/..\\..\\${name}\\secret.txt`, `/../${name}/secret.txt`]) {
      const res = await rawGet(path)
      assert.equal(res.status, 200, path)
      assert.doesNotMatch(res.body, /SECRET/u, path)
      assert.match(res.body, /index-(AAAA|BBBB)\.js/u, path)
    }
  } finally {
    rmSync(sibling, { recursive: true, force: true })
  }
})

// One file goes out as br, gzip and identity bytes, and as br q4 before q11, so its tag must be WEAK:
// a strong one may name one set of bytes only (RFC 9110 §8.8.3). Tags were strong until 2026-12-18, so a
// browser may still hold one, and both forms have to revalidate to a 304 in every encoding.
test("an asset's tag is weak, and its strong form from before still revalidates, in every encoding", async () => {
  const first = await fetch(`${origin}/assets/index-AAAA.js`)
  await first.arrayBuffer()
  const weak = first.headers.get("etag")!
  assert.match(weak, /^W\/"[^"]+"$/)
  const strong = weak.slice(2)
  for (const encoding of ["br", "gzip", "identity"]) {
    for (const held of [weak, strong, `"some-other-tag", ${strong}`]) {
      const again = await rawRequest(Number(new URL(origin).port), "/assets/index-AAAA.js", { "accept-encoding": encoding, "if-none-match": held })
      assert.equal(again.status, 304, `${encoding} holding ${held}`)
      assert.equal(again.body.byteLength, 0)
      assert.equal(again.headers.etag, weak)
    }
    // Negative control: a tag for other content is no match.
    const other = await rawRequest(Number(new URL(origin).port), "/assets/index-AAAA.js", { "accept-encoding": encoding, "if-none-match": 'W/"0-0"' })
    assert.equal(other.status, 200, encoding)
    assert.equal(other.headers.etag, weak)
  }
})

// A built asset is compressed at brotli q11 once per server, and no request waits for that: the
// first one is answered with the quick q4 copy, made in the request, while the small one is made in
// the background and takes over when it is done. The bodies are read off a raw socket, because
// undici would decode them and hide which copy was sent.
test("an asset is served its smallest copy once that is made, and the quick one until then", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-static-max-"))
  mkdirSync(join(root, "assets"))
  const raw = Buffer.from(fixtureScript(160_000))
  writeFileSync(join(root, "assets", "chunk-CCCC.js"), raw)
  writeFileSync(join(root, "index.html"), "<!doctype html>")
  const own = createServer((req, res) => serveStatic(root, req, res))
  await new Promise<void>((resolve) => own.listen(0, "127.0.0.1", resolve))
  const port = (own.address() as { port: number }).port
  try {
    const quick = Buffer.from(compress(raw, "br"))
    const max = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength } })
    assert.ok(max.byteLength < quick.byteLength, "the fixture must compress smaller at q11, or this proves nothing")

    const first = await rawRequest(port, "/assets/chunk-CCCC.js", { "accept-encoding": "gzip, deflate, br" })
    assert.equal(first.status, 200)
    assert.equal(first.headers["content-encoding"], "br")
    assert.equal(first.headers.vary, "Accept-Encoding")
    assert.equal(Number(first.headers["content-length"]), first.body.byteLength)
    assert.ok(first.body.equals(quick), "the first request is answered at once, with the quick copy")

    await staticCompressionSettled()
    const second = await rawRequest(port, "/assets/chunk-CCCC.js", { "accept-encoding": "gzip, deflate, br" })
    assert.equal(second.status, 200)
    assert.equal(second.headers["content-encoding"], "br")
    assert.equal(second.headers.vary, "Accept-Encoding")
    assert.equal(Number(second.headers["content-length"]), max.byteLength)
    assert.ok(second.body.equals(max), "once made, the q11 copy is what is served")
    assert.ok(brotliDecompressSync(second.body).equals(raw))
    // The validator names the file, not the copy: a browser holding either revalidates to a 304.
    assert.equal(second.headers.etag, first.headers.etag)
    assert.equal(second.headers["cache-control"], "public, max-age=31536000, immutable")
    const revalidated = await rawRequest(port, "/assets/chunk-CCCC.js", { "accept-encoding": "br", "if-none-match": first.headers.etag! })
    assert.equal(revalidated.status, 304)
    assert.equal(revalidated.body.byteLength, 0)

    // gzip takes the same path to its best level.
    const gzipQuick = await rawRequest(port, "/assets/chunk-CCCC.js", { "accept-encoding": "gzip" })
    assert.equal(gzipQuick.headers["content-encoding"], "gzip")
    assert.ok(gzipQuick.body.equals(Buffer.from(compress(raw, "gzip"))))
    await staticCompressionSettled()
    const gzipMax = await rawRequest(port, "/assets/chunk-CCCC.js", { "accept-encoding": "gzip" })
    assert.ok(gzipMax.body.equals(gzipSync(raw, { level: 9 })))
    assert.ok(gunzipSync(gzipMax.body).equals(raw))

    // Negative control: identity is never touched by any of it.
    const plain = await rawRequest(port, "/assets/chunk-CCCC.js", { "accept-encoding": "identity" })
    assert.equal(plain.headers["content-encoding"], undefined)
    assert.ok(plain.body.equals(raw))
  } finally {
    await new Promise<void>((resolve) => own.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})

test("a boot starts the small copies of the files the shell names, so the first load gets them", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-static-warm-"))
  mkdirSync(join(root, "assets"))
  const entry = Buffer.from(fixtureScript(120_000))
  const lazy = Buffer.from(fixtureScript(90_000, 7))
  writeFileSync(join(root, "assets", "index-DDDD.js"), entry)
  writeFileSync(join(root, "assets", "lazy-EEEE.js"), lazy)
  writeFileSync(join(root, "index.html"), `<!doctype html><script type="module" crossorigin src="/assets/index-DDDD.js"></script>`)
  const own = createServer((req, res) => serveStatic(root, req, res))
  await new Promise<void>((resolve) => own.listen(0, "127.0.0.1", resolve))
  const port = (own.address() as { port: number }).port
  const q11 = (body: Buffer) => brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: body.byteLength } })
  try {
    warmStaticCompression(root)
    await staticCompressionSettled()
    const named = await rawRequest(port, "/assets/index-DDDD.js", { "accept-encoding": "br" })
    assert.ok(named.body.equals(q11(entry)), "the entry chunk's first request already gets the q11 copy")
    // A chunk the shell does not name waits for its first request, which gets the quick copy.
    const unnamed = await rawRequest(port, "/assets/lazy-EEEE.js", { "accept-encoding": "br" })
    assert.ok(unnamed.body.equals(Buffer.from(compress(lazy, "br"))))
  } finally {
    await staticCompressionSettled()
    await new Promise<void>((resolve) => own.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})

test("holding static compression serves q4 while held and waits for release before starting q11", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-static-hold-"))
  mkdirSync(join(root, "assets"))
  const heldBody = Buffer.from(fixtureScript(120_000, 11))
  const cancelledBody = Buffer.from(fixtureScript(120_000, 13))
  writeFileSync(join(root, "assets", "held-FFFF.js"), heldBody)
  writeFileSync(join(root, "assets", "cancelled-GGGG.js"), cancelledBody)
  const own = createServer((req, res) => serveStatic(root, req, res))
  await new Promise<void>((resolve) => own.listen(0, "127.0.0.1", resolve))
  const port = (own.address() as { port: number }).port
  const q11 = (body: Buffer) => brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: body.byteLength } })
  const hold1 = holdStaticCompression()
  try {
    const quick = await rawRequest(port, "/assets/held-FFFF.js", { "accept-encoding": "br" })
    assert.ok(quick.body.equals(Buffer.from(compress(heldBody, "br"))))
    // Still held: a second request keeps receiving q4 because q11 has not started.
    const stillQuick = await rawRequest(port, "/assets/held-FFFF.js", { "accept-encoding": "br" })
    assert.ok(stillQuick.body.equals(Buffer.from(compress(heldBody, "br"))))
    hold1.release()
    await staticCompressionSettled()
    const upgraded = await rawRequest(port, "/assets/held-FFFF.js", { "accept-encoding": "br" })
    assert.ok(upgraded.body.equals(q11(heldBody)), "releasing the hold upgrades queued assets to q11")

    // Canceling a hold drops its queued q11 work cleanly without poisoning later requests.
    const hold2 = holdStaticCompression()
    try {
      const firstCancel = await rawRequest(port, "/assets/cancelled-GGGG.js", { "accept-encoding": "br" })
      assert.ok(firstCancel.body.equals(Buffer.from(compress(cancelledBody, "br"))))
    } finally {
      hold2.cancel()
    }
    await staticCompressionSettled()
    const afterCancel = await rawRequest(port, "/assets/cancelled-GGGG.js", { "accept-encoding": "br" })
    assert.ok(afterCancel.body.equals(Buffer.from(compress(cancelledBody, "br"))), "cancelled hold did not run q11")
    await staticCompressionSettled()
    const afterRetry = await rawRequest(port, "/assets/cancelled-GGGG.js", { "accept-encoding": "br" })
    assert.ok(afterRetry.body.equals(q11(cancelledBody)), "a request after cancellation still upgrades to q11")
  } finally {
    hold1.cancel()
    await staticCompressionSettled()
    await new Promise<void>((resolve) => own.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})

/** JavaScript-shaped text that brotli q11 packs measurably tighter than q4. Deterministic. */
function fixtureScript(bytes: number, seed = 1): string {
  let state = seed
  const next = () => (state = (state * 1_103_515_245 + 12_345) % 2_147_483_648)
  const words = ["const", "return", "function", "props", "state", "render", "thread", "value", "=>", "useMemo", "null", "export"]
  let out = ""
  while (out.length < bytes) {
    out += `${words[next() % words.length]} v${next() % 4096} = ${words[next() % words.length]}(${next() % 997}, "${(next() % 65_536).toString(36)}");\n`
  }
  return out
}

function rawRequest(port: number, path: string, headers: Record<string, string>) {
  return new Promise<{ status: number; headers: Record<string, string | undefined>; body: Buffer }>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join("")
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\n${lines}Connection: close\r\n\r\n`)
    })
    const chunks: Buffer[] = []
    socket.on("data", (chunk) => chunks.push(chunk))
    socket.on("error", reject)
    socket.on("end", () => {
      const all = Buffer.concat(chunks)
      const split = all.indexOf("\r\n\r\n")
      const [statusLine, ...headerLines] = all.subarray(0, split).toString("latin1").split("\r\n")
      const parsed: Record<string, string | undefined> = {}
      for (const line of headerLines) {
        const colon = line.indexOf(":")
        parsed[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
      }
      resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/u.exec(statusLine ?? "")?.[1]), headers: parsed, body: all.subarray(split + 4) })
    })
  })
}
