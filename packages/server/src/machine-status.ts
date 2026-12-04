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
  // The battery's own word first: a Mac drawing from a UPS says 'UPS Power' while its battery still drains.
  const state: BatteryState = !onPower || word === "discharging" ? "discharging"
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
const PACK_FILES = ["capacity", "status", "energy_now", "energy_full", "power_now", "charge_now", "charge_full", "current_now"] as const

/** One battery pack's power-supply files, each as read (trimmed) or undefined when absent. */
export type SysPack = Partial<Record<(typeof PACK_FILES)[number], string>>

/** Every battery under the power-supply folder (a fixture's in tests) and whether a supply says it is online. */
export async function readSysBattery(root = POWER_SUPPLY): Promise<Battery | undefined> {
  const packs: SysPack[] = []
  let mainsOnline: boolean | undefined
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const dir = join(root, name)
    const read = (f: string) => readFile(join(dir, f), "utf8").then((s) => s.trim(), () => undefined)
    const type = await read("type")
    if (type === "Mains" || type === "USB") {
      const online = await read("online")
      // 0 is offline; 1 online, and 2 online through a programmable (USB-PD PPS) supply.
      if (online !== undefined) mainsOnline = mainsOnline || (online !== "" && online !== "0")
      continue
    }
    // A wireless mouse or keyboard reports a battery too, with scope Device: the machine's own are the ones without.
    if (type !== "Battery" || (await read("scope")) === "Device") continue
    packs.push(Object.fromEntries(await Promise.all(PACK_FILES.map(async (f) => [f, await read(f)] as const))))
  }
  return parseSysBattery(packs, mainsOnline)
}

/**
 * The machine's battery from all of its packs (a ThinkPad can carry two, one idle while the other powers it),
 * and whether a mains or USB supply says it is online (undefined when none says).
 *
 * The charge is the packs' energy (or charge) over their capacity together, or their average percent where a
 * pack reports no energy. The state is the machine's: draining if any pack drains, else filling if any fills,
 * else full if every pack is full. `Not charging` is on power by the kernel's definition, but `Unknown` (or a
 * status that could not be read) says nothing, so it is on power only when a supply says so, draining when
 * one says it is offline, and no reading at all when nothing says either.
 */
export function parseSysBattery(packs: readonly SysPack[], mainsOnline?: boolean): Battery | undefined {
  const num = (s: string | undefined) => (s === undefined || s === "" ? NaN : Number(s))
  const valid = packs.filter((p) => Number.isFinite(num(p.capacity)))
  if (valid.length === 0) return undefined
  const statuses = valid.map((p) => p.status ?? "Unknown")
  let state: BatteryState | undefined = statuses.includes("Discharging") ? "discharging"
    : statuses.includes("Charging") ? "charging"
    : statuses.every((s) => s === "Full") ? "charged"
    : statuses.every((s) => s === "Full" || s === "Not charging") ? "plugged"
    : undefined
  state ??= mainsOnline === true ? "plugged" : mainsOnline === false ? "discharging" : undefined
  if (!state) return undefined

  // Energy in µWh over power in µW, or charge in µAh over current in µA, summed over every pack: hours either
  // way, and only when every pack reports the same set, so the two units never mix. The charge takes the first
  // set every pack counts in; the estimate takes the first that also has a rate, since a Smart Battery reports
  // energy and charge but measures its rate as current alone.
  const sets = [["energy_now", "energy_full", "power_now"], ["charge_now", "charge_full", "current_now"]] as const
  const sum = (f: keyof SysPack) => valid.reduce((t, p) => t + (Number.isFinite(num(p[f])) ? Math.abs(num(p[f])) : 0), 0)
  const counted = sets.filter(([n, f]) => valid.every((p) => Number.isFinite(num(p[n])) && Number.isFinite(num(p[f]))))
  const shareSet = counted[0]
  const share = shareSet && sum(shareSet[1]) > 0 ? sum(shareSet[0]) / sum(shareSet[1]) : valid.reduce((t, p) => t + num(p.capacity), 0) / valid.length / 100
  // Every pack that is filling or draining must report its rate in that set: one missing rate would divide
  // both packs' remaining charge by the other's rate alone.
  const moving = valid.filter((p) => p.status === "Charging" || p.status === "Discharging")
  const rateSet = counted.find(([, , r]) => sum(r) > 0 && moving.every((p) => Number.isFinite(num(p[r]))))
  const [now, full, rate] = rateSet ? [sum(rateSet[0]), sum(rateSet[1]), sum(rateSet[2])] : [NaN, NaN, NaN]
  const hours = !(rate > 0) ? NaN : state === "discharging" ? now / rate : state === "charging" ? (full - now) / rate : NaN
  const minutes = Number.isFinite(hours) && hours > 0 ? Math.round(hours * 60) : undefined
  return { share: Math.min(1, Math.max(0, share)), state, ...(minutes ? { minutesLeft: minutes } : {}) }
}

/** The disk, the processor, the battery and how long the machine has been up, read as asked. */
export async function readMachineStatus(): Promise<MachineStatus> {
  const [disk, cpuBusy, battery] = await Promise.all([readDiskUsage(), readCpuBusy(), readBattery()])
  return { disk, uptimeSec: uptime(), cpuBusy, cpus: cpus().length, ...(battery ? { battery } : {}) }
}
