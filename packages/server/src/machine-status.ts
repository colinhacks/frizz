import { statfs } from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { cpus, homedir, uptime } from "node:os"
import type { DiskUsage, MachineStatus } from "@frizz/shared"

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

/** The disk, how busy the processor is, and how long the machine has been up: the kernel's counters, read as asked. */
export async function readMachineStatus(): Promise<MachineStatus> {
  const [disk, cpuBusy] = await Promise.all([readDiskUsage(), readCpuBusy()])
  return { disk, uptimeSec: uptime(), cpuBusy, cpus: cpus().length }
}
