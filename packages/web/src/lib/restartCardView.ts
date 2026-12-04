import { BOOT_PREPARED_LABELS, BOOT_RUNTIME_NAMES, BOOT_STEP_LABELS, bootViewTitle, preparedTarget, type BootView, type BootViewStep } from "@frizz/shared"
import { formatBootElapsed } from "../components/BootProgress.tsx"

// ONE CARD FOR THE WHOLE RESTART (2026-12-02). The overlay drew two cards for one restart: a plain one
// ("Updating and restarting Frizz", a spinner, "while the new build is being prepared") for as long as the
// launcher had no checklist to send, and the launcher's checklist once it did. On a phone update that had
// already downloaded, the gap was the whole stop and the launcher replacing itself, so the plain card was
// often all anyone saw, and when the checklist did land the card changed shape under them. Its copy was
// wrong there too: nothing was being prepared any more, and a plain Restart read "Updating".
//
// Now the page builds the checklist's first frame itself, from what it knew when the restart began, in
// the launcher's own words: the title and step names come from @frizz/shared/boot-view, the module
// server/src/boot-view.ts takes them from too, so the two cannot drift apart. The launcher's view
// replaces those steps when it arrives, and the title, the sentence and the clock stay where they were.
// Everything here is pure, so the tests pin it.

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

/** The prepare view's title says which it is, read back through the launcher's own spelling of it. */
export function sightPrepare(held: PrepareSighting | null, view: BootView, now: number): PrepareSighting {
  const startedAt = now - view.elapsedMs
  const { build, version } = preparedTarget(view.title)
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

function preparedStep(record: RestartRecord): BootViewStep | null {
  if (!record.prepared) return null
  return {
    key: "prepared",
    label: record.prepared.build ? BOOT_PREPARED_LABELS.build : BOOT_PREPARED_LABELS.download,
    ...(record.to ? { version: record.to } : {}),
    state: "done",
    note: formatBootElapsed(record.prepared.ms),
  }
}

/**
 * The record once the launcher has shown this restart's own download or build (frizz-dev builds with the
 * overlay already up). The restart's steps that follow then lead with it, as they do for a download the
 * page watched before the click, so the card's first phase stays on its track instead of vanishing when the
 * build ends.
 */
export function notePrepare(record: RestartRecord, launcher: BootView | undefined): RestartRecord {
  if (launcher?.kind !== "prepare") return record
  const { build, version } = preparedTarget(launcher.title)
  return { ...record, ...(version && !record.to ? { to: version } : {}), prepared: { build, ms: launcher.elapsedMs } }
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
  // A launcher that replaced itself (an update of the launcher, or frizz-dev re-running after its build)
  // reports its first boot, "Starting Frizz". To the reader it is the same restart, so the card keeps its
  // kind and title, and with them its track: a "start" view alone would drop the Download or Build and
  // Stop phases mid-run.
  if (launcher && launcher.kind === "start") return { ...launcher, kind: record.kind, title: bootViewTitle(record.kind, record.to), elapsedMs, steps: lead ? [lead, ...launcher.steps] : launcher.steps }
  if (launcher) return { ...launcher, elapsedMs, steps: lead ? [lead, ...launcher.steps] : launcher.steps }
  return {
    kind: record.kind,
    // The title the launcher gives the same restart, so the card does not retitle when it speaks.
    title: bootViewTitle(record.kind, record.to),
    elapsedMs,
    openNow: false,
    steps: [
      ...(lead ? [lead] : []),
      { key: "stop", label: BOOT_STEP_LABELS.stop.live, state: "live" },
      { key: "start", label: BOOT_STEP_LABELS.start.live, state: "todo" },
    ],
  }
}

/**
 * A step's label once it is done. The launcher names a running step by what it is doing ("Loading
 * threads", "Downloading Codex"), so the server's own steps take their done names from the shared
 * vocabulary and a runtime its bare name, as the launcher writes one that is on disk. Any other step (a
 * source build's) keeps its label.
 */
export function doneLabel(step: Pick<BootViewStep, "key" | "label">): string {
  if (step.key in BOOT_STEP_LABELS) return BOOT_STEP_LABELS[step.key as keyof typeof BOOT_STEP_LABELS].done
  if (step.key in BOOT_RUNTIME_NAMES) return BOOT_RUNTIME_NAMES[step.key as keyof typeof BOOT_RUNTIME_NAMES]
  return step.label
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
        : { key: step.key, label: doneLabel(step), ...(step.version ? { version: step.version } : {}), state: "done" as const },
    ),
  }
}

/** How long the ready frame holds before the page reloads or the card closes. */
export const READY_BEAT_MS = 500

/**
 * Silence the card shows. The launcher answers the status poll all through a restart, its own child down
 * or not, so a launcher that stops answering is gone (killed, crashed) or out of reach. The card used to
 * go on as if the step were running until the hold's three-minute deadline put up "Frizz did not come
 * back", and the phase track's creeping fill made that read as further along than a spinner had.
 */
export const CARD_SILENT_MS = 10_000

/**
 * The card's view once nothing has answered for `silentFor` (house grammar): the running step, or the next
 * one if none runs, is stalled, with the silence as its reading. The next answer replaces it.
 */
export function silentCardView(view: BootView, silentFor: string): BootView {
  const running = view.steps.findIndex((step) => step.state === "live" || step.state === "stalled")
  const at = running >= 0 ? running : view.steps.findIndex((step) => step.state === "todo")
  if (at < 0) return view
  const silent: BootView = {
    ...view,
    openNow: false,
    steps: view.steps.map((step, i) => (i === at ? { ...step, state: "stalled", meta: `Nothing has answered for ${silentFor}` } : step)),
  }
  // Nothing is there to take "Open Frizz now", so neither the button nor the words about it stay.
  delete silent.callout
  delete silent.hint
  delete silent.opening
  return silent
}

// What a reloading tab leaves for the page it reloads into, so that page can say the update worked. Per
// tab (sessionStorage), read once. `dev` marks a development build's update (the launcher's `dev`), whose
// version is a commit the changelog has no entry for.
export const UPDATED_NOTICE = "frizz:updated-notice"

interface UpdatedNotice {
  to: string
  dev: boolean
}

function readUpdatedNotice(raw: string | null): UpdatedNotice | null {
  if (!raw) return null
  try {
    const notice = JSON.parse(raw) as { to?: unknown; dev?: unknown }
    return typeof notice.to === "string" && notice.to ? { to: notice.to, dev: notice.dev === true } : null
  } catch {
    return null
  }
}

export function updatedNoticeText(raw: string | null): string | null {
  const notice = readUpdatedNotice(raw)
  return notice ? `Updated Frizz to ${notice.to}` : null
}

/**
 * The release the toast's "What's new" opens the changelog at. None after a development build's update:
 * the changelog lists published releases, so "What's new" there opened the newest one, which was not
 * what had just been installed.
 */
export function updatedNoticeChangelogVersion(raw: string | null): string | null {
  const notice = readUpdatedNotice(raw)
  return notice && !notice.dev ? notice.to : null
}
