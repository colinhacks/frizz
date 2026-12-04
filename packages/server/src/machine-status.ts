import { execFile } from "node:child_process"
import { readdir, readFile, statfs } from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { cpus, homedir, platform, uptime } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import type { Battery, BatteryState, DiskUsage, MachineStatus } from "@frizz/shared"

const execFileAsync = promisify(execFile)

/**
 * How full the disk holding the home folder is: where Frizz keeps its data and where the projects usually
 * live, so it is the disk that runs out. One statfs call (about a microsecond), answered by the operating
 * system's own counters, so Settings can ask every few seconds while it is open and nothing runs otherwise.
 *
 * Free is `bavail`, what a user process may still write, which is what `df` and Finder call available. Used
 * is everything else: on APFS the volumes of one container share its free space, so the home volume's own
 * `blocks - bfree` would leave out the system volume and the snapshots that fill the same disk.
 *
 * Undefined when the folder's file system answers nothing usable (a statfs refused, or a size of zero, as
 * some network and container mounts report), so the row shows no reading rather than a wrong one.
 */
export async function readDiskUsage(path = homedir()): Promise<DiskUsage | undefined> {
  const s = await statfs(path).catch(() => undefined)
  if (!s || !(s.blocks > 0) || !(s.bsize > 0)) return undefined
  return { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize, readAt: Date.now() }
}

// HOW BUSY THE PROCESSOR IS, FROM THE TIME ITS CORES SPENT IDLE (2026-12-03), not the load average. On macOS
// the load average counts threads waiting on the disk and the network too: this Mac read 85 on 10 cores while
// `top` had it 67% idle, so load over cores drew a full red ring on a machine with room to spare. Busy is one
// minus the idle share of the cores' time between two reads: the last ask's, while Settings asks every few
// seconds, or a quarter second's on the first ask after a pause. Elapsed time is the monotonic clock's, so a
// wall-clock step cannot freeze it, and asks that overlap share one sample.
const CPU_SPAN_MS = 250
const CPU_FRESH_MS = 30_000
let lastCpu: { at: number; idle: number; total: number } | undefined
let lastBusy: number | undefined
let sampling: Promise<number | undefined> | undefined

function cpuTimes() {
  let idle = 0
  let total = 0
  for (const { times } of cpus()) {
    idle += times.idle
    total += times.user + times.nice + times.sys + times.idle + times.irq
  }
  return { at: performance.now(), idle, total }
}

/** 0 to 1, or undefined where the platform reports no core times (os.cpus() is empty on some). */
export function readCpuBusy(): Promise<number | undefined> {
  sampling ??= sampleCpu().finally(() => { sampling = undefined })
  return sampling
}

async function sampleCpu(): Promise<number | undefined> {
  if (!lastCpu || performance.now() - lastCpu.at > CPU_FRESH_MS) {
    // A baseline this old says nothing about now, and neither does the answer worked out from it.
    lastCpu = cpuTimes()
    lastBusy = undefined
    await sleep(CPU_SPAN_MS)
  }
  const prev = lastCpu
  const now = cpuTimes()
  // An ask inside the span (a second tab a moment after the first) gets the last answer, not a reading over a few ms.
  if (now.at - prev.at < CPU_SPAN_MS) return lastBusy
  lastCpu = now
  const total = now.total - prev.total
  lastBusy = total > 0 ? Math.min(1, Math.max(0, 1 - (now.idle - prev.idle) / total)) : undefined
  return lastBusy
}

// THE BATTERY (2026-12-04): a laptop running Frizz on battery while its owner is away on the phone stops every
// thread when it runs out, so this is the reading the computer page most needs to show. macOS answers through
// `pmset -g batt` (a few ms), Linux through the kernel's power-supply files. Windows has no reading cheap
// enough to take every few seconds (PowerShell's Win32_Battery starts a whole shell), so it gets none, the same
// as a machine with no battery. Asks that overlap share one read.
let batteryRead: Promise<Battery | undefined> | undefined

export function readBattery(): Promise<Battery | undefined> {
  batteryRead ??= (platform() === "darwin" ? readPmset() : platform() === "linux" ? readSysBattery() : Promise.resolve(undefined))
    .catch(() => undefined)
    .finally(() => { batteryRead = undefined })
  return batteryRead
}

async function readPmset(): Promise<Battery | undefined> {
  const { stdout } = await execFileAsync("/usr/bin/pmset", ["-g", "batt"], { timeout: 2_000 })
  return parsePmsetBatt(stdout)
}

/**
 * `pmset -g batt`, as macOS prints it:
 *
 *   Now drawing from 'Battery Power'
 *    -InternalBattery-0 (id=22413411)	98%; discharging; 3:57 remaining present: true
 *
 * The state is `charging`, `discharging`, `charged`, `finishing charge` or `AC attached` (on power, held
 * below full), and the time `H:MM remaining` or `(no estimate)` while it is still working one out. A Mac with
 * no battery prints the first line alone.
 */
export function parsePmsetBatt(text: string): Battery | undefined {
  const line = text.split("\n").find((l) => /InternalBattery/.test(l))
  const m = line && /(\d+)%;\s*([^;]+);\s*(?:(\d+):(\d\d) remaining)?/.exec(line)
  if (!m) return undefined
  const onPower = !/'Battery Power'/.test(text)
  const word = m[2]!.trim().toLowerCase()
  const state: BatteryState = !onPower ? "discharging"
    : word === "charged" ? "charged"
    : word === "charging" || word === "finishing charge" ? "charging"
    : "plugged"
  const minutes = m[3] === undefined ? undefined : Number(m[3]) * 60 + Number(m[4])
  return {
    share: Math.min(1, Math.max(0, Number(m[1]) / 100)),
    state,
    // A time means something only while it is filling or draining; "charged" prints 0:00.
    ...(minutes && (state === "charging" || state === "discharging") ? { minutesLeft: minutes } : {}),
  }
}

const POWER_SUPPLY = "/sys/class/power_supply"

async function readSysBattery(): Promise<Battery | undefined> {
  for (const name of await readdir(POWER_SUPPLY).catch(() => [] as string[])) {
    const dir = join(POWER_SUPPLY, name)
    const read = (f: string) => readFile(join(dir, f), "utf8").then((s) => s.trim(), () => undefined)
    // A wireless mouse or keyboard reports a battery too, with scope Device: the machine's own is the one without.
    if ((await read("type")) !== "Battery" || (await read("scope")) === "Device") continue
    const files = ["capacity", "status", "energy_now", "energy_full", "power_now", "charge_now", "charge_full", "current_now"] as const
    const values = Object.fromEntries(await Promise.all(files.map(async (f) => [f, await read(f)] as const)))
    const battery = parseSysBattery(values)
    if (battery) return battery
  }
  return undefined
}

/** The kernel's power-supply files for one battery, each as read (trimmed) or undefined when absent. */
export function parseSysBattery(v: Partial<Record<string, string | undefined>>): Battery | undefined {
  const capacity = Number(v.capacity)
  if (!v.capacity || !Number.isFinite(capacity)) return undefined
  const status = v.status ?? ""
  const state: BatteryState = status === "Charging" ? "charging"
    : status === "Discharging" ? "discharging"
    : status === "Full" ? "charged"
    : "plugged"
  // Energy in µWh over power in µW, or charge in µAh over current in µA: hours either way.
  const num = (s: string | undefined) => (s === undefined ? NaN : Number(s))
  const [now, full, rate] = Number.isFinite(num(v.energy_now)) && num(v.power_now) > 0
    ? [num(v.energy_now), num(v.energy_full), num(v.power_now)]
    : [num(v.charge_now), num(v.charge_full), Math.abs(num(v.current_now))]
  const hours = !(rate > 0) ? NaN : state === "discharging" ? now / rate : state === "charging" ? (full - now) / rate : NaN
  const minutes = Number.isFinite(hours) && hours > 0 ? Math.round(hours * 60) : undefined
  return { share: Math.min(1, Math.max(0, capacity / 100)), state, ...(minutes ? { minutesLeft: minutes } : {}) }
}

/** The disk, the processor, the battery and how long the machine has been up, read as asked. */
export async function readMachineStatus(): Promise<MachineStatus> {
  const [disk, cpuBusy, battery] = await Promise.all([readDiskUsage(), readCpuBusy(), readBattery()])
  return { disk, uptimeSec: uptime(), cpuBusy, cpus: cpus().length, ...(battery ? { battery } : {}) }
}
