import { test } from "node:test"
import assert from "node:assert/strict"
import { readMachineStatus } from "./machine-status.ts"

test("the machine reading has the home disk, the uptime and the cores, and a load where the platform keeps one", async () => {
  const here = await readMachineStatus("darwin")
  assert.ok(here.disk.totalBytes > 0 && here.disk.freeBytes > 0 && here.disk.freeBytes <= here.disk.totalBytes)
  assert.ok(here.uptimeSec > 0 && here.cpus > 0)
  assert.equal(typeof here.load, "number")
})

test("Windows keeps no load average, so its load is null rather than Node's zeros", async () => {
  const windows = await readMachineStatus("win32")
  assert.equal(windows.load, null)
  assert.ok(windows.disk.totalBytes > 0, "the disk and the rest are still read")
})
