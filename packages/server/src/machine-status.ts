import { statfs } from "node:fs/promises"
import { availableParallelism, homedir, loadavg, uptime } from "node:os"
import type { DiskUsage, MachineStatus } from "@frizz/shared"

/**
 * How full the disk holding the home folder is: where Frizz keeps its data and where the projects usually
 * live, so it is the disk that runs out. One statfs call (about a microsecond), answered by the operating
 * system's own counters, so Settings can ask every few seconds while it is open and nothing runs otherwise.
 *
 * Free is `bavail`, what a user process may still write, which is what `df` and Finder call available. Used
 * is everything else: on APFS the volumes of one container share its free space, so the home volume's own
 * `blocks - bfree` would leave out the system volume and the snapshots that fill the same disk.
 */
export async function readDiskUsage(path = homedir()): Promise<DiskUsage> {
  const s = await statfs(path)
  return { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize, readAt: Date.now() }
}

/** The disk, with how long the machine has been up and how busy it is: the kernel's counters, read as asked. */
export async function readMachineStatus(): Promise<MachineStatus> {
  return { disk: await readDiskUsage(), uptimeSec: uptime(), load: loadavg()[0] ?? 0, cpus: availableParallelism() }
}
