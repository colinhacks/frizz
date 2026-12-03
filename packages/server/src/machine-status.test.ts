import { test } from "node:test"
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readCpuBusy, readDiskUsage, readMachineStatus } from "./machine-status.ts"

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
