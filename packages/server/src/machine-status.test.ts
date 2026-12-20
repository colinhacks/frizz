import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseDarwinMemory, parseLinuxMemory, parsePmsetBatt, parseWindowsPowerStatus, parseSysBattery, readBattery, readMemory, readSysBattery, readCpuBusy, readDiskUsage, readMachineStatus, memorySampler, swapRate, swapRates, type MemoryRead } from "./machine-status.ts"

test("a folder whose file system cannot be read gives no disk reading rather than an error", async () => {
  assert.equal(await readDiskUsage(join(tmpdir(), "frizz-no-such-folder", String(process.pid))), undefined)
  const disk = await readDiskUsage(tmpdir())
  assert.ok(disk && disk.totalBytes > 0 && disk.freeBytes >= 0 && disk.freeBytes <= disk.totalBytes)
})

test("the processor reads as a share of its cores' time, between 0 and 1", async () => {
  const first = await readCpuBusy()
  // Spin one core for a moment so the second reading spans real work.
  const until = Date.now() + 300
  while (Date.now() < until);
  const second = await readCpuBusy()
  for (const busy of [first, second]) assert.ok(busy === undefined || (busy >= 0 && busy <= 1), String(busy))
  const status = await readMachineStatus()
  assert.ok(status.uptimeSec > 0 && status.cpus >= 0)
})

test("asks that overlap share one processor sample", async () => {
  const [a, b] = await Promise.all([readCpuBusy(), readCpuBusy()])
  assert.equal(a, b)
})

test("pmset's battery line reads as a share, a state and the time left", () => {
  const batt = (source: string, rest: string) => `Now drawing from '${source}'\n -InternalBattery-0 (id=22413411)\t${rest} present: true\n`
  assert.deepEqual(parsePmsetBatt(batt("Battery Power", "98%; discharging; 3:57 remaining")), { share: 0.98, state: "discharging", minutesLeft: 237 })
  assert.deepEqual(parsePmsetBatt(batt("Battery Power", "64%; discharging; (no estimate)")), { share: 0.64, state: "discharging" })
  assert.deepEqual(parsePmsetBatt(batt("AC Power", "41%; charging; 1:20 remaining")), { share: 0.41, state: "charging", minutesLeft: 80 })
  assert.deepEqual(parsePmsetBatt(batt("AC Power", "96%; finishing charge; 0:12 remaining")), { share: 0.96, state: "charging", minutesLeft: 12 })
  assert.deepEqual(parsePmsetBatt(batt("AC Power", "80%; AC attached; not charging")), { share: 0.8, state: "plugged" })
  assert.deepEqual(parsePmsetBatt(batt("AC Power", "100%; charged; 0:00 remaining")), { share: 1, state: "charged" })
  assert.deepEqual(parsePmsetBatt("Now drawing from 'UPS Power'\n -InternalBattery-0 (id=1)\t70%; discharging; 2:05 remaining present: true\n -ExternalUPS-1\t90%; discharging; (no estimate)\n"), { share: 0.7, state: "discharging", minutesLeft: 125 })
  // A Mac with no battery prints the source alone.
  assert.equal(parsePmsetBatt("Now drawing from 'AC Power'\n"), undefined)
})

test("Linux's power-supply files read as the same battery", () => {
  assert.deepEqual(parseSysBattery([{ capacity: "55", status: "Discharging", energy_now: "27500000", energy_full: "50000000", power_now: "11000000" }]), { share: 0.55, state: "discharging", minutesLeft: 150 })
  assert.deepEqual(parseSysBattery([{ capacity: "30", status: "Charging", charge_now: "1500000", charge_full: "5000000", current_now: "1750000" }]), { share: 0.3, state: "charging", minutesLeft: 120 })
  assert.deepEqual(parseSysBattery([{ capacity: "100", status: "Full" }]), { share: 1, state: "charged" })
  assert.deepEqual(parseSysBattery([{ capacity: "80", status: "Not charging", power_now: "0" }]), { share: 0.8, state: "plugged" })
  assert.equal(parseSysBattery([{ status: "Unknown" }]), undefined)
  assert.equal(parseSysBattery([]), undefined)
})

test("Linux reads every pack together, whatever order they are listed in", () => {
  // A full 24 Wh pack beside a 72 Wh pack at 2% powering the laptop: the machine is at 26.5% and draining.
  const full = { capacity: "100", status: "Full", energy_now: "24000000", energy_full: "24000000", power_now: "0" }
  const draining = { capacity: "2", status: "Discharging", energy_now: "1440000", energy_full: "72000000", power_now: "12000000" }
  const expected = { share: 0.265, state: "discharging", minutesLeft: 127 }
  assert.deepEqual(parseSysBattery([full, draining]), expected)
  assert.deepEqual(parseSysBattery([draining, full]), expected)
  // Without energy figures the percents are averaged.
  assert.deepEqual(parseSysBattery([{ capacity: "100", status: "Full" }, { capacity: "50", status: "Full" }]), { share: 0.75, state: "charged" })
})

test("Linux keeps the estimate when the rate is measured as current beside energy counters", () => {
  // A Smart Battery: energy and charge counters, current but no power.
  const sbs = { capacity: "55", status: "Discharging", energy_now: "27500000", energy_full: "50000000", charge_now: "2750000", charge_full: "5000000", current_now: "-1100000" }
  assert.deepEqual(parseSysBattery([sbs]), { share: 0.55, state: "discharging", minutesLeft: 150 })
})

test("Linux gives no estimate when a pack that is charging reports no rate", () => {
  const pack = { capacity: "50", status: "Charging", charge_now: "2000000", charge_full: "4000000", current_now: "2000000" }
  assert.deepEqual(parseSysBattery([pack, pack]), { share: 0.5, state: "charging", minutesLeft: 60 })
  assert.deepEqual(parseSysBattery([pack, { ...pack, current_now: undefined }]), { share: 0.5, state: "charging" })
})

test("an Unknown Linux status is on power only when a supply says so", () => {
  const unknown = { capacity: "12", status: "Unknown" }
  assert.deepEqual(parseSysBattery([unknown], true), { share: 0.12, state: "plugged" })
  assert.deepEqual(parseSysBattery([unknown], false), { share: 0.12, state: "discharging" })
  assert.equal(parseSysBattery([unknown]), undefined)
  // A status that could not be read is the same as Unknown.
  assert.equal(parseSysBattery([{ capacity: "12" }]), undefined)
})

test("this machine's battery, if it has one, reads in range", async () => {
  const b = await readBattery()
  if (b) assert.ok(b.share >= 0 && b.share <= 1 && (b.minutesLeft === undefined || b.minutesLeft > 0), JSON.stringify(b))
})

test("a USB-C supply online through programmable power (online=2) counts as on power", async () => {
  const root = mkdtempSync(join(tmpdir(), "frizz-power-supply-"))
  const supply = (name: string, files: Record<string, string>) => {
    mkdirSync(join(root, name))
    for (const [f, v] of Object.entries(files)) writeFileSync(join(root, name, f), `${v}\n`)
  }
  try {
    supply("BAT0", { type: "Battery", capacity: "8", status: "Unknown" })
    supply("hidpp_battery_0", { type: "Battery", scope: "Device", capacity: "90", status: "Discharging" })
    supply("ucsi-source-psy-USBC000:001", { type: "USB", online: "2" })
    assert.deepEqual(await readSysBattery(root), { share: 0.08, state: "plugged" })
    writeFileSync(join(root, "ucsi-source-psy-USBC000:001", "online"), "0\n")
    assert.deepEqual(await readSysBattery(root), { share: 0.08, state: "discharging" })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("Windows' power status reads as the same battery", () => {
  const status = (line: number | string, flags: number | string, pct: number, seconds = -1) => JSON.stringify({ PowerLineStatus: line, BatteryChargeStatus: flags, BatteryFullLifetime: -1, BatteryLifePercent: pct, BatteryLifeRemaining: seconds })
  assert.deepEqual(parseWindowsPowerStatus(status(0, 1, 0.62, 14_220)), { share: 0.62, state: "discharging", minutesLeft: 237 })
  assert.deepEqual(parseWindowsPowerStatus(status(0, 2, 0.12)), { share: 0.12, state: "discharging" })
  assert.deepEqual(parseWindowsPowerStatus(status(1, 9, 0.41)), { share: 0.41, state: "charging" })
  assert.deepEqual(parseWindowsPowerStatus(status(1, 1, 0.8)), { share: 0.8, state: "plugged" })
  assert.deepEqual(parseWindowsPowerStatus(status(1, 1, 1)), { share: 1, state: "charged" })
  // As names, under ConvertTo-Json -EnumsAsStrings.
  assert.deepEqual(parseWindowsPowerStatus(status("Online", "High, Charging", 0.9)), { share: 0.9, state: "charging" })
  // A desktop with no battery, and readings Windows cannot make.
  assert.equal(parseWindowsPowerStatus(status(1, 128, 1)), undefined)
  assert.equal(parseWindowsPowerStatus(status(255, 255, 1)), undefined)
  assert.equal(parseWindowsPowerStatus(""), undefined)
})

const MiB = 1024 ** 2
const GiB = 1024 ** 3

test("macOS's sysctl reads as the kernel's free share, its pressure level, the swap file and the swap counters", () => {
  const sysctl = (level = "50", pressure = "1") => [
    "hw.memsize: 25769803776",
    "hw.pagesize: 16384",
    `kern.memorystatus_level: ${level}`,
    `kern.memorystatus_vm_pressure_level: ${pressure}`,
    "vm.swapusage: total = 11264.00M  used = 9717.12M  free = 1546.88M  (encrypted)",
    "vm.compressor.swapper.swapins_pressure: 1000",
    "vm.compressor.swapper.swapins_total: 1400",
    "vm.compressor.swapper.swapins_reclaim: 400",
    "vm.compressor.swapper.swapouts_pressure: 3000",
    "",
  ].join("\n")
  assert.deepEqual(parseDarwinMemory(sysctl()), {
    memory: { freeShare: 0.5, totalBytes: 24 * GiB, pressure: "normal", swapUsedBytes: 9717.12 * MiB, swapTotalBytes: 11264 * MiB },
    swap: { in: 1000 * 16384, out: 3000 * 16384 },
  })
  assert.equal(parseDarwinMemory(sysctl("18", "2"))?.memory.pressure, "warning")
  assert.equal(parseDarwinMemory(sysctl("4", "4"))?.memory.pressure, "critical")
  // No swap file yet: macOS prints zeros, which is an empty swap, not a missing one.
  assert.deepEqual(parseDarwinMemory("hw.memsize: 17179869184\nkern.memorystatus_level: 81\nvm.swapusage: total = 0.00M  used = 0.00M  free = 0.00M  (encrypted)\n")?.memory,
    { freeShare: 0.81, totalBytes: 16 * GiB, swapUsedBytes: 0, swapTotalBytes: 0 })
  // An older macOS without the swapper's counters (sysctl prints the error on stderr and the rest here).
  const noCounter = parseDarwinMemory("hw.memsize: 8589934592\nhw.pagesize: 4096\nkern.memorystatus_level: 30\n")
  assert.deepEqual(noCounter, { memory: { freeShare: 0.3, totalBytes: 8 * GiB }, swap: {} })
})

test("macOS counts only the swap-ins pressure forced, and swap-file tidying keeps the row calm", async () => {
  const head = "hw.memsize: 25769803776\nhw.pagesize: 16384\nkern.memorystatus_level: 50\nkern.memorystatus_vm_pressure_level: 1\n"
  const counters = (pressure: number | undefined, total: number, reclaim: number | undefined) => head +
    (pressure === undefined ? "" : `vm.compressor.swapper.swapins_pressure: ${pressure}\n`) +
    `vm.compressor.swapper.swapins_total: ${total}\n` +
    (reclaim === undefined ? "" : `vm.compressor.swapper.swapins_reclaim: ${reclaim}\n`) +
    "vm.compressor.swapper.swapouts_pressure: 500\n"
  // A release that names the reclaim reads but not the pressure ones: the total less the reclaim.
  assert.deepEqual(parseDarwinMemory(counters(undefined, 1400, 400))?.swap, { in: 1000 * 16384, out: 500 * 16384 })
  // One that names only the total: no swap-in count rather than one that includes the tidying.
  assert.deepEqual(parseDarwinMemory(counters(undefined, 1400, undefined))?.swap, { out: 500 * 16384 })

  // The swap file being tidied: 64 MiB of reclaim reads in a second, and not one page pressure forced.
  const reads = [counters(1000, 1400, 400), counters(1000, 1400 + 4096, 400 + 4096)]
  let at = 0
  const sample = memorySampler(async () => {
    const parsed = parseDarwinMemory(reads[Math.min(at / 1000, reads.length - 1)]!)!
    const read = { ...parsed, at }
    at += 1000
    return read
  })
  const m = await sample()
  assert.equal(m?.swapInPerSec, 0, JSON.stringify(m))
  assert.equal(m?.swapOutPerSec, 0, JSON.stringify(m))
})

test("macOS's reading is undefined without the size or the free share", () => {
  assert.equal(parseDarwinMemory(""), undefined)
  assert.equal(parseDarwinMemory("sysctl: unknown oid 'kern.memorystatus_level'\n"), undefined)
  assert.equal(parseDarwinMemory("hw.memsize: 25769803776\n"), undefined)
  assert.equal(parseDarwinMemory("hw.memsize: 0\nkern.memorystatus_level: 50\n"), undefined)
  assert.equal(parseDarwinMemory("hw.memsize: 25769803776\nkern.memorystatus_level: 250\n"), undefined)
  assert.equal(parseDarwinMemory("<html>not sysctl</html>"), undefined)
})

const MEMINFO = "MemTotal:       16314560 kB\nMemFree:          512000 kB\nMemAvailable:    4078640 kB\nBuffers:          100000 kB\nSwapTotal:       2097152 kB\nSwapFree:        1048576 kB\n"
const psi = (some: number, full: number) => `some avg10=${some.toFixed(2)} avg60=0.00 avg300=0.00 total=1\nfull avg10=${full.toFixed(2)} avg60=0.00 avg300=0.00 total=1\n`

test("Linux reads MemAvailable, the swap, pswpin, pswpout and the pressure stall share", () => {
  assert.deepEqual(parseLinuxMemory(MEMINFO, "pgpgin 1\npswpin 300\npswpout 900\n", psi(0.4, 0), 4096), {
    memory: { freeShare: 0.25, totalBytes: 16314560 * 1024, pressure: "normal", swapUsedBytes: 1024 * MiB, swapTotalBytes: 2 * GiB },
    swap: { in: 300 * 4096, out: 900 * 4096 },
  })
  assert.equal(parseLinuxMemory(MEMINFO, undefined, psi(22, 1), 4096)?.memory.pressure, "warning")
  assert.equal(parseLinuxMemory(MEMINFO, undefined, psi(60, 31), 4096)?.memory.pressure, "critical")
  // A kernel without PSI, and one with no swap configured.
  const bare = parseLinuxMemory(MEMINFO.replace(/SwapTotal:.*\n/, "SwapTotal: 0 kB\n").replace(/SwapFree:.*\n/, "SwapFree: 0 kB\n"), "pswpin 0\n", undefined, 16384)
  assert.deepEqual(bare, { memory: { freeShare: 0.25, totalBytes: 16314560 * 1024 }, swap: { in: 0 } })
})

test("Linux's reading is undefined without MemTotal and MemAvailable", () => {
  assert.equal(parseLinuxMemory("", undefined, undefined, 4096), undefined)
  assert.equal(parseLinuxMemory("MemTotal: 16314560 kB\nMemFree: 512000 kB\n", undefined, undefined, 4096), undefined)
  assert.equal(parseLinuxMemory("garbage\n\u0000\n", "pswpin x\n", "some nonsense\n", 4096), undefined)
})

test("a swap rate is bytes a second between two reads, and nothing when the counter goes back", () => {
  assert.equal(swapRate({ at: 1_000, bytes: 0 }, { at: 3_000, bytes: 32 * MiB }), 16 * MiB)
  assert.equal(swapRate({ at: 1_000, bytes: 5 * MiB }, { at: 1_250, bytes: 5 * MiB }), 0)
  // A reboot between the two reads, a clock that did not move, and a reading out of order.
  assert.equal(swapRate({ at: 1_000, bytes: 900 * MiB }, { at: 4_000, bytes: 1 * MiB }), undefined)
  assert.equal(swapRate({ at: 1_000, bytes: 0 }, { at: 1_000, bytes: MiB }), undefined)
  assert.equal(swapRate({ at: 2_000, bytes: 0 }, { at: 1_000, bytes: MiB }), undefined)
})

test("both directions are rated, each only where both reads counted it", () => {
  // Writing out with nothing read back: a machine evicting pages, which reads as swapping too (web side).
  assert.deepEqual(swapRates({ at: 0, swap: { in: 5 * MiB, out: 0 } }, { at: 2_000, swap: { in: 5 * MiB, out: 24 * MiB } }), { in: 0, out: 12 * MiB })
  assert.deepEqual(swapRates({ at: 0, swap: { in: 0 } }, { at: 1_000, swap: { in: MiB, out: 9 * MiB } }), { in: MiB })
  assert.deepEqual(swapRates({ at: 0, swap: {} }, { at: 1_000, swap: {} }), {})
})

test("this machine's memory, if the platform answers, reads in range, and overlapping asks share one read", async () => {
  const [a, b] = await Promise.all([readMemory(), readMemory()])
  assert.deepEqual(a, b)
  if (a) {
    assert.ok(a.freeShare >= 0 && a.freeShare <= 1 && a.totalBytes > 0, JSON.stringify(a))
    assert.ok(a.swapInPerSec === undefined || a.swapInPerSec >= 0, JSON.stringify(a))
    assert.ok(a.swapOutPerSec === undefined || a.swapOutPerSec >= 0, JSON.stringify(a))
    assert.ok(a.swapUsedBytes === undefined || (a.swapTotalBytes !== undefined && a.swapUsedBytes <= a.swapTotalBytes + 1), JSON.stringify(a))
  }
  // Capacity and pressure are what every macOS and Linux answers. The swap counters are not (a container
  // without /proc/vmstat, a macOS without the swapper's counters), so their rates are checked above only when
  // present, and the fixture below is what requires both.
  if (process.platform === "darwin" || process.platform === "linux") assert.ok(a, "macOS and Linux always give a reading")
  const status = await readMachineStatus()
  assert.deepEqual(Object.keys(status.memory ?? {}).length > 0, a !== undefined)
})

test("a reader that counts both ways gives both rates between its reads, and a second ask in the span reuses them", async () => {
  const GiB24 = 24 * GiB
  const reads: MemoryRead[] = [
    { memory: { freeShare: 0.4, totalBytes: GiB24 }, swap: { in: 10 * MiB, out: 50 * MiB }, at: 0 },
    { memory: { freeShare: 0.4, totalBytes: GiB24 }, swap: { in: 12 * MiB, out: 56 * MiB }, at: 1_000 },
    { memory: { freeShare: 0.39, totalBytes: GiB24 }, swap: { in: 12 * MiB, out: 56 * MiB }, at: 1_100 },
  ]
  let i = 0
  const sample = memorySampler(async () => reads[Math.min(i++, reads.length - 1)])
  const first = await sample()
  assert.deepEqual(first, { freeShare: 0.4, totalBytes: GiB24, swapInPerSec: 2 * MiB, swapOutPerSec: 6 * MiB })
  // 100ms later: inside the span, so the rates are the last ones rather than zero over a sliver.
  assert.deepEqual(await sample(), { freeShare: 0.39, totalBytes: GiB24, swapInPerSec: 2 * MiB, swapOutPerSec: 6 * MiB })
  // A reader with no swap counters gives the capacity alone.
  const bare = memorySampler(async () => ({ memory: { freeShare: 0.5, totalBytes: GiB24 }, swap: {}, at: 0 }))
  assert.deepEqual(await bare(), { freeShare: 0.5, totalBytes: GiB24 })
})
