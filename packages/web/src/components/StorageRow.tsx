import { useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useSnapshot } from "valtio"
import { HardDrive } from "lucide-react"
import type { DiskUsage } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { store } from "../store.ts"
import { DISK_POLL_MS, diskLine, diskTone, fillRate, keepReadings, usedFraction } from "../lib/diskUsage.ts"
import { SettingsRow } from "./SettingsParts.tsx"

/**
 * HOW FULL THE FRIZZ MACHINE'S DISK IS, in Settings' Status group (2026-12-03). It costs nothing while nobody
 * looks: the query lives only as long as this row is mounted, which is while Settings is open, and each ask
 * is one statfs call on the server. So the trend is measured from when Settings opened, not kept in the
 * background, and the line names it once there is a minute's worth to say (lib/diskUsage.ts).
 *
 * On a phone this is the machine across the connection, not the phone: a browser cannot read its own
 * device's storage.
 */
export function StorageRow({ phone }: { phone: boolean }) {
  // The reading comes from the same machine over the same connection, so the two go down together (an update's
  // restart, a dropped network). Asked only while connected; the query would otherwise keep its last answer
  // through every failure, and the row would show a stale percent as if it were live.
  const { connection } = useSnapshot(store)
  const connected = connection === "open"
  const disk = useQuery({
    queryKey: ["diskUsage"],
    queryFn: ({ signal }) => rpc.diskUsage(undefined, { signal }),
    refetchInterval: DISK_POLL_MS,
    staleTime: 0,
    gcTime: 0,
    enabled: connected,
  })
  const [readings, setReadings] = useState<DiskUsage[]>([])
  useEffect(() => {
    if (disk.data && connected && !disk.isError) setReadings((kept) => keepReadings(kept, disk.data))
  }, [disk.data, connected, disk.isError])
  // A gap is not a minute of no change: the trend starts again once it reads again.
  useEffect(() => {
    if (!connected || disk.isError) setReadings([])
  }, [connected, disk.isError])
  const d = connected && !disk.isError ? disk.data : undefined
  const used = d ? usedFraction(d) : undefined
  const tone = d ? diskTone(d) : undefined
  // Two lines in every state, like the rows above it, so the group does not grow as the reading lands.
  const description = d ? diskLine(d, fillRate(readings))
    : !connected ? "Can't be read until it reconnects"
    : disk.isError ? "Couldn't read the disk"
    : "Reading the disk…"
  return (
    <SettingsRow
      phone={phone}
      setting="storage"
      leading={<StorageMark phone={phone} />}
      label="Storage"
      description={<span data-storage-line className="block truncate tabular-nums">{description}</span>}
      control={used === undefined ? undefined : <FullnessRing used={used} tone={tone} phone={phone} />}
    />
  )
}

const TONE_STROKE = { danger: "text-danger", accent: "text-accent" } as const

/**
 * How full, as a battery widget draws its charge: the percent inside a ring that fills clockwise from the
 * top, in the usage card's tones (amber with 15% left, red with 5%). The ring takes the row's right edge, as
 * Open does on the Changelog row, so the line under the name keeps its width for the free space and trend.
 */
function FullnessRing({ used, tone, phone }: { used: number; tone: "danger" | "accent" | undefined; phone: boolean }) {
  const pct = Math.round(used * 100)
  const size = phone ? 38 : 32
  const stroke = phone ? 3 : 2.5
  const r = (size - stroke) / 2
  const length = 2 * Math.PI * r
  return (
    <span data-storage-meter role="img" aria-label={`${pct}% full`} className="relative flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <svg aria-hidden width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="absolute inset-0 -rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-border" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${(length * pct) / 100} ${length}`}
          className={`transition-[stroke-dasharray] duration-300 motion-reduce:transition-none ${tone ? TONE_STROKE[tone] : "text-fg/75"}`}
        />
      </svg>
      <span aria-hidden className={`relative font-medium tabular-nums tracking-[-0.02em] text-fg ${phone ? "text-[11px]" : "text-[10px]"}`}>{pct}%</span>
    </span>
  )
}

// The circled mark the Status and GitHub rows lead with (GithubAccountField's GithubMark), at its sizes, so
// the names start on one line.
function StorageMark({ phone }: { phone: boolean }) {
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-full border border-border-strong bg-panel-2 text-fg ${phone ? "size-[30px]" : "size-7"}`}>
      <HardDrive size={phone ? 16 : 14} />
    </span>
  )
}
