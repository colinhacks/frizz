import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

test("a drained server ends at once while a lookup still holds a pool thread, with its exit handlers run", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "frizz-exit-now-"))
  try {
    // Opening a FIFO nobody writes to parks a libuv pool thread, as a DNS lookup with no network does.
    const fifo = join(dir, "fifo")
    const ran = join(dir, "ran")
    execFileSync("mkfifo", [fifo])
    const script = `
      import { open, writeFileSync } from "node:fs"
      import { exitNow } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "stop-budget.ts")).href)}
      open(${JSON.stringify(fifo)}, "r", () => {})
      process.on("exit", (code) => writeFileSync(${JSON.stringify(ran)}, String(code)))
      setTimeout(() => process.argv[1] === "plain" ? process.exit(1) : exitNow(1), 100)
    `
    const run = async (mode: string, waitMs: number): Promise<boolean> => {
      const child = spawn(process.execPath, [...process.execArgv, "--input-type=module", "-e", script, mode], { stdio: "ignore" })
      const gone = once(child, "exit")
      let stuck = false
      const giveUp = setTimeout(() => { stuck = true; child.kill("SIGKILL") }, waitMs)
      await gone
      clearTimeout(giveUp)
      return !stuck
    }
    assert.equal(await run("now", 15_000), true)
    assert.equal(readFileSync(ran, "utf8"), "1")
    // The control: the plain exit this replaces is still stuck, so the thread above really was held.
    assert.equal(await run("plain", 2_000), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
