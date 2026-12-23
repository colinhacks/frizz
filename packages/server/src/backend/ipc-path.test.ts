import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { frizzIpcPath, privateIpcPath } from "./ipc-path.ts"

test("a private endpoint is where only its owner can put one", { skip: process.platform === "win32" }, (t) => {
  const before = process.env.TMPDIR
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ipc-path-")))
  t.after(() => { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before; rmSync(dir, { recursive: true, force: true }) })
  process.env.TMPDIR = dir

  assert.equal(privateIpcPath("frizz-x"), frizzIpcPath("frizz-x"), "a temp directory that is the person's own is private already")

  chmodSync(dir, 0o1777) // as /tmp is
  const own = join(dir, `frizz-${process.getuid!()}`)
  assert.equal(privateIpcPath("frizz-x"), join(own, "frizz-x.sock"))
  assert.equal(statSync(own).mode & 0o777, 0o700)
  chmodSync(own, 0o755)
  privateIpcPath("frizz-x")
  assert.equal(statSync(own).mode & 0o777, 0o700, "one left open is closed")

  // Whoever got to the name first: a file, or a link to a directory of theirs.
  for (const claim of [() => writeFileSync(own, ""), () => symlinkSync(dirname(dir), own)]) {
    rmSync(own, { recursive: true, force: true })
    claim()
    assert.throws(() => privateIpcPath("frizz-x"), /belongs to someone else/u)
  }
})
