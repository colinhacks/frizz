import { Battery, BatteryCharging, Clock, Cpu, HardDrive, type LucideIcon } from "lucide-react"
import { useMachineStatus } from "../api/machineStatus.ts"
import { formatRuntimeElapsed } from "../lib/durationLabels.ts"
import { batteryLine, batteryTone, busyTone, coresLine, diskLine, diskTone, usedFraction } from "../lib/machineReadings.ts"
import { SettingsRow } from "./SettingsParts.tsx"

// THE ROWS ABOUT THE MACHINE RUNNING FRIZZ (2026-12-03). Storage sits in the desktop's Status group; on the
// phone all of them are the computer page behind the Connected row (SettingsDrawer's ComputerPage). Each reads
// useMachineStatus, which asks only while one of them is mounted, so they cost nothing while nobody looks.
//
// On a phone this is the machine across the connection, not the phone: a browser cannot read its own
// device's storage or processor.

type Tone = "danger" | "accent" | undefined

// With no reading (before the first answer, disconnected, or a disk that reports no size) a row shows a dash
// under its name, not a sentence: the Connected row already says when the computer is out of reach, and the
// line keeps the card's height from jumping when the reading lands.
const NO_READING = "—"

/** How full the disk holding the home folder is, and whether it is filling right now (lib/machineReadings.ts). */
export function StorageRow({ phone }: { phone: boolean }) {
  const { status, rate } = useMachineStatus()
  const d = status?.disk
  return (
    <SettingsRow
      phone={phone}
      setting="storage"
      leading={<RowMark phone={phone} icon={HardDrive} />}
      label="Storage"
      description={<span data-storage-line className="block truncate tabular-nums">{d ? diskLine(d, rate) : NO_READING}</span>}
      control={d ? <Ring share={usedFraction(d)} tone={diskTone(d)} phone={phone} label="full" data="data-storage-meter" /> : undefined}
    />
  )
}

/** How busy the processor is, from its cores' idle time (server: machine-status.ts), as the same ring. */
export function ProcessorRow({ phone }: { phone: boolean }) {
  const { status } = useMachineStatus()
  const share = status?.cpuBusy
  return (
    <SettingsRow
      phone={phone}
      setting="processor"
      leading={<RowMark phone={phone} icon={Cpu} />}
      label="Processor"
      description={<span data-processor-line className="block truncate tabular-nums">{status && status.cpus > 0 ? coresLine(status.cpus) : NO_READING}</span>}
      control={share === undefined ? undefined : <Ring share={share} tone={busyTone(share)} phone={phone} label="busy" data="data-processor-meter" />}
    />
  )
}

/** How long since the machine started, in the house duration grammar ("1d 7h"). */
export function UptimeRow({ phone }: { phone: boolean }) {
  const { status } = useMachineStatus()
  return (
    <SettingsRow
      phone={phone}
      setting="uptime"
      leading={<RowMark phone={phone} icon={Clock} oneLine />}
      label="Uptime"
      control={status ? <span data-uptime className={`shrink-0 tabular-nums text-fg ${phone ? "text-[15.5px]" : "text-[13px]"}`}>{formatRuntimeElapsed(status.uptimeSec * 1000)}</span> : undefined}
    />
  )
}

/**
 * The machine's battery, as the same ring, and whether it is draining or filling (server: machine-status.ts).
 * Nothing at all on a machine with no battery, or before the first reading says it has one: the row sits last
 * on the computer page, so it arrives without moving the rows above it.
 */
export function BatteryRow({ phone }: { phone: boolean }) {
  const b = useMachineStatus().status?.battery
  if (!b) return null
  return (
    <SettingsRow
      phone={phone}
      setting="battery"
      leading={<RowMark phone={phone} icon={b.state === "discharging" ? Battery : BatteryCharging} />}
      label="Battery"
      description={<span data-battery-line className="block truncate tabular-nums">{batteryLine(b)}</span>}
      control={<Ring share={b.share} tone={batteryTone(b)} phone={phone} label="charged" data="data-battery-meter" />}
    />
  )
}

const TONE_STROKE = { danger: "text-danger", accent: "text-accent" } as const

/**
 * A share as a battery widget draws its charge: the percent inside a ring that fills clockwise from the top,
 * in the usage card's tones. It takes the row's right edge, as Open does on the Changelog row, so the line
 * under the name keeps its width.
 */
function Ring({ share, tone, phone, label, data }: { share: number; tone: Tone; phone: boolean; label: string; data: string }) {
  const pct = Math.round(share * 100)
  const size = phone ? 38 : 32
  const stroke = phone ? 3 : 2.5
  const r = (size - stroke) / 2
  const length = 2 * Math.PI * r
  return (
    <span {...{ [data]: "" }} role="img" aria-label={`${pct}% ${label}`} className="relative flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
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
          // A share of 0 draws nothing rather than the round cap's dot.
          strokeDasharray={`${(length * pct) / 100} ${length}`}
          strokeOpacity={pct === 0 ? 0 : 1}
          className={`transition-[stroke-dasharray] duration-300 motion-reduce:transition-none ${tone ? TONE_STROKE[tone] : "text-fg/75"}`}
        />
      </svg>
      <span aria-hidden className={`relative font-medium tabular-nums tracking-[-0.02em] text-fg ${phone ? "text-[11px]" : "text-[10px]"}`}>{pct}%</span>
    </span>
  )
}

// The circled mark the Status and GitHub rows lead with (GithubAccountField's GithubMark), at its sizes, so
// the names start on one line. On a two-line row it centers on both lines, as the GitHub row's does; on the
// phone's one-line Uptime row it sat 0.38px low of the name's cap band (2026-12-03, sans, ink-align), so it
// lifts by that much there.
function RowMark({ phone, icon: Icon, oneLine = false }: { phone: boolean; icon: LucideIcon; oneLine?: boolean }) {
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-full border border-border-strong bg-panel-2 text-fg ${phone ? "size-[30px]" : "size-7"} ${phone && oneLine ? "-translate-y-[0.375px]" : ""}`}>
      <Icon size={phone ? 16 : 14} />
    </span>
  )
}
