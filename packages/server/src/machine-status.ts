import { execFile } from "node:child_process"
import { readdir, readFile, statfs } from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { cpus, freemem, homedir, platform, totalmem, uptime } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import type { Battery, BatteryState, DiskUsage, MachineStatus, Memory, MemoryPressure } from "@frizz/shared"

const execFileAsync = promisify(execFile)

// Every command here is read for its numbers, and some write them in the user's locale: under de_DE, `sysctl
// vm.swapusage` prints "used = 9717,12M", which no parser here reads. So each one runs in the C locale.
function run(file: string, args: string[], opts: { timeout: number; windowsHide?: boolean }) {
  return execFileAsync(file, args, { ...opts, env: { ...process.env, LC_ALL: "C" } })
}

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
// `pmset -g batt` (a few ms), Linux through the kernel's power-supply files, and Windows through PowerShell,
// which takes about a second to start, so that one is read at most once a minute. Asks that overlap share one
// read.
let batteryRead: Promise<Battery | undefined> | undefined

export function readBattery(): Promise<Battery | undefined> {
  const os = platform()
  batteryRead ??= (os === "darwin" ? readPmset() : os === "linux" ? readSysBattery() : os === "win32" ? readWindowsBattery() : Promise.resolve(undefined))
    .catch(() => undefined)
    .finally(() => { batteryRead = undefined })
  return batteryRead
}

// Windows' own power status (GetSystemPowerStatus, what the taskbar's battery reads), through .NET: Win32_Battery
// is the other way in, and it reports "on AC" while a battery charges, which would read as "not charging".
const WINDOWS_BATTERY_MS = 60_000
const WINDOWS_POWER_STATUS = "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::PowerStatus | ConvertTo-Json -Compress"
let windowsBattery: { at: number; value: Battery | undefined } | undefined

async function readWindowsBattery(): Promise<Battery | undefined> {
  if (windowsBattery && performance.now() - windowsBattery.at < WINDOWS_BATTERY_MS) return windowsBattery.value
  // A failed read is kept for the minute too, so a machine where it fails is not asked every few seconds.
  const value = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_POWER_STATUS], { timeout: 10_000, windowsHide: true })
    .then(({ stdout }) => parseWindowsPowerStatus(stdout), () => undefined)
  windowsBattery = { at: performance.now(), value }
  return value
}

// PowerStatus's enums, which ConvertTo-Json writes as numbers (and as names under -EnumsAsStrings).
const POWER_LINE: Record<string, "offline" | "online"> = { "0": "offline", Offline: "offline", "1": "online", Online: "online" }
const CHARGING_FLAG = 8
const NO_BATTERY_FLAG = 128

/**
 * `[System.Windows.Forms.SystemInformation]::PowerStatus` as JSON: PowerLineStatus (0 offline, 1 online, 255
 * unknown), BatteryChargeStatus (flags: 8 charging, 128 no battery, 255 unknown), BatteryLifePercent (0 to 1)
 * and BatteryLifeRemaining (seconds, -1 while on power or unknown). Windows gives no time to full.
 */
export function parseWindowsPowerStatus(text: string): Battery | undefined {
  let s: Record<string, unknown>
  try { s = JSON.parse(text.trim()) } catch { return undefined }
  if (!s || typeof s !== "object") return undefined
  const flags = typeof s.BatteryChargeStatus === "number" ? s.BatteryChargeStatus
    : String(s.BatteryChargeStatus ?? "").split(/,\s*/).reduce((t, n) => t | ({ High: 1, Low: 2, Critical: 4, Charging: 8, NoSystemBattery: 128, Unknown: 255 }[n] ?? 0), 0)
  const share = Number(s.BatteryLifePercent)
  const line = POWER_LINE[String(s.PowerLineStatus)]
  if (flags === 255 || flags & NO_BATTERY_FLAG || !line || !Number.isFinite(share) || share < 0 || share > 1) return undefined
  const state: BatteryState = line === "offline" ? "discharging" : flags & CHARGING_FLAG ? "charging" : share >= 1 ? "charged" : "plugged"
  const seconds = Number(s.BatteryLifeRemaining)
  return { share, state, ...(state === "discharging" && seconds > 0 ? { minutesLeft: Math.round(seconds / 60) } : {}) }
}

async function readPmset(): Promise<Battery | undefined> {
  const { stdout } = await run("/usr/bin/pmset", ["-g", "batt"], { timeout: 2_000 })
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

// THE MEMORY (2026-12-20), as the system itself judges it, never os.freemem(): macOS counts its file cache as
// used, so a healthy Mac reads a few hundred MB free out of 24 GB, and a Mac deep in swap reads the same. What
// the row needs is how hard the machine is pressed, and whether that is costing it anything right now.
//
// - macOS answers in one `sysctl` (a few ms): the kernel's free percentage (`kern.memorystatus_level`, what
//   `memory_pressure` prints), its pressure level (`kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning,
//   4 critical, what Activity Monitor colors its graph by), the swap file (`vm.swapusage`) and the pages moved
//   through swap since boot each way because memory ran short: the pages read back
//   (`vm.compressor.swapper.swapins_pressure`) and the pages written out (`swapouts_pressure`). Not
//   `swapouts_total`, which also counts what macOS writes out on a calm machine: memory nobody has touched in
//   a long while (the scavenger), memory an app gave up itself, and the writes made during a dark wake. And
//   not `swapins_total` (what `vm_stat` prints as Swapins), which also counts what macOS reads back while it
//   tidies the swap file itself, moving live pages out of a file it is about to give back (`swapins_reclaim`):
//   on a Mac two weeks into heavy swap it was a fifth of every read, and either would make a calm Mac read as
//   swapping.
// - Linux reads `/proc/meminfo` (MemAvailable, the kernel's own estimate of what can be had without
//   swapping), `/proc/vmstat` (pswpin and pswpout) and, where the kernel has it, `/proc/pressure/memory`.
// - Windows takes os.totalmem() and os.freemem(), which there is the available memory (standby pages
//   included), and nothing more: swap or pressure would need PowerShell, a second per ask.
//
// Swap USED is not the alarm. It stays full for days after the pressure that filled it has passed, because
// macOS reads a page back only when something touches it. Whether the machine is swapping NOW is the rate
// of pages moved through swap between two reads, both ways: reading pages back is what stalls the app that
// wanted them, and writing them out is the machine evicting what it will want back, which is how a swap storm
// starts before anything has been read. The rates are taken the same way as the processor's: the last ask's
// while Settings asks every few seconds, or a quarter second's on the first ask after a pause. Asks that
// overlap share one read.
const SWAP_SPAN_MS = 250
const SWAP_FRESH_MS = 30_000

/** Bytes moved through swap since boot, read back (`in`) and written out (`out`): what the rates come from. */
export type SwapCounters = { in?: number; out?: number }

/** One read of the memory: what the row shows, and the swap counters its rates are worked out from. */
export type MemoryRead = { memory: Omit<Memory, "swapInPerSec" | "swapOutPerSec">; swap: SwapCounters; at: number }

/**
 * The memory as one reader sees it, with the swap rates worked out between its reads: each sampler keeps its
 * own last counters, so a test can drive one over a reader of its own. Asks that overlap share one read.
 */
export function memorySampler(read: () => Promise<MemoryRead | undefined>): () => Promise<Memory | undefined> {
  let lastSwap: { at: number; swap: SwapCounters } | undefined
  let lastRates: { in?: number; out?: number } = {}
  let inFlight: Promise<Memory | undefined> | undefined

  async function sample(): Promise<Memory | undefined> {
    let now = await read()
    if (!now) return undefined
    if (now.swap.in === undefined && now.swap.out === undefined) return now.memory
    if (!lastSwap || now.at - lastSwap.at > SWAP_FRESH_MS) {
      // A baseline this old says nothing about now, and neither do the rates worked out from it.
      lastSwap = { at: now.at, swap: now.swap }
      lastRates = {}
      await sleep(SWAP_SPAN_MS)
      now = (await read()) ?? now
    }
    // An ask inside the span (a second tab a moment after the first) gets the last rates, not ones over a few ms.
    if (now.at - lastSwap.at >= SWAP_SPAN_MS) {
      lastRates = swapRates(lastSwap, now)
      lastSwap = { at: now.at, swap: now.swap }
    }
    return {
      ...now.memory,
      ...(lastRates.in === undefined ? {} : { swapInPerSec: lastRates.in }),
      ...(lastRates.out === undefined ? {} : { swapOutPerSec: lastRates.out }),
    }
  }

  return () => {
    inFlight ??= sample().catch(() => undefined).finally(() => { inFlight = undefined })
    return inFlight
  }
}

let thisMachine: (() => Promise<Memory | undefined>) | null | undefined

/** This machine's memory as its platform judges it, or undefined where it answers nothing usable. */
export function readMemory(): Promise<Memory | undefined> {
  if (thisMachine === undefined) {
    const os = platform()
    const read = os === "darwin" ? readDarwinMemory : os === "linux" ? readLinuxMemory : os === "win32" ? readWindowsMemory : undefined
    thisMachine = read ? memorySampler(read) : null
  }
  return thisMachine ? thisMachine() : Promise.resolve(undefined)
}

/**
 * Bytes a second between two reads of one swap counter, `at` on the monotonic clock in ms. Undefined when the
 * two are not in order or the counter went back (a reboot between them, or a counter that wrapped): no rate
 * rather than a negative or enormous one.
 */
export function swapRate(prev: { at: number; bytes: number }, next: { at: number; bytes: number }): number | undefined {
  const ms = next.at - prev.at
  const bytes = next.bytes - prev.bytes
  if (!(ms > 0) || !(bytes >= 0) || !Number.isFinite(bytes)) return undefined
  return (bytes / ms) * 1000
}

/** Both directions' rates between two reads, each only where both reads counted it. */
export function swapRates(prev: { at: number; swap: SwapCounters }, next: { at: number; swap: SwapCounters }): { in?: number; out?: number } {
  const rate = (way: "in" | "out") => {
    const [a, b] = [prev.swap[way], next.swap[way]]
    return a === undefined || b === undefined ? undefined : swapRate({ at: prev.at, bytes: a }, { at: next.at, bytes: b })
  }
  const [i, o] = [rate("in"), rate("out")]
  return { ...(i === undefined ? {} : { in: i }), ...(o === undefined ? {} : { out: o }) }
}

const DARWIN_MEMORY_OIDS = ["hw.memsize", "hw.pagesize", "kern.memorystatus_level", "kern.memorystatus_vm_pressure_level", "vm.swapusage", "vm.compressor.swapper.swapins_pressure", "vm.compressor.swapper.swapins_total", "vm.compressor.swapper.swapins_reclaim", "vm.compressor.swapper.swapouts_pressure"]

async function readDarwinMemory(): Promise<MemoryRead | undefined> {
  // sysctl prints every name it knows and exits 1 when one is missing (an older macOS without the swapper's
  // counter), so the output is read either way and each value stands on its own.
  const stdout = await run("/usr/sbin/sysctl", DARWIN_MEMORY_OIDS, { timeout: 2_000 })
    .then(({ stdout }) => stdout, (e: { stdout?: string }) => e.stdout ?? "")
  const parsed = parseDarwinMemory(stdout)
  return parsed && { ...parsed, at: performance.now() }
}

const DARWIN_PRESSURE: Record<string, MemoryPressure> = { "1": "normal", "2": "warning", "4": "critical" }
const SIZE_UNIT: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }

/**
 * The pages read back from swap because memory ran short. `swapins_pressure` where macOS splits the reads by
 * cause; where a release names the total and the reclaim reads but not the pressure ones, the total less the
 * reclaim; and nothing where it names only the total, since a count that includes the swap file's own
 * tidying turns a calm Mac red, and no reading is better than that one (the swap-outs stop the same way).
 */
function darwinPressureSwapIns(int: (name: string) => number | undefined): number | undefined {
  const pressure = int("vm.compressor.swapper.swapins_pressure")
  if (pressure !== undefined) return pressure
  const total = int("vm.compressor.swapper.swapins_total")
  const reclaim = int("vm.compressor.swapper.swapins_reclaim")
  return total !== undefined && reclaim !== undefined && total >= reclaim ? total - reclaim : undefined
}

/**
 * `sysctl hw.memsize hw.pagesize kern.memorystatus_level kern.memorystatus_vm_pressure_level vm.swapusage
 * vm.compressor.swapper.swapins_pressure vm.compressor.swapper.swapins_total vm.compressor.swapper.swapins_reclaim
 * vm.compressor.swapper.swapouts_pressure`, as macOS prints it:
 *
 *   hw.memsize: 25769803776
 *   hw.pagesize: 16384
 *   kern.memorystatus_level: 50
 *   kern.memorystatus_vm_pressure_level: 1
 *   vm.swapusage: total = 11264.00M  used = 9717.12M  free = 1546.88M  (encrypted)
 *   vm.compressor.swapper.swapins_pressure: 140527072
 *   vm.compressor.swapper.swapins_total: 180751930
 *   vm.compressor.swapper.swapins_reclaim: 40556542
 *   vm.compressor.swapper.swapouts_pressure: 269890722
 *
 * The two swap counts are in pages (16 KiB on Apple silicon, 4 KiB on Intel). Undefined without the size and the
 * free percentage, the two the row cannot stand without; each of the rest is left out when it is missing.
 */
export function parseDarwinMemory(text: string): Omit<MemoryRead, "at"> | undefined {
  const values = new Map<string, string>()
  for (const line of text.split("\n")) {
    const m = /^([\w.]+):\s*(.*)$/.exec(line.trim())
    if (m) values.set(m[1]!, m[2]!.trim())
  }
  const int = (name: string) => {
    const v = values.get(name)
    return v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined
  }
  const totalBytes = int("hw.memsize")
  const level = int("kern.memorystatus_level")
  if (!totalBytes || level === undefined || level > 100) return undefined
  const pressure = DARWIN_PRESSURE[values.get("kern.memorystatus_vm_pressure_level") ?? ""]
  const size = (field: string) => {
    const m = new RegExp(`${field}\\s*=\\s*([\\d.]+)([BKMGT])`).exec(values.get("vm.swapusage") ?? "")
    return m ? Number(m[1]) * SIZE_UNIT[m[2]!]! : undefined
  }
  const swapTotalBytes = size("total")
  const swapUsedBytes = size("used")
  const pageSize = int("hw.pagesize")
  const swapIns = darwinPressureSwapIns(int)
  const swapOuts = int("vm.compressor.swapper.swapouts_pressure")
  return {
    memory: {
      freeShare: level / 100,
      totalBytes,
      ...(pressure ? { pressure } : {}),
      ...(swapTotalBytes !== undefined && swapUsedBytes !== undefined ? { swapUsedBytes, swapTotalBytes } : {}),
    },
    swap: {
      ...(pageSize && swapIns !== undefined ? { in: swapIns * pageSize } : {}),
      ...(pageSize && swapOuts !== undefined ? { out: swapOuts * pageSize } : {}),
    },
  }
}

// Linux counts pswpin and pswpout in pages of the kernel's page size: 4 KiB on x86, and 4, 16 or 64 KiB on ARM. `getconf`
// says which, once; a machine where it does not answer is taken as 4 KiB.
let linuxPageSize: Promise<number> | undefined

async function readLinuxMemory(): Promise<MemoryRead | undefined> {
  linuxPageSize ??= run("getconf", ["PAGESIZE"], { timeout: 2_000 })
    .then(({ stdout }) => Number(stdout.trim()) || 4096, () => 4096)
  const read = (path: string) => readFile(path, "utf8").catch(() => undefined)
  const [meminfo, vmstat, pressure, pageSize] = await Promise.all([read("/proc/meminfo"), read("/proc/vmstat"), read("/proc/pressure/memory"), linuxPageSize])
  const parsed = meminfo === undefined ? undefined : parseLinuxMemory(meminfo, vmstat, pressure, pageSize)
  return parsed && { ...parsed, at: performance.now() }
}

// Pressure stall information's `some` line is the share of the last ten seconds in which at least one task
// waited on memory, and `full` the share in which every runnable task did. A few percent of `some` is a busy
// machine reclaiming its cache; a tenth of the time is work held up, and any lasting `full` is the machine
// stalled outright, which is when a desktop stops answering.
const PSI_SOME_WARNING = 10
const PSI_FULL_CRITICAL = 10

/**
 * `/proc/meminfo` (kB), `/proc/vmstat` and `/proc/pressure/memory`, as the Linux kernel writes them:
 *
 *   MemTotal:       16314560 kB
 *   MemAvailable:    9208116 kB
 *   SwapTotal:       2097148 kB
 *   SwapFree:        1048572 kB
 *
 *   pswpin 81234
 *   pswpout 204811
 *
 *   some avg10=0.00 avg60=0.00 avg300=0.00 total=0
 *   full avg10=0.00 avg60=0.00 avg300=0.00 total=0
 *
 * Undefined without MemTotal and MemAvailable (kernels before 3.14 lack the second). No swap configured
 * (SwapTotal 0) reads as no swap rather than an empty one, and a kernel without PSI as no pressure level.
 */
export function parseLinuxMemory(meminfo: string, vmstat: string | undefined, pressure: string | undefined, pageSize: number): Omit<MemoryRead, "at"> | undefined {
  const kb = (name: string) => {
    const m = new RegExp(`^${name}:\\s*(\\d+)\\s*kB`, "m").exec(meminfo)
    return m ? Number(m[1]) * 1024 : undefined
  }
  const totalBytes = kb("MemTotal")
  const available = kb("MemAvailable")
  if (!totalBytes || available === undefined) return undefined
  const swapTotal = kb("SwapTotal")
  const swapFree = kb("SwapFree")
  const avg10 = (kind: "some" | "full") => {
    const m = pressure && new RegExp(`^${kind}\\s+avg10=([\\d.]+)`, "m").exec(pressure)
    return m ? Number(m[1]) : undefined
  }
  const some = avg10("some")
  const full = avg10("full")
  const level: MemoryPressure | undefined = some === undefined ? undefined
    : (full ?? 0) >= PSI_FULL_CRITICAL ? "critical"
    : some >= PSI_SOME_WARNING ? "warning"
    : "normal"
  const pages = (name: string) => {
    const m = vmstat && new RegExp(`^${name}\\s+(\\d+)`, "m").exec(vmstat)
    return m ? Number(m[1]) * pageSize : undefined
  }
  const swapIn = pages("pswpin")
  const swapOut = pages("pswpout")
  return {
    memory: {
      freeShare: Math.min(1, Math.max(0, available / totalBytes)),
      totalBytes,
      ...(level ? { pressure: level } : {}),
      ...(swapTotal && swapFree !== undefined ? { swapUsedBytes: Math.max(0, swapTotal - swapFree), swapTotalBytes: swapTotal } : {}),
    },
    swap: { ...(swapIn === undefined ? {} : { in: swapIn }), ...(swapOut === undefined ? {} : { out: swapOut }) },
  }
}

async function readWindowsMemory(): Promise<MemoryRead | undefined> {
  const totalBytes = totalmem()
  if (!(totalBytes > 0)) return undefined
  return { memory: { freeShare: Math.min(1, Math.max(0, freemem() / totalBytes)), totalBytes }, swap: {}, at: performance.now() }
}

/** The disk, the processor, the memory, the battery and how long the machine has been up, read as asked. */
export async function readMachineStatus(): Promise<MachineStatus> {
  const [disk, cpuBusy, battery, memory] = await Promise.all([readDiskUsage(), readCpuBusy(), readBattery(), readMemory()])
  return { disk, uptimeSec: uptime(), cpuBusy, cpus: cpus().length, ...(battery ? { battery } : {}), ...(memory ? { memory } : {}) }
}
