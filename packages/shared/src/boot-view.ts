// What a restart, an update or an update's download is doing, as the launcher's status carries it to
// the recovery page and to the board (`progress` on /_frizz/control/status). The launcher derives it
// (packages/server/src/boot-view.ts); every surface only lays it out, so the words and numbers on the
// recovery page, the restart overlay and the update button are always the same ones. The words that the
// board also writes itself, for the frames around the launcher's, are defined below.

/** `start` is a launcher's first boot; `prepare` an update downloading while the old release serves. */
export type BootViewKind = "start" | "restart" | "update" | "prepare"

export interface BootViewStep {
  key: string
  label: string
  /** Set in mono beside the label: "2.1.325". */
  version?: string
  state: "done" | "live" | "stalled" | "todo"
  /** The short reading at the right: "1s", "61%", "on this Mac", "1,240 of 4,880". */
  note?: string
  /** 0..1 when the step has a bar. */
  fraction?: number
  /** The line under the bar: "212 of 348 MB · 480 KB/s · about 5m left". */
  meta?: string
  /**
   * How long a running step had run when the launcher answered. A surface that has it counts the
   * step's `note` up on its own clock between polls, since a poll's round trip makes the launcher's
   * once-a-second reading skip a second now and then.
   */
  elapsedMs?: number
}

export interface BootView {
  kind: BootViewKind
  title: string
  /** How long this restart, update or download has run, measured by the launcher's clock. */
  elapsedMs: number
  steps: BootViewStep[]
  /** Offer "Open Frizz now": a download is slow or stalled and this boot can stop waiting on it. */
  openNow: boolean
  /** Why it is offered, for the copy beside the button. */
  hint?: "slow" | "stalled"
  /** The request was made and the boot has not picked it up yet. */
  opening?: boolean
  /** The runtimes still downloading, by name ("Codex"). */
  downloading?: string[]
  /**
   * The words beside "Open Frizz now", or while the request is being picked up: a bold `lead` and the
   * sentence after it. Composed by the launcher so the recovery page and the board say the same thing.
   */
  callout?: { lead?: string; text: string; short?: string }
  /**
   * The phases and the running step, as `bootPhases` and `bootNow` read this view. Attached by the launcher
   * for the recovery page, whose inline script cannot import them; the board computes its own from the
   * view it draws, which may lead with a step the launcher never saw.
   */
  phases?: BootPhase[]
  now?: BootNow
}

// THE CHECKLIST'S WORDS, ONE COPY (2026-12-02). The launcher writes every view (server/src/boot-view.ts),
// but the board draws a restart's first frame itself before the launcher has said anything, and its last
// frame once the new server answers (web/src/lib/restartCardView.ts). When the launcher's view arrives it
// replaces the page's in place, so a word that differs between the two makes the card change under the
// reader mid-restart. Both take the titles and the step names from here.

/** The runtimes a boot may fetch, by the names every surface gives them. */
export const BOOT_RUNTIME_NAMES = { claude: "Claude Code", codex: "Codex" } as const

/**
 * A runtime's reading once a boot stopped waiting on it ("Open Frizz now"): its step is done, but the
 * download is not, so a card that sums up the runtimes must not call it ready.
 */
export const BOOT_RUNTIME_BACKGROUND_NOTE = "finishing in the background"
/** A runtime's reading once this boot fetched it, as against one already on disk. */
export const BOOT_RUNTIME_DOWNLOADED_NOTE = "downloaded"

/** The server's own steps, by their keys, in each state the checklist draws them. */
export const BOOT_STEP_LABELS = {
  stop: { live: "Stopping the server", done: "Stopped the server" },
  start: { live: "Starting the server", done: "Started the server" },
  threads: { todo: "Load threads", live: "Loading threads", done: "Loaded threads" },
} as const

/** A view's title. `build` is frizz-dev's source build, whose `version` is the commit it builds. */
export function bootViewTitle(kind: BootViewKind, version?: string, build = false): string {
  switch (kind) {
    case "prepare":
      if (build) return version ? `Building ${version}` : "Building the update"
      return version ? `Getting ${version} ready` : "Getting the update ready"
    case "update":
      return version ? `Updating Frizz to ${version}` : "Updating Frizz"
    case "start":
      return "Starting Frizz"
    case "restart":
      return "Restarting Frizz"
  }
}

/**
 * What a prepare view's title names, read back through bootViewTitle itself so the two cannot drift: the
 * release it gets ready (or the commit it builds) and whether it is a build. A title neither spelling
 * produces reads as a download with no version.
 */
export function preparedTarget(title: string): { build: boolean; version?: string } {
  for (const build of [false, true]) {
    if (title === bootViewTitle("prepare", undefined, build)) return { build }
    const [head = "", tail = ""] = bootViewTitle("prepare", "\u0000", build).split("\u0000")
    if (title.length > head.length + tail.length && title.startsWith(head) && title.endsWith(tail)) {
      return { build, version: title.slice(head.length, title.length - tail.length) }
    }
  }
  return { build: false }
}

/**
 * A runtime still downloading after the board opened without it ("Open Frizz now"), as the status row's
 * chip draws it: the name, the share done, and a short reading ("64% · 3m"); `detail` is the full line
 * for the chip's tooltip.
 */
export interface RuntimeDownloadChip {
  backend: "claude" | "codex"
  name: string
  state: "live" | "stalled"
  /** 0..1 once the download's size is known. */
  fraction?: number
  reading: string
  detail: string
}

// THE CARD'S PHASES (2026-12-05). The restart card drew the checklist itself, and the checklist changed
// shape all through a restart: the page's two rows were replaced by the launcher's, the runtimes arrived as
// rows, a bar and a line of bytes grew under a row, and a dev update's five build rows became three and then
// five again. The card moved four or five times in every run. It now draws a fixed track of phases, chosen
// from the view's kind on its first frame, and fills them as the steps go; the running step reads in one
// slot under it. The steps stay the launcher's, and a screen reader still gets every one of them.

/** A step that was done before the restart began, as the board leads the list with it. */
export const BOOT_PREPARED_LABELS = { build: "Built", download: "Downloaded" } as const

export type BootPhaseKey = "prepared" | "stop" | "start" | "threads"

/** The track's names: `short` where four phases share a phone's width. */
export const BOOT_PHASE_LABELS: Record<BootPhaseKey | "build", { label: string; short: string }> = {
  build: { label: "Build", short: "Build" },
  prepared: { label: "Download", short: "Download" },
  stop: { label: "Stop", short: "Stop" },
  start: { label: "Start", short: "Start" },
  threads: { label: "Load threads", short: "Threads" },
}

/** The running step's slot once every step is done. */
export const BOOT_READY_LABEL = "Opening the board"

/**
 * The fills' motion, for both of the card's renderers (web BootProgress.tsx PhaseTrack and the recovery
 * page's inline script, which takes them as literals): how long a fill takes to cover most of the way to a
 * new reading, how long a step with none takes to creep most of the way through its slice, and the age at
 * which a creep has covered all but a quarter of a percent of it and the frames can stop.
 */
export const BOOT_FILL_FOLLOW_MS = 450
export const BOOT_FILL_CREEP_MS = 2500
export const BOOT_FILL_CREEP_SETTLED_MS = 6 * BOOT_FILL_CREEP_MS

/**
 * ONE BAR'S FILL, FRAME BY FRAME, FOR BOTH RENDERERS. The board's card (web BootProgress.tsx) and the
 * recovery page (server supervisor-pages.ts) move their bars with bootFillRead and bootFillStep. The page's
 * inline script cannot import, so it embeds their source text: each refers to nothing but its arguments and
 * Math, and declares no inner function (a bundler may wrap one in a helper the page does not have).
 *
 * A fill heads for its phase's reading (`exact`), or, with none, creeps toward the end of the running step's
 * slice (`creep`), and never goes back. A reading can land behind it, because a creep runs ahead of a
 * reading that arrives later: the server starting and then a download, the threads phase begun and then its
 * count. The bar then sat still until the reading caught it up (pullfrog on #229: Start held at 48% while
 * Codex went from 12% to 75%). Such a reading is now anchored where the fill is (`at`, `from`), and the
 * rest of the phase is drawn over the rest of the bar, so every later reading moves it and the phase's end
 * fills it.
 */
export interface BootFill {
  /** Painted, 0 to 1. */
  v: number
  /** Where the running creep set off from, and when. */
  base: number
  since: number
  exact?: number | undefined
  creep?: [number, number] | undefined
  /** The fill, and the reading, when a reading last landed behind the fill. */
  at?: number
  from?: number
}

/** Take a phase's reading into its fill: `{}` starts a new one, at the reading. */
export function bootFillRead(fill: Partial<BootFill>, exact: number | undefined, creep: [number, number] | undefined, now: number): BootFill {
  if (fill.v === undefined) fill.v = exact !== undefined ? exact : creep ? creep[0] : 0
  const lower = exact !== undefined ? exact : creep ? creep[0] : undefined
  const at = fill.at, from = fill.from
  const mapped = lower === undefined || at === undefined || from === undefined ? lower : lower <= from ? at : at + ((1 - at) * (lower - from)) / (1 - from)
  if (exact !== undefined && mapped !== undefined && mapped < fill.v - 0.0005) {
    fill.at = fill.v
    fill.from = exact
  }
  // A new slice to creep through sets off from wherever the fill already is.
  if (exact === undefined && creep && (fill.since === undefined || fill.exact !== undefined || !fill.creep || fill.creep[0] !== creep[0] || fill.creep[1] !== creep[1])) {
    fill.base = Math.max(fill.v, mapped === undefined ? 0 : mapped)
    fill.since = now
  }
  if (fill.base === undefined) fill.base = 0
  if (fill.since === undefined) fill.since = now
  fill.exact = exact
  fill.creep = creep
  return fill as BootFill
}

/**
 * Move a fill one frame on, `dt` after the last, and say whether it is still moving: a fill at its reading,
 * a held one (a stalled step with no reading) and a creep that has run its course stop the frames.
 */
export function bootFillStep(fill: BootFill, t: number, dt: number, followMs: number, creepMs: number, settledMs: number, still: boolean): boolean {
  const end = fill.exact !== undefined ? fill.exact : fill.creep ? fill.creep[1] : undefined
  const at = fill.at, from = fill.from
  const mapped = end === undefined || at === undefined || from === undefined ? end : end <= from ? at : at + ((1 - at) * (end - from)) / (1 - from)
  const heading = mapped === undefined ? fill.v : fill.exact !== undefined ? mapped : fill.base + (mapped - fill.base) * (1 - Math.exp(-(t - fill.since) / creepMs))
  const target = Math.max(fill.v, heading)
  fill.v = still || target - fill.v < 0.0005 ? target : fill.v + (target - fill.v) * (1 - Math.exp(-dt / followMs))
  return target - fill.v >= 0.0005 || (fill.exact === undefined && fill.creep !== undefined && t - fill.since <= settledMs)
}

/**
 * Silence a card shows. The launcher answers the status poll all through a restart, its own child down or
 * not, so a launcher that stops answering is gone (killed, crashed) or out of reach. The card used to go on
 * as if the step were running until a page gave up minutes later, and the track's creeping fill made that
 * read as further along than a spinner had. After this long the running step is stalled, its reading the
 * silence (`No answer for 12s`, short enough to keep its number in a 320px phone's slot). Both renderers (web PageFrame.tsx and the recovery page) take both.
 */
export const BOOT_SILENT_MS = 10_000
export const BOOT_SILENT_LEAD = "No answer for"

/**
 * A status read still pending after this long counts as no answer. A launcher that accepts the connection
 * and then never answers (a wedged process, a connection lost while the Mac slept) left the read pending
 * for good, so the silence never counted at all (pullfrog on #229).
 */
export const BOOT_STATUS_TIMEOUT_MS = 8_000

export interface BootPhase {
  key: BootPhaseKey
  label: string
  short: string
  state: "done" | "live" | "stalled" | "todo"
  /** 0..1: how full the phase is, when a reading says so (a step done, bytes, threads loaded). */
  exact?: number
  /**
   * With no reading, the running step's slice of the phase, [from, to]: a surface moves the fill slowly
   * inside it, so the bar keeps moving for the first seconds of a step and never claims the step is done.
   * Neither this nor `exact` (a stalled step with no reading): the fill holds where it is.
   */
  creep?: [number, number]
}

export interface BootNow {
  state: BootViewStep["state"]
  label: string
  version?: string
  note?: string
  /** The line under it: bytes and speed, the runtimes ready, the step that just finished. */
  line?: string
}

function phaseOf(view: BootView, step: BootViewStep): BootPhaseKey {
  if (view.kind === "prepare" || step.key === "prepared") return "prepared"
  if (step.key === "stop" || step.key === "threads") return step.key
  return "start"
}

/**
 * The phases a card draws for `view`, in order. The set depends only on the view's kind and whether it
 * leads with something prepared, both of which a restart knows on its first frame, so the track does not
 * change as the launcher's steps arrive. `ready` fills every phase.
 */
export function bootPhases(view: BootView, ready = false): BootPhase[] {
  const lead = view.kind === "prepare"
    ? (preparedTarget(view.title).build ? "build" : "prepared")
    : view.steps.find((step) => step.key === "prepared")?.label === BOOT_PREPARED_LABELS.build ? "build"
      : view.steps.some((step) => step.key === "prepared") ? "prepared" : null
  const keys: BootPhaseKey[] = view.kind === "start" ? ["start", "threads"] : [...(lead ? ["prepared" as const] : []), "stop", "start", "threads"]
  const steps = new Map<BootPhaseKey, BootViewStep[]>(keys.map((key) => [key, []]))
  for (const step of view.steps) steps.get(phaseOf(view, step))?.push(step)
  // A phase with nothing listed is done once a later one has begun: the launcher's view drops the stop
  // and the build once it is past them, and the page's first frame has no threads step at all.
  const reached = keys.reduce((last, key, i) => (steps.get(key)!.some((step) => step.state !== "todo") ? i : last), -1)
  const next = nextStep(view)
  return keys.map((key, i) => {
    const names = BOOT_PHASE_LABELS[key === "prepared" && lead === "build" ? "build" : key]
    const own = steps.get(key)!
    const base = { key, label: names.label, short: names.short }
    if (ready || (own.length === 0 && i < reached)) return { ...base, state: "done", exact: 1 }
    const live = own.find((step) => step === next)
    const done = own.filter((step) => step.state === "done")
    if (!live) return done.length > 0 && done.length === own.length ? { ...base, state: "done", exact: 1 } : { ...base, state: "todo", exact: share(key, view, own, done) }
    const state = live.state === "stalled" ? "stalled" : "live"
    if (typeof live.fraction === "number") return { ...base, state, exact: share(key, view, own, done, Math.max(0, Math.min(1, live.fraction))) }
    // A stalled step with no reading holds its fill where it is: creeping on would read as progress.
    if (state === "stalled") return { ...base, state }
    return { ...base, state, creep: [share(key, view, own, done), share(key, view, own, done, 0.75)] }
  })
}

/**
 * How much of a phase its finished steps, and `running` of its running step, fill. Steps share the phase by
 * the work they stand for, which is not one each: a runtime that was on disk was a check of an instant,
 * and counted as a step it filled half of Start while Codex had 12% of an 11-minute download to go. And
 * Start always ends with the server starting, which the launcher lists only once the runtimes are past, so
 * that share is held for it from the start: a finished download fills Start halfway, not to the end.
 */
function share(key: BootPhaseKey, view: BootView, own: BootViewStep[], done: BootViewStep[], running?: number): number {
  const weight = (step: BootViewStep) => (step.key in BOOT_RUNTIME_NAMES && step.state === "done" && step.note !== BOOT_RUNTIME_DOWNLOADED_NOTE && step.note !== BOOT_RUNTIME_BACKGROUND_NOTE ? 0 : 1)
  const held = key === "start" && view.kind !== "prepare" && !own.some((step) => step.key === "start") ? 1 : 0
  const total = own.reduce((sum, step) => sum + weight(step), held)
  if (total === 0) return 0
  const filled = done.reduce((sum, step) => sum + weight(step), 0) + (running ?? 0)
  return Math.min(1, filled / total)
}

/**
 * The step a card treats as running: the one the launcher says is. Never a step it lists as next: the
 * launcher names "Starting the server" while startup runs, and a pending step is not started until it says
 * so (taking "Load threads" for running showed threads loading during launch ownership).
 */
function nextStep(view: BootView): BootViewStep | undefined {
  return view.steps.find((step) => step.state === "live" || step.state === "stalled")
}

/**
 * The step the card names under its track: the running one, or the next to run, or, once every step is
 * done, the board on its way. `detail` is a status line a supervisor sends beside a view with no steps of
 * its own to say it with.
 */
export function bootNow(view: BootView, ready = false, detail?: string | null): BootNow {
  // Nothing running and something still to do is a view between two readings: name the next step, as next.
  const live = ready ? undefined : nextStep(view) ?? view.steps.find((step) => step.state === "todo")
  if (!live) return { state: "done", label: BOOT_READY_LABEL }
  const done = view.steps.filter((step) => step.state === "done")
  const runtimes = done.filter((step) => step.key in BOOT_RUNTIME_NAMES)
  // A runtime the boot stopped waiting on is still downloading, so it is named as that and not as ready.
  const behind = runtimes.filter((step) => step.note === BOOT_RUNTIME_BACKGROUND_NOTE)
  const names = (steps: BootViewStep[]) => steps.map((step) => step.label).join(" and ")
  let line = live.meta ?? (detail?.trim() || undefined)
  const last = done.at(-1)
  // The runtimes are summed up by name, never written out as the step before: under "Downloading Codex",
  // "Claude Code 2.1.325 · on this Mac" read as Codex's own version and place.
  if (!line && runtimes.length > 0 && (live.key === "threads" || (last !== undefined && last.key in BOOT_RUNTIME_NAMES))) line = behind.length > 0 ? `${names(behind)} ${BOOT_RUNTIME_BACKGROUND_NOTE}` : `${names(runtimes)} ready`
  if (!line && last) line = [`${last.label}${last.version ? ` ${last.version}` : ""}`, last.note].filter(Boolean).join(" · ")
  return {
    state: live.state,
    label: live.label,
    ...(live.version ? { version: live.version } : {}),
    ...(live.note && live.state !== "todo" ? { note: live.note } : {}),
    ...(line ? { line } : {}),
  }
}
