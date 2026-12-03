import { useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { HardDrive } from "lucide-react"
import type { DiskUsage } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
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
  const disk = useQuery({
    queryKey: ["diskUsage"],
    queryFn: ({ signal }) => rpc.diskUsage(undefined, { signal }),
    refetchInterval: DISK_POLL_MS,
    staleTime: 0,
    gcTime: 0,
  })
  const [readings, setReadings] = useState<DiskUsage[]>([])
  useEffect(() => {
    if (disk.data) setReadings((kept) => keepReadings(kept, disk.data))
  }, [disk.data])
  const d = disk.data
  const used = d ? usedFraction(d) : undefined
  const tone = d ? diskTone(d) : undefined
  // Two lines in every state, like the rows above it, so the group does not grow as the reading lands.
  const description = d ? diskLine(d, fillRate(readings)) : disk.isError ? "Couldn't read the disk" : "Reading the disk…"
  return (
    <SettingsRow
      phone={phone}
      setting="storage"
      leading={<StorageMark phone={phone} />}
      label={<StorageName used={used} tone={tone} />}
      description={<span data-storage-line className="block truncate tabular-nums">{description}</span>}
      control={used === undefined ? undefined : <FullnessBar used={used} tone={tone} phone={phone} />}
    />
  )
}

const TONE_TEXT = { danger: "text-danger", accent: "text-accent" } as const
const TONE_FILL = { danger: "bg-danger", accent: "bg-accent" } as const

/**
 * "Storage" and how full, the way the Frizz row puts its version beside its name. The percent sits up here
 * rather than beside the bar so the line under it keeps the room for the free space and the trend.
 */
function StorageName({ used, tone }: { used: number | undefined; tone: "danger" | "accent" | undefined }) {
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span className="shrink-0">Storage</span>
      {used === undefined ? null : (
        <span data-storage-percent className={`min-w-0 truncate tabular-nums ${tone ? `font-medium ${TONE_TEXT[tone]}` : "text-muted"}`}>
          {Math.round(used * 100)}% full
        </span>
      )}
    </span>
  )
}

/** The share in use as a short bar, in the usage card's window-row style. The percent is in the name. */
function FullnessBar({ used, tone, phone }: { used: number; tone: "danger" | "accent" | undefined; phone: boolean }) {
  return (
    <span data-storage-meter aria-hidden className={`relative block h-1 shrink-0 overflow-hidden rounded-full bg-border ${phone ? "w-10" : "w-14"}`}>
      <span
        className={`block h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${tone ? TONE_FILL[tone] : "bg-fg/75"}`}
        style={{ width: `${Math.round(used * 100)}%` }}
      />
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
