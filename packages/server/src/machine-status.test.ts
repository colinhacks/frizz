import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parsePmsetBatt, parseWindowsPowerStatus, parseSysBattery, readBattery, readSysBattery, readCpuBusy, readDiskUsage, readMachineStatus } from "./machine-status.ts"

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
