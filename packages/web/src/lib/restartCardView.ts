import type { BootView, BootViewStep } from "@frizz/shared"
import { formatBootElapsed } from "../components/BootProgress.tsx"

// ONE CARD FOR THE WHOLE RESTART (2026-12-02). The overlay drew two cards for one restart: a plain one
// ("Updating and restarting Frizz", a spinner, "while the new build is being prepared") for as long as the
// launcher had no checklist to send, and the launcher's checklist once it did. On a phone update that had
// already downloaded, the gap was the whole stop and the launcher replacing itself, so the plain card was
// often all anyone saw, and when the checklist did land the card changed shape under them. Its copy was
// wrong there too: nothing was being prepared any more, and a plain Restart read "Updating".
//
// Now the page builds the checklist's first frame itself, from what it knew when the restart began, in
// the launcher's own words (server/src/boot-view.ts): the same title, "Stopping the server" and
// "Starting the server". The launcher's view replaces those steps when it arrives, and the title, the
// sentence and the clock stay where they were. Everything here is pure, so the tests pin it.

/** What the page knew when the restart began. */
export interface RestartRecord {
  /** When the page first saw the restart, on this page's clock. */
  startedAt: number
  kind: "update" | "restart"
  /** The version being left. */
  from?: string
  /** The version being installed, when the launcher named one. */
  to?: string
  /** The download or build this page watched before the restart, and how long it took. */
  prepared?: { build: boolean; ms: number }
}

/** An update's download or build, as the page saw it while the old server still served. */
export interface PrepareSighting {
  /** When it started, on this page's clock (the answer's arrival less its elapsed reading). */
  startedAt: number
  /** The last answer that still carried it. */
  seenAt: number
  build: boolean
  version?: string
}

/** A download last seen longer ago than this before the restart is some other update, not this one's. */
export const PREPARE_SIGHTING_MS = 60_000

/** A later implied start than this is a new attempt, not a slow answer about the old one. */
const SAME_DOWNLOAD_TOLERANCE_MS = 5_000

/** The prepare view's own words say which it is: "Building …" for frizz-dev's source build. */
export function sightPrepare(held: PrepareSighting | null, view: BootView, now: number): PrepareSighting {
  const startedAt = now - view.elapsedMs
  const build = view.title.startsWith("Building")
  // "Getting 0.5.0 ready" / "Building a1b2c3d"; the versionless spellings name "the update".
  const named = /^(?:Getting (.+) ready|Building (.+))$/u.exec(view.title)
  const raw = named?.[1] ?? named?.[2]
  const version = raw && raw !== "the update" ? raw : undefined
  // The same download as the one held, or a new one? A download abandoned and retried, or retargeted to a
  // newer version, starts its own count, or the lead row would read "Downloaded 0.5.1 · 14m 30s" with the
  // idle gap inside it (pullfrog on #164). The launcher's elapsed reading tells them apart: a retry starts it
  // again, so its implied start moves minutes later, while a late answer moves it by its round trip. How long
  // ago the page last looked does not: a phone that left Safari stops polling while the download runs on.
  const same = held !== null && held.build === build && held.version === version && startedAt - held.startedAt <= SAME_DOWNLOAD_TOLERANCE_MS
  // The earliest start wins, as BootProgress.tsx anchorStart reasons: an answer can arrive late, never early.
  return {
    startedAt: same ? Math.min(held.startedAt, startedAt) : startedAt,
    seenAt: now,
    build,
    ...(version ? { version } : {}),
  }
}

/** The record a restart starts with. `update` is the page's best reading of what was clicked or watched. */
export function startRestartRecord(input: {
  now: number
  update: boolean
  version?: string
  updateVersion?: string
  prepare: PrepareSighting | null
}): RestartRecord {
  const prepare = input.prepare && input.now - input.prepare.seenAt <= PREPARE_SIGHTING_MS ? input.prepare : null
  const kind = input.update || prepare ? "update" : "restart"
  const to = kind === "update" ? (prepare?.version ?? input.updateVersion) : undefined
  return {
    startedAt: input.now,
    kind,
    ...(input.version ? { from: input.version } : {}),
    ...(to ? { to } : {}),
    ...(prepare ? { prepared: { build: prepare.build, ms: Math.max(0, input.now - prepare.startedAt) } } : {}),
  }
}

/** The title boot-view.ts gives the same restart, so the card does not retitle when the launcher speaks. */
export function restartTitle(record: Pick<RestartRecord, "kind" | "to">): string {
  if (record.kind === "restart") return "Restarting Frizz"
  return record.to ? `Updating Frizz to ${record.to}` : "Updating Frizz"
}

function preparedStep(record: RestartRecord): BootViewStep | null {
  if (!record.prepared) return null
  return {
    key: "prepared",
    label: record.prepared.build ? "Built" : "Downloaded",
    ...(record.to ? { version: record.to } : {}),
    state: "done",
    note: formatBootElapsed(record.prepared.ms),
  }
}

/**
 * What the card shows `now`: the launcher's view when there is one, else the page's own first frame. The
 * download the page watched leads the list either way, and the clock counts from the moment the page saw
 * the restart begin, so it keeps going through the gap where nothing answers and never runs backwards
 * when a launcher that replaced itself starts its own count again.
 */
export function restartCardView(record: RestartRecord, launcher: BootView | undefined, now: number): BootView {
  const elapsedMs = Math.max(0, now - record.startedAt, launcher?.elapsedMs ?? 0)
  const lead = preparedStep(record)
  // An update's download view, shown while a source build holds the overlay up from the click, carries
  // its own steps and its own title. The restart's lead row would repeat it, so it is not added there.
  if (launcher && launcher.kind === "prepare") return { ...launcher, elapsedMs: Math.max(launcher.elapsedMs, elapsedMs) }
  if (launcher) return { ...launcher, elapsedMs, steps: lead ? [lead, ...launcher.steps] : launcher.steps }
  return {
    kind: record.kind,
    title: restartTitle(record),
    elapsedMs,
    openNow: false,
    steps: [
      ...(lead ? [lead] : []),
      { key: "stop", label: "Stopping the server", state: "live" },
      { key: "start", label: "Starting the server", state: "todo" },
    ],
  }
}

/** A step's label once it is done: boot-view.ts names a running step by what it is doing. */
export function pastTense(label: string): string {
  return label
    .replace(/^Stopping\b/u, "Stopped")
    .replace(/^Starting\b/u, "Started")
    .replace(/^Loading\b/u, "Loaded")
    .replace(/^Load\b/u, "Loaded")
    .replace(/^Downloading\b/u, "Downloaded")
    .replace(/^Unpacking\b/u, "Unpacked")
    .replace(/^Building\b/u, "Built")
}

/**
 * The card's last frame, held for a beat before the page reloads: every step done, the title naming the
 * version that answered. A step that was still running loses its reading, which was a count on the way
 * and is not the final one.
 */
export function readyCardView(last: BootView, version: string | undefined): BootView {
  return {
    kind: last.kind,
    title: version ? `Frizz ${version} is ready` : "Frizz is ready",
    elapsedMs: last.elapsedMs,
    openNow: false,
    steps: last.steps.map((step) =>
      step.state === "done"
        ? step
        : { key: step.key, label: pastTense(step.label), ...(step.version ? { version: step.version } : {}), state: "done" as const },
    ),
  }
}

/** How long the ready frame holds before the page reloads or the card closes. */
export const READY_BEAT_MS = 500

// What a reloading tab leaves for the page it reloads into, so that page can say the update worked. Per
// tab (sessionStorage), read once.
export const UPDATED_NOTICE = "frizz:updated-notice"

export function updatedNoticeText(raw: string | null): string | null {
  if (!raw) return null
  try {
    const notice = JSON.parse(raw) as { to?: unknown }
    return typeof notice.to === "string" && notice.to ? `Updated Frizz to ${notice.to}` : null
  } catch {
    return null
  }
}
