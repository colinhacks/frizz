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
  callout?: { lead?: string; text: string }
}

// THE CHECKLIST'S WORDS, ONE COPY (2026-12-02). The launcher writes every view (server/src/boot-view.ts),
// but the board draws a restart's first frame itself before the launcher has said anything, and its last
// frame once the new server answers (web/src/lib/restartCardView.ts). When the launcher's view arrives it
// replaces the page's in place, so a word that differs between the two makes the card change under the
// reader mid-restart. Both take the titles and the step names from here.

/** The runtimes a boot may fetch, by the names every surface gives them. */
export const BOOT_RUNTIME_NAMES = { claude: "Claude Code", codex: "Codex" } as const

/** The server's own steps, by their keys, in each state the checklist draws them. */
export const BOOT_STEP_LABELS = {
  stop: { todo: "Stop the server", live: "Stopping the server", done: "Stopped the server" },
  start: { todo: "Start the server", live: "Starting the server", done: "Started the server" },
  // Everything from the runtimes to the board answering: the database, reading every thread, the
  // listener. It was "Loading threads", which named one part of it and not one a reader knows of
  // (maintainer 2026-12-04: "loading threads is a weird thing to say. What's getting loaded?").
  threads: { todo: "Open Frizz", live: "Opening Frizz", done: "Opened Frizz" },
} as const

/** A runtime the boot leaves for its first thread (signed out of it), so nothing waits on it. */
export const BOOT_RUNTIME_DEFERRED_NOTE = "on first use"

// EVERY STEP FROM THE FIRST FRAME (2026-12-04). The checklist listed a step once the launcher reported
// it: the runtimes arrived as rows partway through, "Starting the server" left once they did, and the
// card grew and shrank under the reader. The maintainer: "it should show all of the to-do items up
// front". A restart's steps are known before it begins (the boot checks both runtimes every time), so
// every view lists all of them, in order, and only their states and readings change. The launcher
// builds its views through this (server/src/boot-view.ts), and the board passes every view through it
// too (web/src/lib/restartCardView.ts), which also gives a launcher from before this the same rows.

const RUNTIME_KEYS = Object.keys(BOOT_RUNTIME_NAMES) as (keyof typeof BOOT_RUNTIME_NAMES)[]

/** The steps a restart, an update or a first boot takes, in order, by key. */
export function bootStepKeys(kind: Exclude<BootViewKind, "prepare">): string[] {
  return [...(kind === "start" ? [] : ["stop"]), "start", ...RUNTIME_KEYS, "threads"]
}

/**
 * `view` with every step of its kind listed, in order. A step the launcher left out is done when a
 * later one has begun and still to do otherwise, and when nothing is running the next step to do is:
 * the boot is between two readings. A prepare view is its own list and passes through.
 */
export function withEveryStep(view: BootView): BootView {
  if (view.kind === "prepare") return view
  const keys = bootStepKeys(view.kind)
  const own = new Map(view.steps.map((step) => [step.key, step]))
  const reached = keys.reduce((last, key, i) => (own.get(key) && own.get(key)!.state !== "todo" ? i : last), -1)
  const listed = keys.map((key, i): BootViewStep => {
    const step = own.get(key)
    if (step) return step
    const behind = i < reached
    if (key in BOOT_RUNTIME_NAMES) return { key, label: BOOT_RUNTIME_NAMES[key as keyof typeof BOOT_RUNTIME_NAMES], state: behind ? "done" : "todo" }
    const labels = BOOT_STEP_LABELS[key as keyof typeof BOOT_STEP_LABELS]
    return { key, label: behind ? labels.done : labels.todo, state: behind ? "done" : "todo" }
  })
  if (!listed.some((step) => step.state === "live" || step.state === "stalled")) {
    const next = listed.findIndex((step) => step.state === "todo")
    if (next >= 0) {
      const step = listed[next]!
      const labels = BOOT_STEP_LABELS[step.key as keyof typeof BOOT_STEP_LABELS]
      listed[next] = { ...step, state: "live", ...(labels ? { label: labels.live } : {}) }
    }
  }
  return { ...view, steps: [...view.steps.filter((step) => !keys.includes(step.key)), ...listed] }
}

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
