import type { DiskUsage } from "@frizz/shared"

// THE MACHINE'S READINGS (components/MachineRows.tsx): how full the Frizz machine's disk is and how fast that
// is changing, and how busy its processor is. The server answers each ask from the kernel's counters and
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
export function diskTone(d: DiskUsage): "danger" | "accent" | undefined {
  const free = d.totalBytes > 0 ? d.freeBytes / d.totalBytes : 1
  return free <= 0.05 ? "danger" : free <= 0.15 ? "accent" : undefined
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

/** How busy the processor is, from the one-minute load average over the cores: 0 to 1, capped at 1. */
export function busyShare(load: number, cpus: number): number {
  return cpus > 0 ? Math.min(1, Math.max(0, load / cpus)) : 0
}

/** The processor ring's color: amber from three quarters busy, red from nine tenths. */
export function busyTone(share: number): "danger" | "accent" | undefined {
  return share >= 0.9 ? "danger" : share >= 0.75 ? "accent" : undefined
}

/**
 * "14 cores · load 6.8": what the ring's share is made of, for a reader who knows load averages. A null load
 * is a platform that keeps none (Windows), which is said, rather than shown as an idle 0%.
 */
export function processorLine(load: number | null, cpus: number): string {
  const cores = `${cpus} ${cpus === 1 ? "core" : "cores"}`
  return load === null ? `${cores} · load isn't reported here` : `${cores} · load ${load.toFixed(1)}`
}
