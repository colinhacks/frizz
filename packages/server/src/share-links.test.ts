import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileShareDirectory, MAX_SHARE_TTL_MS, memoryShareDirectory, servedShare, shareablePath } from "./share-links.ts"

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
    const minted = fileShareDirectory(dir).mint("/a.html", HOUR)
    const onDisk = readFileSync(join(dir, "shares.json"), "utf8")
    assert.ok(!onDisk.includes(minted.token), "the token itself must never be written down")
    assert.equal(statSync(join(dir, "shares.json")).mode & 0o777, 0o600)
    assert.equal(fileShareDirectory(dir).resolve(minted.token)?.id, minted.id)

    writeFileSync(join(dir, "shares.json"), "{not json")
    assert.equal(fileShareDirectory(dir).resolve(minted.token), undefined, "an unreadable file opens nothing")
  } finally {
    done()
  }
})

test("only an ordinary file under the home folder can be shared, never one that looks secret", () => {
  const h = home()
  const outside = home()
  try {
    const page = h.file("git/app/plans/proto.html")
    assert.deepEqual(shareablePath(page, h.dir), { path: page })
    // Where workers write their prototypes, under a project's own dot-folder.
    const scratch = h.file("git/app/.frizz/threads/abc/proto.html")
    assert.deepEqual(shareablePath(scratch, h.dir), { path: scratch })

    for (const refused of [
      h.file(".ssh/id_ed25519"),
      h.file("git/app/.env"),
      h.file("git/app/.frizz/state.json"),
      h.file("git/app/credentials.json"),
      h.file("git/app/server.pem"),
      outside.file("proto.html"),
      join(h.dir, "git/app/plans"),
      join(h.dir, "missing.html"),
      "git/app/plans/proto.html",
    ]) {
      assert.ok("error" in shareablePath(refused, h.dir), `${refused} must not be shareable`)
    }

    // Judged on where a symlink leads AND on its own name.
    const key = h.file(".ssh/id_rsa")
    symlinkSync(key, join(h.dir, "git/app/plans/innocent.html"))
    assert.ok("error" in shareablePath(join(h.dir, "git/app/plans/innocent.html"), h.dir))
    symlinkSync(page, join(h.dir, "git/app/.env.local"))
    assert.ok("error" in shareablePath(join(h.dir, "git/app/.env.local"), h.dir))
  } finally {
    h.done()
    outside.done()
  }
})

test("a link stops opening its file once the file is gone or its path leads somewhere else", () => {
  const h = home()
  try {
    const page = h.file("plans/proto.html", "<h1>v1</h1>")
    const record = memoryShareDirectory().mint(page, HOUR)
    const served = servedShare({ ...record, tokenHash: "" }, h.dir)
    assert.equal(served?.html, true)
    assert.equal(served?.size, "<h1>v1</h1>".length)

    // A path swapped for a symlink to another file is not the file that was shared.
    const other = h.file("plans/other.html")
    unlinkSync(page)
    symlinkSync(other, page)
    assert.equal(servedShare({ ...record, tokenHash: "" }, h.dir), undefined)

    unlinkSync(page)
    assert.equal(servedShare({ ...record, tokenHash: "" }, h.dir), undefined)
  } finally {
    h.done()
  }
})
