// HOW MANY AUTOMATED BROWSERS RUN AT ONCE ON THIS MAC, whichever project or agent starts them.
//
// `launchHeadless()` takes a slot before it starts a browser and gives it back when that browser's
// process ends. A script that has to run some other browser (full Chrome for Testing, for a behavior the
// headless shell lacks) takes one itself:
//
//   const slot = await takeBrowserSlot()
//   const browser = await puppeteer.launch({ … })
//   slot.heldBy(browser.process().pid)
//   browser.process().once("exit", slot.release)
//
// WHY A COUNT AND NOT A LOWER PRIORITY. macOS runs a headless browser's threads at priority 46 to 54 and
// ordinary work (node, git, a shell, a build) at 31, so every busy browser goes ahead of all of it.
// Measured 2026-12-22 on a 10-core M1 Max that was already at 100% CPU: how much longer a fixed loop took
// with browsers screenshotting real pages without a pause than without them, the median of 4 to 9 rounds.
//
//   browsers    1      2      3      4      5      6      8      4 at `utility` priority
//   loop time   1.5x   1.6x   2.1x   1.8x   2.0x   2.4x   2.6x   0.9x
//   shots/s     1.8    3.5    4.9    3.6    3.0    3.6    4.8    0
//
// `nice` changes nothing (Chrome gives its threads their own priority class). The `utility` clamp, the
// only lower class macOS offers a new process short of background, finished no screenshot in any round:
// one alone took over 45s, against 19s. A starved browser is a timeout, and then a retry.
//
// WHY HALF THE CORES. Up to five the cost to everyone else is about 2x and flat, and from six it climbs.
// Fewer would mostly queue: replaying nine minutes of every agent's browsers, half the scripts would wait
// over 85s for one of four slots, 18s for one of five and not at all for one of six, while up to nine
// were working at once.
//
// HOW A SLOT IS HELD. A slot is a file, and holding it is an flock on a descriptor this process keeps
// open: lockf(1) locks the descriptor it is handed, and the lock stays with the open file after lockf
// exits. So the kernel gives a slot back however its holder dies, SIGKILL included, and nothing is ever
// cleaned up by hand. The JSON in the file only says who holds it. It is what a waiter reads and prints,
// and it is never what decides: a stale one costs a waiter one extra lockf. It names its browsers too,
// because a script killed outright leaves them running. The next script to take a slot takes one of those
// first, and ends the browsers it finds.
//
// NOTHING CAN DEADLOCK ON IT, because no script waits while it holds one: a script that already has a slot
// opens its next browser on the same one, which it keeps until the last of them closes, and a child of a
// script that has one starts at once. Any other cycle (a sibling waiting
// on a sibling) ends at MAX_WAIT_MS, when the waiter says so and starts anyway.
import { execFile, spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const LOCKF = "/usr/bin/lockf"
// The account's own home, whatever HOME says: a sandboxed stack runs under a temporary one, and its
// browsers are on the same Mac.
const DIR = path.join(os.userInfo().homedir, ".cache", "headless-browser-slots")
export const SLOTS = Math.max(2, Math.floor(os.availableParallelism() / 2))
export const MAX_WAIT_MS = 3 * 60_000
// How often a waiter tries a lock whose recorded holder looks alive, in case that pid was reused.
const RECHECK_MS = 10_000
const REPEAT_MS = 30_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const reading = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m ${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}s`)

function readHolder(file) {
  try {
    const holder = JSON.parse(fs.readFileSync(file, "utf8"))
    return Number.isInteger(holder?.pid) ? holder : null
  } catch {
    return null // never held, given back, or caught mid-write
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}

/** Lock `file` without waiting. Resolves to the open descriptor that holds it, or null when it is taken. */
async function lock(file) {
  const fd = fs.openSync(file, "a+")
  const code = await new Promise((resolve) => {
    spawn(LOCKF, ["-s", "-t", "0", "3"], { stdio: ["ignore", "ignore", "ignore", fd] }).once("error", () => resolve(-1)).once("exit", resolve)
  })
  if (code === 0) return fd
  fs.closeSync(fd)
  return null
}

/** End a browser whose script is dead. Only a headless shell that launchd has inherited is one, whatever pid the note names. */
async function endOrphan(pid) {
  const line = await new Promise((resolve) => execFile("/bin/ps", ["-o", "ppid=,command=", "-p", String(pid)], (_error, stdout) => resolve(stdout ?? "")))
  if (!/^\s*1\s.*chrome-headless-shell/.test(line)) return
  try {
    process.kill(-pid, "SIGKILL")
  } catch {
    // It ended in the meantime.
  }
}

/** This process and every process above it. */
async function ancestry() {
  const table = await new Promise((resolve) => execFile("/bin/ps", ["-Ao", "pid=,ppid="], { maxBuffer: 1 << 24 }, (_error, stdout) => resolve(stdout ?? "")))
  const parents = new Map(table.split("\n").map((line) => line.trim().split(/\s+/).map(Number)))
  const found = new Set()
  for (let pid = process.pid; pid > 1 && !found.has(pid); pid = parents.get(pid) ?? 0) found.add(pid)
  return found
}

function describe({ pid, script, since, thread }) {
  return `  ${script} (pid ${pid}, for ${reading(Date.now() - since)}${thread ? `, thread ${thread}` : ""})`
}

// The slot this process holds, if it does.
let mine = null

/** One more browser on `slot`, which goes back when the last of them is released. */
function join(slot) {
  let browser
  let held = true
  slot.users += 1
  return {
    heldBy(pid) {
      browser = pid
      slot.browsers.add(pid)
      slot.write()
    },
    release() {
      if (!held) return
      held = false
      slot.browsers.delete(browser)
      slot.users -= 1
      slot.write()
      if (slot.users > 0) return
      if (mine === slot) mine = null
      fs.closeSync(slot.fd)
    },
  }
}

/**
 * Wait for one of this Mac's browser slots, saying so on stderr. `heldBy` records the browser it is for and
 * `release` gives it back, which is safe to call twice and need not be called at all: the slot goes with the
 * process. The options are for the tests.
 */
export async function takeBrowserSlot({ dir = DIR, slots = SLOTS, maxWaitMs = MAX_WAIT_MS, recheckMs = RECHECK_MS, say = (text) => console.error(text) } = {}) {
  const none = { heldBy() {}, release() {} }
  if (process.platform !== "darwin" || !fs.existsSync(LOCKF)) return none
  const files = Array.from({ length: slots }, (_, index) => path.join(dir, `slot-${index}`))
  const started = Date.now()
  let family
  let checked = started
  let said = 0
  for (;;) {
    if (mine) return join(mine)
    const holders = files.map(readHolder)
    const recheck = Date.now() - checked >= recheckMs
    if (recheck) checked = Date.now()
    try {
      fs.mkdirSync(dir, { recursive: true })
      // Those with a note first: past the live holders, they are the ones a killed script left.
      for (const { file, holder } of files.map((file, index) => ({ file, holder: holders[index] })).sort((a, b) => Boolean(b.holder) - Boolean(a.holder))) {
        if (holder && alive(holder.pid) && !recheck) continue
        const fd = await lock(file)
        if (fd === null) continue
        for (const browser of holder?.browsers ?? []) await endOrphan(browser)
        const note = { pid: process.pid, script: path.basename(process.argv[1] ?? "node"), since: Date.now(), thread: process.env.FRIZZ_THREAD }
        const slot = {
          fd,
          users: 0,
          browsers: new Set(),
          write() {
            fs.ftruncateSync(fd)
            if (slot.users > 0) fs.writeSync(fd, JSON.stringify({ ...note, browsers: [...slot.browsers] }))
          },
        }
        // Two launches at once in one script each get a slot of their own while there are some.
        mine ??= slot
        const joined = join(slot)
        slot.write()
        if (said) say(`Browser slot free after ${reading(Date.now() - started)}, starting.`)
        return joined
      }
    } catch (error) {
      // An agent sandbox that may not write there. A browser over the limit beats no browser.
      say(`Starting a browser without a slot: ${error.message}`)
      return none
    }
    family ??= await ancestry()
    if (holders.some((holder) => holder && family.has(holder.pid))) return none
    const waited = Date.now() - started
    if (waited >= maxWaitMs) {
      say(`No browser slot came free in ${reading(waited)}, starting anyway.`)
      return none
    }
    if (!said || Date.now() - said >= REPEAT_MS) {
      say(
        `${said ? `Still waiting for a browser slot after ${reading(waited)}` : "Waiting for a browser slot"}: this Mac runs ${slots} automated browsers at a time, and all are taken. ` +
          `This starts by itself when one closes, after ${reading(maxWaitMs)} at most. Taken by:\n${holders.filter(Boolean).map(describe).join("\n")}`,
      )
      said = Date.now()
    }
    // The longer a script has waited, the more often it looks, so it is likelier to get the next slot.
    await sleep(Math.min(maxWaitMs - waited, Math.max(200, 1000 - waited / 50) * (0.75 + Math.random() / 2)))
  }
}
