import { test } from "node:test"
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parsePmsetBatt, parseSysBattery, readBattery, readCpuBusy, readDiskUsage, readMachineStatus } from "./machine-status.ts"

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
  // A Mac with no battery prints the source alone.
  assert.equal(parsePmsetBatt("Now drawing from 'AC Power'\n"), undefined)
})

test("Linux's power-supply files read as the same battery", () => {
  assert.deepEqual(parseSysBattery({ capacity: "55", status: "Discharging", energy_now: "27500000", energy_full: "50000000", power_now: "11000000" }), { share: 0.55, state: "discharging", minutesLeft: 150 })
  assert.deepEqual(parseSysBattery({ capacity: "30", status: "Charging", charge_now: "1500000", charge_full: "5000000", current_now: "1750000" }), { share: 0.3, state: "charging", minutesLeft: 120 })
  assert.deepEqual(parseSysBattery({ capacity: "100", status: "Full" }), { share: 1, state: "charged" })
  assert.deepEqual(parseSysBattery({ capacity: "80", status: "Not charging", power_now: "0" }), { share: 0.8, state: "plugged" })
  assert.equal(parseSysBattery({ status: "Unknown" }), undefined)
})

test("this machine's battery, if it has one, reads in range", async () => {
  const b = await readBattery()
  if (b) assert.ok(b.share >= 0 && b.share <= 1 && (b.minutesLeft === undefined || b.minutesLeft > 0), JSON.stringify(b))
})
