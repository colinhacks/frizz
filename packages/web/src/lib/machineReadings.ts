import type { Battery, DiskUsage, Memory } from "@frizz/shared"
import { formatElapsedMinutes } from "./durationLabels.ts"
import type { LevelTone } from "./levelTone.ts"

// THE MACHINE'S READINGS (components/MachineRows.tsx): how full the Frizz machine's disk is and how fast that
// is changing, how busy its processor is, and how hard its memory is pressed. The server answers each ask from the kernel's counters and
// keeps nothing, so the rate is worked out here, from the readings this page took while Settings was open.

/** How often Settings asks while it is open. */
export const DISK_POLL_MS = 3_000
/** The rate is measured over the readings of the last minute… */
const RATE_WINDOW_MS = 60_000
/** …and only once they span this much, so the first two readings cannot claim a trend. */
const RATE_MIN_SPAN_MS = 15_000
/** Below this, per minute, the disk reads as steady: logs and caches write a few megabytes all the time. */
const STEADY_BYTES_PER_MIN = 10e6

/** Decimal units, as Finder and `df -H` count them: "494 GB", "54.2 GB", "820 MB", "1.21 TB". */
export function formatBytes(bytes: number): string {
  const units: [number, string][] = [[1e12, "TB"], [1e9, "GB"], [1e6, "MB"], [1e3, "KB"]]
  for (const [size, unit] of units) {
    if (bytes >= size) {
      const value = bytes / size
      return `${value >= 100 ? Math.round(value) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`
    }
  }
  return `${Math.round(bytes)} B`
}

export function usedFraction(d: DiskUsage): number {
  return d.totalBytes > 0 ? (d.totalBytes - d.freeBytes) / d.totalBytes : 0
}

/** The bar's color, by what is left, in the usage card's tones: amber with 15% left, red with 5%. */
export function diskTone(d: DiskUsage): LevelTone | undefined {
  const free = d.totalBytes > 0 ? d.freeBytes / d.totalBytes : 1
  return free <= 0.05 ? "danger" : free <= 0.15 ? "attention" : undefined
}

/** Keep the readings the rate needs: the newest, and those within the window before it. */
export function keepReadings(readings: readonly DiskUsage[], next: DiskUsage): DiskUsage[] {
  const last = readings.at(-1)
  if (last && last.readAt === next.readAt) return [...readings]
  return [...readings, next].filter((r) => r.readAt >= next.readAt - RATE_WINDOW_MS)
}

/** Bytes of new use per minute (negative when space is freed), or undefined before there is enough to say. */
export function fillRate(readings: readonly DiskUsage[]): number | undefined {
  const first = readings[0]
  const last = readings.at(-1)
  if (!first || !last || last.readAt - first.readAt < RATE_MIN_SPAN_MS) return undefined
  return ((first.freeBytes - last.freeBytes) / (last.readAt - first.readAt)) * 60_000
}

/** A rate to two figures, as a glance wants it: "2.3 GB", "120 MB", "14 MB". */
function formatRate(bytes: number): string {
  for (const [size, unit] of [[1e12, "TB"], [1e9, "GB"], [1e6, "MB"]] as const) {
    if (bytes >= size) return `${Number((bytes / size).toPrecision(2))} ${unit}`
  }
  return `${Math.round(bytes / 1e3)} KB`
}

/**
 * The line under the name: "54.2 GB free of 494 GB". While the disk is filling or freeing, the trend takes
 * the total's place ("54.2 GB free · using 2.3 GB a minute"): the ring at the row's edge still says how
 * full it is, and the line fits a phone's row without being cut.
 */
export function diskLine(d: DiskUsage, rate: number | undefined): string {
  const free = `${formatBytes(d.freeBytes)} free`
  if (rate === undefined || Math.abs(rate) < STEADY_BYTES_PER_MIN) return `${free} of ${formatBytes(d.totalBytes)}`
  return `${free} · ${rate > 0 ? "using" : "freeing"} ${formatRate(Math.abs(rate))} a minute`
}

/** The processor ring's color: amber from three quarters busy, red from nine tenths. */
export function busyTone(share: number): LevelTone | undefined {
  return share >= 0.9 ? "danger" : share >= 0.75 ? "attention" : undefined
}

/** "10 cores": what the processor ring's share is of. */
export function coresLine(cpus: number): string {
  return `${cpus} ${cpus === 1 ? "core" : "cores"}`
}

/**
 * The battery line: "On battery · 3h 57m left", "Charging · 1h 20m to full", "Plugged in, not charging" (macOS
 * often holds the charge at 80% while plugged in, so on power is not the same as charging) or "Fully charged".
 * The state alone while the system is still working out a time.
 */
export function batteryLine(b: Battery): string {
  const time = b.minutesLeft ? formatElapsedMinutes(b.minutesLeft) : undefined
  switch (b.state) {
    case "discharging": return time ? `On battery · ${time} left` : "On battery"
    case "charging": return time ? `Charging · ${time} to full` : "Charging"
    case "plugged": return "Plugged in, not charging"
    case "charged": return "Fully charged"
  }
}

/** The battery ring's color, only while it drains: amber from a fifth left, red from a tenth. On power it is fine. */
export function batteryTone(b: Battery): LevelTone | undefined {
  if (b.state !== "discharging") return undefined
  return b.share <= 0.1 ? "danger" : b.share <= 0.2 ? "attention" : undefined
}

/**
 * Memory in the binary units the system's own tools count it in, as Activity Monitor and `free -h` do: a Mac
 * sold as 24 GB has 24 GiB, which decimal units would print as 25.8 GB. "24 GB", "9.49 GB", "512 MB".
 */
export function formatMemory(bytes: number): string {
  for (const [size, unit] of [[1024 ** 4, "TB"], [1024 ** 3, "GB"], [1024 ** 2, "MB"]] as const) {
    if (bytes >= size) return `${Number((bytes / size).toPrecision(3))} ${unit}`
  }
  return `${Math.round(bytes / 1024)} KB`
}

/** Bytes through swap a second, both ways, from which the machine reads as swapping now: below it, an old page
 *  touched now and then, or a few written out ahead of need. */
const SWAPPING_BYTES_PER_SEC = 1024 ** 2
/** …and from which it is swapping hard enough to stall what it runs. */
const HEAVY_SWAP_BYTES_PER_SEC = 16 * 1024 ** 2

/**
 * Bytes moving through swap a second, read back and written out together. Either way costs: reading back
 * stalls the app that wanted the page, and writing out is the machine evicting what it will want back, which
 * is how a swap storm starts before a single page has been read.
 */
export function swapRate(m: Memory): number {
  return (m.swapInPerSec ?? 0) + (m.swapOutPerSec ?? 0)
}

/** Whether the machine is moving pages through swap right now, rather than holding old ones there. */
export function swappingNow(m: Memory): boolean {
  return swapRate(m) >= SWAPPING_BYTES_PER_SEC
}

/** The share of memory in use, which the ring draws: the complement of what the system counts as free. */
export function memoryUsed(m: Memory): number {
  return Math.min(1, Math.max(0, 1 - m.freeShare))
}

/**
 * The memory ring's color, from the system's pressure level and the swap rate, never from swap used: a swap
 * file stays full for days after the pressure that filled it, so a calm machine with 9 GB in swap is fine.
 * Amber while under pressure or swapping, red at critical pressure or swapping hard. Where the system names
 * no pressure (Windows, a Linux kernel without PSI), amber with a tenth free and red with 5%.
 *
 * Every red reason is asked before any amber one, so a lesser alarm never hides a greater: with no pressure
 * level and 3% free, a moderate swap rate once turned the red ring amber.
 */
export function memoryTone(m: Memory): LevelTone | undefined {
  const rate = swapRate(m)
  const byFree = m.pressure === undefined
  if (m.pressure === "critical" || rate >= HEAVY_SWAP_BYTES_PER_SEC || (byFree && m.freeShare <= 0.05)) return "danger"
  if (m.pressure === "warning" || rate >= SWAPPING_BYTES_PER_SEC || (byFree && m.freeShare <= 0.1)) return "attention"
  return undefined
}

/**
 * The line under the name. Calm, what the ring is of and the swap file: "24 GB · swap 9.49 GB of 11 GB" (the
 * size alone with no swap in use, as the processor's line says "10 cores"). Swapping now, the rate takes the
 * line, as the disk's trend does: "Swapping 12.5 MB a second", in and out together (swapRate). Under pressure the state leads and the swap
 * file's size goes, so the line still fits a 390px phone's row uncut: "Under pressure · 9.49 GB swap",
 * "Heavy pressure · 9.49 GB swap".
 */
export function memoryLine(m: Memory): string {
  if (swappingNow(m)) return `Swapping ${formatMemory(swapRate(m))} a second`
  const swapped = m.swapUsedBytes ? formatMemory(m.swapUsedBytes) : undefined
  if (m.pressure === "critical" || m.pressure === "warning") {
    const state = m.pressure === "critical" ? "Heavy pressure" : "Under pressure"
    return swapped ? `${state} · ${swapped} swap` : state
  }
  const size = formatMemory(m.totalBytes)
  return swapped && m.swapTotalBytes ? `${size} · swap ${swapped} of ${formatMemory(m.swapTotalBytes)}` : size
}
