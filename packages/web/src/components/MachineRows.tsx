import { Battery, BatteryCharging, Clock, Cpu, HardDrive, MemoryStick, type LucideIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useMachineStatus } from "../api/machineStatus.ts"
import { formatRuntimeElapsed } from "../lib/durationLabels.ts"
import { batteryLine, batteryTone, busyTone, coresLine, diskLine, diskTone, memoryLine, memoryTone, memoryUsed, usedFraction } from "../lib/machineReadings.ts"
import { LEVEL_TEXT, type LevelTone } from "../lib/levelTone.ts"
import { SettingsMark, SettingsRow } from "./SettingsParts.tsx"

// THE ROWS ABOUT THE MACHINE RUNNING FRIZZ (2026-12-03). On the desktop they are the group that leads Settings;
// on the phone, the computer page behind the Connected row (SettingsDrawer's ComputerPage), Uptime beside the
// connection and the rings under it. Each reads useMachineStatus, which asks only while one of them is mounted,
// so they cost nothing while nobody looks.

/**
 * What the machine has left, each a ring, in the one order both surfaces draw: the battery first, since it is
 * the one that runs out soonest. (2026-12-04) The memory sits beside the processor: a machine deep in swap
 * reads as idle cores while everything on it crawls, and the two together say which it is. (2026-12-20)
 *
 * ONE LIST FOR BOTH SURFACES (2026-12-26). The desktop drew Storage alone until then, and the battery and the
 * memory were each added to the phone's page and nowhere else. A new reading goes here.
 */
export function ResourceRows({ phone }: { phone: boolean }) {
  return (
    <>
      <BatteryRow phone={phone} />
      <StorageRow phone={phone} />
      <ProcessorRow phone={phone} />
      <MemoryRow phone={phone} />
    </>
  )
}

type Tone = LevelTone | undefined

// With no reading (before the first answer, disconnected, or a disk that reports no size) a row shows a dash
// under its name, not a sentence: the Connected row already says when the computer is out of reach, and the
// line keeps the card's height from jumping when the reading lands.
const NO_READING = "—"

/** How full the disk holding the home folder is, and whether it is filling right now (lib/machineReadings.ts). */
function StorageRow({ phone }: { phone: boolean }) {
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
function ProcessorRow({ phone }: { phone: boolean }) {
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

/**
 * How much of the memory is in use, as the system judges it (server: machine-status.ts), as the same ring, with
 * the swap file under the name. The color is the pressure and whether it is swapping now, not the swap file:
 * that stays full for days after the pressure that filled it has gone (lib/machineReadings.ts memoryTone).
 */
function MemoryRow({ phone }: { phone: boolean }) {
  const { status } = useMachineStatus()
  const m = status?.memory
  return (
    <SettingsRow
      phone={phone}
      setting="memory"
      leading={<RowMark phone={phone} icon={MemoryStick} />}
      label="Memory"
      description={<span data-memory-line className="block truncate tabular-nums">{m ? memoryLine(m) : NO_READING}</span>}
      control={m ? <Ring share={memoryUsed(m)} tone={memoryTone(m)} phone={phone} label="in use" data="data-memory-meter" /> : undefined}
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
      leading={<RowMark phone={phone} icon={Clock} />}
      label="Uptime"
      control={status ? <span data-uptime className={`shrink-0 tabular-nums text-fg ${phone ? "text-[15.5px]" : "text-[13px]"}`}>{formatRuntimeElapsed(status.uptimeSec * 1000)}</span> : undefined}
    />
  )
}

// Whether the machine has a battery, as the last opening found it, kept in this browser. Undefined until one has.
const BATTERY_KEY = "frizz-machine-battery"
let batteryKnown = readBatteryKnown()

function readBatteryKnown(): boolean | undefined {
  try {
    const kept = localStorage.getItem(BATTERY_KEY)
    return kept === null ? undefined : kept === "1"
  } catch {
    return undefined
  }
}

function keepBatteryKnown(known: boolean): void {
  if (known === batteryKnown) return
  batteryKnown = known
  try {
    localStorage.setItem(BATTERY_KEY, known ? "1" : "0")
  } catch {
    // No storage (a private window): remembered until the page reloads.
  }
}

/**
 * The machine's battery, as the same ring, and whether it is draining or filling (server: machine-status.ts).
 * Not drawn on a machine with no battery.
 *
 * WHETHER THE ROW STANDS IS SETTLED AS SETTINGS OPENS, and no reading changes it until the next opening
 * (2026-12-26): on the desktop every setting is below it, and a row that came with the first reading, or went
 * with a missed one, moved them all under the pointer. So a machine nobody has asked about yet draws it, with a
 * dash until a reading has a battery. One with none shows that dash for its first opening and no row after it.
 */
function BatteryRow({ phone }: { phone: boolean }) {
  const { status } = useMachineStatus()
  const [drawn] = useState(() => batteryKnown !== false)
  // A missed sample reads as no battery, so one reading that has it answers for the whole opening.
  const seen = useRef(false)
  const b = status?.battery
  useEffect(() => {
    if (!status) return
    if (status.battery) seen.current = true
    keepBatteryKnown(seen.current)
  }, [status])
  if (!drawn) return null
  return (
    <SettingsRow
      phone={phone}
      setting="battery"
      leading={<RowMark phone={phone} icon={b?.state === "charging" ? BatteryCharging : Battery} />}
      label="Battery"
      description={<span data-battery-line className="block truncate tabular-nums">{b ? batteryLine(b) : NO_READING}</span>}
      control={b ? <Ring share={b.share} tone={batteryTone(b)} phone={phone} label="charged" data="data-battery-meter" /> : undefined}
    />
  )
}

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
          className={`transition-[stroke-dasharray] duration-300 motion-reduce:transition-none ${tone ? LEVEL_TEXT[tone] : "text-fg/75"}`}
        />
      </svg>
      {/* 100% is one digit wider than the ring has room for at the usual size: it ran into the stroke. */}
      <span aria-hidden className={`relative font-medium tabular-nums tracking-[-0.02em] text-fg ${pct === 100 ? (phone ? "text-[9.5px]" : "text-[8.5px]") : phone ? "text-[11px]" : "text-[10px]"}`}>{pct}%</span>
    </span>
  )
}

function RowMark({ phone, icon: Icon }: { phone: boolean; icon: LucideIcon }) {
  return <SettingsMark phone={phone}><Icon /></SettingsMark>
}
