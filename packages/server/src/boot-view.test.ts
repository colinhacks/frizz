import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import type { BootProgress, BootRuntime } from "./boot-progress.ts"
import { BOOT_FILL_CREEP_MS, BOOT_FILL_CREEP_SETTLED_MS, BOOT_FILL_FOLLOW_MS, bootFillRead, bootFillStep, bootNow, bootPhases, type BootFill, type BootPhase } from "@frizz/shared/boot-view"
import { bootView, THREADS_LOADED_PHASES, formatElapsed, formatOf, formatRemaining, formatSpeed, formatStepDuration, runtimeDownloadChips } from "./boot-view.ts"

// The checklist the recovery page, the restart overlay and the update button all draw. Every word and
// number on those surfaces is decided here, so these tests read the view as the human would.

const NOW = 1_000_000
const MB = 1_000_000

function progress(runtimes: Partial<Record<"claude" | "codex", BootRuntime>>, phase = "runtimes", extra: Partial<NonNullable<BootProgress["detail"]>> = {}): BootProgress {
  return { pid: 1, step: 3, phase, at: new Date(NOW).toISOString(), detail: { openNow: true, runtimes, ...extra } }
}

test("durations and sizes read in the house grammar", () => {
  assert.equal(formatElapsed(24_400), "24s")
  assert.equal(formatElapsed(192_000), "3m 12s")
  assert.equal(formatElapsed(3_900_000), "1h 05m")
  assert.equal(formatRemaining(40_100), "41s", "rounded up, so it never promises early")
  assert.equal(formatRemaining(4 * 60_000 + 1), "5m")
  assert.equal(formatStepDuration(912), "900ms", "a quick stop is not `0s`")
  assert.equal(formatStepDuration(2_100), "2s")
  assert.equal(formatOf(212 * MB, 348 * MB), "212 of 348 MB")
  assert.equal(formatOf(400_000, 348 * MB), "400 KB of 348 MB")
  assert.equal(formatSpeed(480_000), "480 KB/s")
  assert.equal(formatSpeed(2_400_000), "2.4 MB/s")
})

test("an update on a slow connection: what stopped, the download with its numbers, and Open Frizz now", () => {
  const view = bootView({
    kind: "update",
    version: "0.15.56",
    startedAt: NOW - 192_000,
    now: NOW,
    stopped: { version: "0.15.55", ms: 912 },
    progress: progress({
      claude: { label: "2.1.325", state: "ready" },
      codex: { label: "0.169.0", state: "downloading", received: 212 * MB, total: 348 * MB, bytesPerSecond: 480_000 },
    }),
    platform: "darwin",
  })
  assert.equal(view.title, "Updating Frizz to 0.15.56")
  assert.equal(view.elapsedMs, 192_000)
  assert.deepEqual(view.steps.map((step) => [step.key, step.state, step.label, step.version, step.note]), [
    ["stop", "done", "Stopped", "0.15.55", "900ms"],
    ["claude", "done", "Claude Code", "2.1.325", "on this Mac"],
    ["codex", "live", "Downloading Codex", "0.169.0", "60%"],
    ["threads", "todo", "Load threads", undefined, undefined],
  ])
  const codex = view.steps.find((step) => step.key === "codex")!
  assert.equal(codex.meta, "212 of 348 MB · 480 KB/s · about 5m left")
  assert.ok(Math.abs(codex.fraction! - 212 / 348) < 1e-9)
  // 136 MB at 480 KB/s is nearly five minutes: worth offering.
  assert.equal(view.openNow, true)
  assert.equal(view.hint, "slow")
  assert.deepEqual(view.downloading, ["Codex"])
  assert.deepEqual(view.callout, {
    lead: "This connection is slow.",
    text: "Frizz can open now and finish Codex in the background. A new Codex thread waits for it; everything else works right away.",
    short: "Slow connection. Finishes in the background.",
  })
})

test("a fast download offers nothing; a stalled one does, and says the bytes are kept", () => {
  const fast = bootView({
    kind: "restart",
    startedAt: NOW - 5_000,
    now: NOW,
    stopped: { ms: 400 },
    progress: progress({ codex: { label: "0.169.0", state: "downloading", received: 300 * MB, total: 348 * MB, bytesPerSecond: 40 * MB } }),
  })
  assert.equal(fast.title, "Restarting Frizz")
  assert.equal(fast.steps[0]!.label, "Stopped the server")
  assert.equal(fast.openNow, false)
  assert.equal(fast.callout, undefined)

  const stalled = bootView({
    kind: "restart",
    startedAt: NOW - 60_000,
    now: NOW,
    progress: progress({ codex: { label: "0.169.0", state: "stalled", received: 212 * MB, total: 348 * MB, stalledForMs: 42_000 } }),
  })
  const codex = stalled.steps.find((step) => step.key === "codex")!
  assert.equal(codex.state, "stalled")
  assert.equal(codex.meta, "No data for 42s · 212 MB kept")
  assert.equal(stalled.openNow, true)
  assert.equal(stalled.hint, "stalled")
  assert.equal(stalled.callout?.lead, "The download stopped receiving data.")
})

test("once the request is made the button gives way to Opening; two downloads read as either", () => {
  const both = {
    claude: { label: "2.1.330", state: "downloading" as const, received: 10 * MB, total: 230 * MB, bytesPerSecond: 300_000 },
    codex: { label: "0.169.0", state: "downloading" as const, received: 20 * MB, total: 348 * MB, bytesPerSecond: 300_000 },
  }
  const offered = bootView({ kind: "start", startedAt: NOW - 30_000, now: NOW, progress: progress(both) })
  assert.equal(offered.title, "Starting Frizz")
  assert.equal(offered.callout?.text, "Frizz can open now and finish Claude Code and Codex in the background. A new thread on either waits for its download.")
  const opening = bootView({ kind: "start", startedAt: NOW - 30_000, now: NOW, progress: progress(both), openNowRequested: true })
  assert.equal(opening.openNow, false)
  assert.equal(opening.opening, true)
  assert.deepEqual(opening.callout, { text: "Opening Frizz. Claude Code and Codex keep downloading in the background.", short: "Downloading in the background." })
})

test("an older server's phase string still draws a download, but is never offered Open Frizz now", () => {
  // Its file has no `detail`, so it cannot read the request: the button would do nothing.
  const view = bootView({
    kind: "update",
    version: "0.15.56",
    startedAt: NOW - 400_000,
    now: NOW,
    stopped: { version: "0.15.55", ms: 1_200 },
    progress: { pid: 1, step: 9, phase: "runtimes: codex downloading 348 MB, 41%", at: new Date(NOW).toISOString() },
  })
  const codex = view.steps.find((step) => step.key === "codex")!
  assert.equal(codex.label, "Downloading Codex")
  assert.equal(codex.note, "41%")
  assert.equal(codex.meta, "143 of 348 MB")
  assert.equal(view.openNow, false)
  assert.equal(view.callout, undefined)
})

test("past the runtimes the threads load with a count; a signed-out backend's runtime is not a step", () => {
  const view = bootView({
    kind: "restart",
    startedAt: NOW - 9_000,
    now: NOW,
    stopped: { ms: 300 },
    progress: progress({ claude: { label: "2.1.325", state: "ready", fetched: true }, codex: { label: "0.169.0", state: "deferred" } }, "tailer producer 1240/4880", { threads: { done: 1240, total: 4880 } }),
  })
  assert.deepEqual(view.steps.map((step) => step.key), ["stop", "claude", "threads"])
  assert.equal(view.steps[1]!.note, "downloaded")
  assert.deepEqual(view.steps[2], { key: "threads", label: "Loading threads", state: "live", note: "1,240 of 4,880", fraction: 1240 / 4880 })
})

test("a boot that has not written anything yet says it is starting the server", () => {
  const view = bootView({ kind: "restart", startedAt: NOW - 1_000, now: NOW, stopped: "stopping", progress: null })
  assert.deepEqual(view.steps, [{ key: "stop", label: "Stopping the server", state: "live" }, { key: "start", label: "Starting the server", state: "todo" }])
  const forked = bootView({ kind: "restart", startedAt: NOW - 1_000, now: NOW, stopped: { ms: 300 }, progress: null })
  assert.deepEqual(forked.steps.at(-1), { key: "start", label: "Starting the server", state: "live" })
})

test("an update downloading ahead of its restart: the release installing, then its runtimes", () => {
  const installing = bootView({ kind: "prepare", version: "0.15.56", startedAt: NOW - 3_000, now: NOW, progress: null, installed: false, runtimes: {} })
  assert.equal(installing.title, "Getting 0.15.56 ready")
  assert.deepEqual(installing.steps, [{ key: "release", label: "Frizz", version: "0.15.56", state: "live", note: "installing" }])
  assert.equal(installing.openNow, false, "nothing to open early: the old server is still serving")

  const downloading = bootView({
    kind: "prepare",
    version: "0.15.56",
    startedAt: NOW - 90_000,
    now: NOW,
    progress: null,
    installed: true,
    runtimes: {
      claude: { label: "2.1.325", state: "ready" },
      codex: { label: "0.169.0", state: "downloading", received: 143 * MB, total: 348 * MB, bytesPerSecond: 520_000 },
    },
    platform: "linux",
  })
  assert.deepEqual(downloading.steps.map((step) => [step.key, step.state, step.note]), [
    ["release", "done", "installed"],
    ["claude", "done", "on this machine"],
    ["codex", "live", "41%"],
  ])
  assert.equal(downloading.openNow, false)
  assert.equal(downloading.callout, undefined)
})

test("an update built from source (frizz-dev): each step with the time it took, or has taken so far", () => {
  const view = bootView({
    kind: "prepare",
    startedAt: NOW - 6_000,
    now: NOW,
    progress: null,
    installed: true,
    runtimes: {},
    build: [
      { key: "capture", label: "Copying the source", state: "done", startedAt: NOW - 6_000, endedAt: NOW - 5_300 },
      { key: "typecheck", label: "Type-checking", state: "live", startedAt: NOW - 5_300 },
      { key: "web", label: "Building the web UI", state: "done", startedAt: NOW - 5_300, endedAt: NOW - 3_100 },
      { key: "runtime", label: "Building the server", state: "failed", startedAt: NOW - 5_300, endedAt: NOW - 4_800 },
      { key: "finalize", label: "Finishing the build", state: "todo" },
    ],
  })
  assert.equal(view.title, "Building the update")
  assert.deepEqual(view.steps.map((step) => [step.key, step.state, step.note]), [
    ["capture", "done", "700ms"],
    ["typecheck", "live", "5s"],
    ["web", "done", "2s"],
    ["runtime", "stalled", "500ms"],
    ["finalize", "todo", undefined],
  ])
  // Only the running step carries its age, for a surface that counts it up between polls.
  assert.deepEqual(view.steps.map((step) => step.elapsedMs), [undefined, 5_300, undefined, undefined, undefined])
  // No install and no downloads: a build replaces both, and nothing can open early.
  assert.ok(!view.steps.some((step) => step.key === "release"))
  assert.equal(view.openNow, false)
  assert.equal(bootView({ kind: "prepare", version: "a1b2c3d", startedAt: NOW, now: NOW, progress: null, installed: true, runtimes: {}, build: [] }).title, "Building a1b2c3d")
})

test("the status row's chip reads a background download as a share and a time left", () => {
  assert.deepEqual(runtimeDownloadChips({}), [])
  const chips = runtimeDownloadChips({
    codex: { backend: "codex", label: "0.169.0", state: "downloading", received: 223 * MB, total: 348 * MB, bytesPerSecond: 700_000 },
    claude: { backend: "claude", label: "2.1.330", state: "ready", received: 230 * MB, total: 230 * MB, bytesPerSecond: 0 },
  })
  assert.equal(chips.length, 1, "a download that has landed is gone")
  assert.equal(chips[0]!.name, "Codex")
  assert.equal(chips[0]!.state, "live")
  assert.equal(chips[0]!.reading, "64% · 3m")
  assert.equal(chips[0]!.detail, "Downloading Codex 0.169.0: 223 of 348 MB · 700 KB/s · about 3m left. A new Codex thread waits for it.")
  const stalled = runtimeDownloadChips({ codex: { backend: "codex", label: "0.169.0", state: "stalled", received: 223 * MB, total: 348 * MB, bytesPerSecond: 0, stalledForMs: 31_000 } })
  assert.equal(stalled[0]!.state, "stalled")
  assert.equal(stalled[0]!.reading, "stalled")
})

// The board's card and the recovery page name the running step; through launch ownership and the runtime
// checks that step is the server starting, never the threads loading before they are (pullfrog on #229).
test("startup before the threads keeps the server starting, and the threads pending until they load", () => {
  const keys = (view: ReturnType<typeof bootView>) => view.steps.map((step) => `${step.key}:${step.state}`)
  const stopped = { version: "0.15.55", ms: 900 }
  const at = (phase: string, runtimes: Parameters<typeof progress>[0] = {}, extra: Parameters<typeof progress>[2] = {}) =>
    bootView({ kind: "update", version: "0.15.56", startedAt: NOW - 5_000, now: NOW, stopped, progress: progress(runtimes, phase, extra), platform: "darwin" })
  assert.deepEqual(keys(at("launch ownership")), ["stop:done", "start:live", "threads:todo"])
  assert.deepEqual(keys(at("runtimes", { claude: { label: "2.1.325", state: "ready" } })), ["stop:done", "claude:done", "start:live", "threads:todo"])
  assert.deepEqual(keys(at("runtimes", { codex: { label: "0.169.0", state: "downloading", received: MB, total: 348 * MB, bytesPerSecond: MB } })), ["stop:done", "codex:live", "threads:todo"], "a download is the running step itself")
  for (const phase of ["database", "context: a1b2", "application", "board producer", "a phase added later"])
    assert.deepEqual(keys(at(phase, { claude: { label: "2.1.325", state: "ready" } })), ["stop:done", "claude:done", "start:live", "threads:todo"], phase)
  assert.deepEqual(keys(at("tailer producer 10/40", { claude: { label: "2.1.325", state: "ready" } }, { threads: { done: 10, total: 40 } })), ["stop:done", "claude:done", "threads:live"])
  assert.deepEqual(keys(at("HTTP listen", { claude: { label: "2.1.325", state: "ready" } })), ["stop:done", "claude:done", "threads:live"], "the board finishing after its threads loaded")
})

test("every startup phase after the tailer reads as threads loaded, and none before it does", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8")
  const union = /export type ServerStartupPhase =([^;]+?)\n\n/.exec(source)?.[1] ?? ""
  const phases = [...union.matchAll(/\|\s*"([^"]+)"/g)].map((m) => m[1]!)
  const tailer = phases.indexOf("tailer producer")
  assert.ok(tailer > 0, "the union lists the tailer phase")
  assert.deepEqual(phases.slice(tailer + 1).filter((phase) => !THREADS_LOADED_PHASES.has(phase)), [])
  assert.deepEqual(phases.slice(0, tailer).filter((phase) => THREADS_LOADED_PHASES.has(phase)), [])
})

// THE CARD'S PROMISE, OVER WHOLE RUNS (2026-12-05). The restart card and the recovery page draw the phases
// and the running step bootPhases and bootNow read from each view the launcher sends; the card changed
// height because that reading changed shape mid-run. So play every kind of run the launcher reports, frame
// by frame as this module builds them, and hold the reading to what the card relies on: one track all the
// way through, one phase running at a time with every phase before it full, and a step always named.
test("through a whole restart or update, the card's track keeps its phases and fills in order", () => {
  const stopped = { version: "0.15.55", ms: 900 }
  const codex = (state: BootRuntime["state"], received = 0, extra: Partial<BootRuntime> = {}): BootRuntime => ({ label: "0.169.0", state, received, total: 348 * MB, bytesPerSecond: 480_000, ...extra })
  const claudeReady: BootRuntime = { label: "2.1.325", state: "ready" }
  const runs = (["restart", "update"] as const).map((kind) => {
    const at = (stop: NonNullable<Parameters<typeof bootView>[0]["stopped"]>, p: BootProgress | null, openNowRequested = false) =>
      bootView({ kind, ...(kind === "update" ? { version: "0.15.56" } : {}), startedAt: NOW - 5_000, now: NOW, stopped: stop, progress: p, openNowRequested, platform: "darwin" })
    return [
      at("stopping", null),
      at(stopped, null),
      at(stopped, progress({}, "launch ownership")),
      at(stopped, progress({ claude: { label: "2.1.325", state: "checking" } })),
      at(stopped, progress({ claude: claudeReady, codex: { label: "0.169.0", state: "resolving" } })),
      at(stopped, progress({ claude: claudeReady, codex: codex("downloading", 12 * MB) })),
      at(stopped, progress({ claude: claudeReady, codex: codex("downloading", 212 * MB) })),
      at(stopped, progress({ claude: claudeReady, codex: codex("stalled", 212 * MB, { bytesPerSecond: 0, stalledForMs: 42_000 }) })),
      at(stopped, progress({ claude: claudeReady, codex: codex("downloading", 300 * MB) }), true),
      at(stopped, progress({ claude: claudeReady, codex: codex("unpacking", 348 * MB) })),
      at(stopped, progress({ claude: claudeReady, codex: { label: "0.169.0", state: "ready", fetched: true } })),
      at(stopped, progress({ claude: claudeReady, codex: { label: "0.169.0", state: "ready", fetched: true } }, "tailer producer 10/40", { threads: { done: 10, total: 40 } })),
      at(stopped, progress({ claude: claudeReady, codex: { label: "0.169.0", state: "ready", fetched: true } }, "tailer producer 40/40", { threads: { done: 40, total: 40 } })),
    ]
  })
  for (const frames of runs) {
    const track = bootPhases(frames[0]!).map((phase) => phase.key).join()
    assert.equal(track, "stop,start,threads")
    let reached = 0
    let floor = 0
    frames.forEach((view, i) => {
      const phases = bootPhases(view)
      assert.equal(phases.map((phase) => phase.key).join(), track, `frame ${i} keeps the track`)
      const running = phases.flatMap((phase, at) => (phase.state === "live" || phase.state === "stalled" ? [at] : []))
      assert.ok(running.length <= 1, `frame ${i} runs one phase at a time`)
      const at = running[0] ?? phases.findIndex((phase) => phase.state !== "done")
      assert.ok(at >= reached, `frame ${i} never runs an earlier phase again`)
      // Where the running phase's fill starts from never drops within it, so a bar never waits for a reading
      // to catch up with where an earlier frame already took it.
      const lowest = phases[at]?.exact ?? phases[at]?.creep?.[0] ?? 0
      if (at === reached) assert.ok(lowest >= floor - 1e-9, `frame ${i}: the running phase starts at ${lowest}, below ${floor}`)
      floor = at === reached ? Math.max(floor, lowest) : lowest
      reached = Math.max(reached, at)
      assert.ok(phases.slice(0, at).every((phase) => phase.state === "done"), `frame ${i}: every phase before the running one is full`)
      assert.ok(bootNow(view).label, `frame ${i} names a step`)
      if (view.steps.some((step) => step.state === "stalled")) assert.equal(bootNow(view).state, "stalled", `frame ${i}: a stalled download reads as stalled`)
    })
    assert.ok(bootPhases(frames.at(-1)!, true).every((phase) => phase.state === "done" && phase.exact === 1))
  }
})

// What the bars actually paint over the same kind of run, through the fills both renderers move. A step with
// no reading creeps, so the server starting and Codex connecting carry Start's bar ahead of the download's
// first reading, and it held there until the bytes caught up (pullfrog on #229). Three seconds a frame.
test("through a whole update, every reading that moves a phase on moves its bar", () => {
  const stopped = { version: "0.15.55", ms: 900 }
  const claude: BootRuntime = { label: "2.1.325", state: "ready" }
  const codex = (state: BootRuntime["state"], received = 0): BootRuntime => ({ label: "0.169.0", state, received, total: 348 * MB, bytesPerSecond: 480_000 })
  const fetched: BootRuntime = { label: "0.169.0", state: "ready", fetched: true }
  const at = (p: BootProgress | null) => bootView({ kind: "update", version: "0.15.56", startedAt: NOW - 5_000, now: NOW, stopped, progress: p, platform: "darwin" })
  const run = [
    at(null),
    at(progress({}, "launch ownership")),
    at(progress({ claude, codex: { label: "0.169.0", state: "resolving" } })),
    ...[12, 87, 174, 261, 340].map((mb) => at(progress({ claude, codex: codex("downloading", mb * MB) }))),
    at(progress({ claude, codex: codex("unpacking", 348 * MB) })),
    at(progress({ claude, codex: fetched }, "database")),
    at(progress({ claude, codex: fetched }, "tailer producer")),
    ...[0, 10, 25, 40].map((done) => at(progress({ claude, codex: fetched }, `tailer producer ${done}/40`, { threads: { done, total: 40 } }))),
  ]
  const fills: BootFill[] = []
  let t = 0
  let last: BootPhase[] = []
  for (const [i, view] of run.entries()) {
    const phases = bootPhases(view)
    phases.forEach((phase, k) => { fills[k] = bootFillRead(fills[k] ?? {}, phase.exact, phase.creep, t) })
    const before = fills.map((fill) => fill.v)
    for (const end = t + 3_000; t < end; t += 16) for (const fill of fills) bootFillStep(fill, t + 16, 16, BOOT_FILL_FOLLOW_MS, BOOT_FILL_CREEP_MS, BOOT_FILL_CREEP_SETTLED_MS, false)
    phases.forEach((phase, k) => {
      const was = last[k]?.exact
      if (phase.exact !== undefined && was !== undefined && phase.exact > was + 1e-9) assert.ok(fills[k]!.v > before[k]! + 0.001, `frame ${i}: ${phase.key} read ${was} then ${phase.exact}, and its bar stayed at ${before[k]}`)
      assert.ok(fills[k]!.v >= before[k]!, `frame ${i}: ${phase.key}'s bar went back`)
    })
    last = phases
  }
  assert.ok(fills.every((fill) => fill.v > 0.999), "the run's end fills every bar")
})
