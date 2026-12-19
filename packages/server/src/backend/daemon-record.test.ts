import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { writeDaemonRecord } from "./daemon-record.ts"

const here = fileURLToPath(new URL(".", import.meta.url))

// The real arrangement: one process rewrites the file, another reads it with no coordination. A plain
// writeFileSync fails this with thousands of empty reads.
test("a reader in another process never sees a half-written record", { skip: process.platform === "win32" && "the Windows fallback may write in place", timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "daemon-record-"))
  const path = join(dir, "session.json")
  const record = JSON.stringify({ generation: "gen-a", daemonPid: 4242, pad: "x".repeat(400) })
  writeDaemonRecord(path, record)
  const writer = spawn(process.execPath, ["--input-type=module", "-e", `
    const { writeDaemonRecord } = await import(${JSON.stringify(new URL("./daemon-record.ts", import.meta.url).href)})
    const until = Date.now() + 1500
    let writes = 0
    while (Date.now() < until) { writeDaemonRecord(${JSON.stringify(path)}, ${JSON.stringify(record)}); writes++ }
    process.stdout.write(String(writes))
  `], { stdio: ["ignore", "pipe", "inherit"] })
  try {
    let writes = ""
    writer.stdout.on("data", (chunk) => { writes += chunk })
    let done = false
    const closed = once(writer, "close").then(([code]) => { done = true; return code })
    let reads = 0
    let torn = 0
    while (!done) {
      for (let i = 0; i < 200; i++) { reads++; if (readFileSync(path, "utf8") !== record) torn++ }
      await new Promise((resolve) => setImmediate(resolve))
    }
    assert.equal(await closed, 0)
    assert.ok(Number(writes) > 100, `the writer really was rewriting the file (${writes} writes)`)
    assert.equal(torn, 0, `${torn} of ${reads} reads were torn`)
    assert.deepEqual(readdirSync(dir), ["session.json"], "nothing is left beside it")
  } finally {
    writer.kill("SIGKILL")
    rmSync(dir, { recursive: true, force: true })
  }
})

test("it replaces what was there, and throws when the directory is gone", () => {
  const dir = mkdtempSync(join(tmpdir(), "daemon-record-"))
  try {
    assert.throws(() => writeDaemonRecord(join(dir, "gone", "session.json"), "{}"), /ENOENT/)
    const path = join(dir, "session.json")
    writeFileSync(path, "old")
    writeDaemonRecord(path, "new")
    assert.equal(readFileSync(path, "utf8"), "new")
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("a write that fails leaves the record that was there", () => {
  const dir = mkdtempSync(join(tmpdir(), "daemon-record-"))
  try {
    const path = join(dir, "session.json")
    writeDaemonRecord(path, "old")
    // A directory in the sibling's place fails the first write, as a full disk would.
    mkdirSync(`${path}.${process.pid}.partial`)
    assert.throws(() => writeDaemonRecord(path, "new"))
    assert.equal(readFileSync(path, "utf8"), "old")
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// The rule has to hold at every writer, because one plain write is enough to tear the file. Anything in
// this directory that knows where a daemon's record lives writes through writeDaemonRecord.
test("no daemon or host writes its files in place", () => {
  const families = readdirSync(here)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => ({ name, text: readFileSync(join(here, name), "utf8") }))
    .filter(({ text }) => /recordPath/i.test(text))
  assert.ok(families.length >= 5, "the daemon files were found")
  assert.deepEqual(families.filter(({ text }) => /\bwriteFile(Sync)?\(/.test(text)).map(({ name }) => name), [])
})
