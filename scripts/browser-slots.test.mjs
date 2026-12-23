import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { takeBrowserSlot } from "./lib/browser-slots.mjs"
import { endOnClose } from "./lib/headless-browser.mjs"

// Real locks held by real processes, one slot in a folder of its own: nothing here waits for, or takes, one
// of this Mac's own slots, and nothing starts a browser.

const skip = process.platform !== "darwin" && "the slots are this Mac's: elsewhere takeBrowserSlot() holds nothing"
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "browser-slots-"))
const running = new Set()
after(() => {
  for (const child of running) child.kill("SIGKILL")
  fs.rmSync(dir, { recursive: true, force: true })
})
const MODULE = new URL("./lib/browser-slots.mjs", import.meta.url).href
const folder = (name) => path.join(dir, name)

/** A script of its own that takes the slot in `folder(name)`, prints what happened, and gives it back when told to. */
function script(name, { maxWaitMs = 60_000, recheckMs = 10_000, body = `console.log("held"); process.stdin.once("data", slot.release)` } = {}) {
  const options = JSON.stringify({ dir: folder(name), slots: 1, maxWaitMs, recheckMs })
  const source = `import { takeBrowserSlot } from ${JSON.stringify(MODULE)}\nconst options = ${options}\nconst slot = await takeBrowserSlot(options)\n${body}`
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], { stdio: ["pipe", "pipe", "pipe"] })
  running.add(child)
  let output = ""
  const waiting = new Set()
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { output += data; for (const check of waiting) check() })
  const says = (pattern) => new Promise((resolve) => {
    const check = () => { if (pattern.test(output)) { waiting.delete(check); resolve(output) } }
    waiting.add(check)
    check()
  })
  return { child, says, output: () => output }
}

test("a script waits while the slots are taken, says who has them, and starts when one is given back", { skip, timeout: 60_000 }, async () => {
  const holder = script("given-back")
  await holder.says(/held/)
  const waiter = script("given-back")
  assert.match(await waiter.says(/Waiting for a browser slot.*\n.*pid/), new RegExp(`pid ${holder.child.pid}\\b`))
  assert.doesNotMatch(waiter.output(), /held/)
  holder.child.stdin.write("\n")
  await waiter.says(/held/)
})

test("a slot whose script is killed outright is free again", { skip, timeout: 60_000 }, async () => {
  const holder = script("killed")
  await holder.says(/held/)
  const waiter = script("killed")
  await waiter.says(/Waiting for a browser slot/)
  holder.child.kill("SIGKILL")
  await waiter.says(/held/)
})

test("the browser a killed script left running is ended by the next script to take a slot", { skip, timeout: 60_000 }, async () => {
  const holder = script("orphan", {
    // On a second hold of the same slot, as an e2e file has: it takes one as it loads and its browser comes later.
    body: `const second = await takeBrowserSlot(options)
const { spawn } = await import("node:child_process")
const browser = spawn("/bin/sleep", ["600"], { argv0: "chrome-headless-shell", detached: true, stdio: "ignore" })
second.heldBy(browser.pid)
console.log("browser " + browser.pid + ".")
setInterval(() => {}, 1000)`,
  })
  const pid = Number(/browser (\d+)\./.exec(await holder.says(/browser \d+\./))[1])
  holder.child.kill("SIGKILL")
  await once(holder.child, "exit")
  assert.ok(process.kill(pid, 0), "it outlives its script")
  await script("orphan").says(/held/)
  await assert.rejects(async () => { for (;;) { process.kill(pid, 0); await new Promise((resolve) => setTimeout(resolve, 20)) } }, { code: "ESRCH" })
})

test("a script keeps its slot until the last of its browsers closes", { skip, timeout: 60_000 }, async () => {
  const holder = script("shared", {
    body: `const second = await takeBrowserSlot(options)
slot.release()
slot.release()
console.log("one closed")
process.stdin.once("data", second.release)`,
  })
  await holder.says(/one closed/)
  const waiter = script("shared", { recheckMs: 200 })
  await waiter.says(/Waiting for a browser slot/)
  assert.doesNotMatch(waiter.output(), /held/)
  holder.child.stdin.write("\n")
  await waiter.says(/held/)
})

test("the lock decides who has a slot, not the note in its file", { skip, timeout: 60_000 }, async () => {
  const holder = script("note")
  await holder.says(/held/)
  const slot = path.join(folder("note"), "slot-0")
  // Held, with a note that says nothing: two scripts starting at once see exactly this.
  fs.writeFileSync(slot, "")
  const waiter = script("note", { recheckMs: 200 })
  await waiter.says(/Waiting for a browser slot/)
  assert.doesNotMatch(waiter.output(), /held/)
  // Free, with a note left by a script that was killed, whose pid a live process has since been given.
  for (const { child } of [waiter, holder]) {
    child.kill("SIGKILL")
    await once(child, "exit")
  }
  fs.writeFileSync(slot, JSON.stringify({ pid: 1, script: "gone.mjs", since: Date.now() }))
  const next = script("note", { recheckMs: 200 })
  await next.says(/held/)
})

test("a script with a slot, and a child of one, start their next browser without waiting", { skip, timeout: 60_000 }, async () => {
  // Both would otherwise wait for a slot that only they can give back.
  const child = `import { takeBrowserSlot } from ${JSON.stringify(MODULE)}; await takeBrowserSlot(${JSON.stringify({ dir: folder("family"), slots: 1, maxWaitMs: 600_000 })}); console.log("child started")`
  const holder = script("family", {
    maxWaitMs: 600_000,
    body: `await takeBrowserSlot(options); console.log("second started")
const { execFileSync } = await import("node:child_process")
console.log(execFileSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(child)}], { encoding: "utf8" }))`,
  })
  await holder.says(/second started[^]*child started/)
  assert.doesNotMatch(holder.output(), /Waiting/)
})

test("a wait ends, so a cycle the slots cannot see costs time and never hangs", { skip, timeout: 60_000 }, async () => {
  const holder = script("limit")
  await holder.says(/held/)
  const waiter = script("limit", { maxWaitMs: 1_000 })
  await waiter.says(/held/)
  assert.equal(holder.child.exitCode, null)
})

test("a folder this process may not write to does not stop the browser", { skip, timeout: 60_000 }, async () => {
  fs.writeFileSync(folder("a-file"), "")
  const said = []
  await takeBrowserSlot({ dir: path.join(folder("a-file"), "slots"), slots: 1, say: (text) => said.push(text) })
  assert.equal(said.length, 1)
})

test("close() ends a browser that was asked to close and never exits", { skip: process.platform === "win32", timeout: 60_000 }, async () => {
  // Puppeteer's close(): ask, then wait for the process with no limit. This one ignores being asked.
  const child = spawn("/bin/sleep", ["600"], { detached: true, stdio: "ignore" })
  running.add(child)
  const exited = once(child, "exit")
  const browser = { process: () => child, close: async () => { await exited } }
  endOnClose(browser, 100)
  await browser.close()
  assert.equal(child.signalCode, "SIGKILL")
})
