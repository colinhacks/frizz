import assert from "node:assert/strict"
import { test } from "node:test"
import { BOOT_FILL_CREEP_MS, BOOT_FILL_CREEP_SETTLED_MS, BOOT_FILL_FOLLOW_MS, BOOT_PHASE_LABELS, BOOT_PREPARED_LABELS, BOOT_READY_LABEL, BOOT_RUNTIME_BACKGROUND_NOTE, BOOT_SILENT_LEAD, BOOT_STEP_LABELS, bootFillRead, bootFillStep, bootNow, bootPhases, bootViewTitle, preparedTarget, type BootFill, type BootView, type BootViewStep } from "./boot-view.ts"

// The board reads what an update gets ready back out of the launcher's prepare title, so the reading has
// to invert the spelling for every title the launcher can write, whatever the words are.
test("a prepare title reads back as the release or commit it names, and whether it is a build", () => {
  for (const build of [false, true]) {
    for (const version of [undefined, "0.5.0", "a1b2c3d-dirty", "1.0.0 beta"]) {
      assert.deepEqual(preparedTarget(bootViewTitle("prepare", version, build)), { build, ...(version ? { version } : {}) })
    }
  }
  assert.deepEqual(preparedTarget("Something else entirely"), { build: false })
})

const view = (kind: BootView["kind"], steps: BootViewStep[], title = bootViewTitle(kind)): BootView => ({ kind, title, elapsedMs: 0, openNow: false, steps })
const keys = (v: BootView) => bootPhases(v).map((phase) => phase.key).join()
const stopped: BootViewStep = { key: "stop", label: "Stopped", version: "0.4.2", state: "done", note: "900ms" }
const claude: BootViewStep = { key: "claude", label: "Claude Code", state: "done", note: "on this Mac" }
const codex: BootViewStep = { key: "codex", label: "Codex", state: "done", note: "on this Mac" }

// The card's track is chosen on a restart's first frame and must not change as the launcher's steps arrive:
// that change is what made the card jump.
test("a restart's phases are the same from the page's first frame to the threads loading", () => {
  const frames = [
    view("restart", [{ key: "stop", label: BOOT_STEP_LABELS.stop.live, state: "live" }, { key: "start", label: BOOT_STEP_LABELS.start.live, state: "todo" }]),
    view("restart", [stopped, { key: "start", label: BOOT_STEP_LABELS.start.live, state: "live" }]),
    view("restart", [stopped, claude, codex, { key: "start", label: BOOT_STEP_LABELS.start.live, state: "live" }, { key: "threads", label: BOOT_STEP_LABELS.threads.todo, state: "todo" }]),
    view("restart", [stopped, claude, codex, { key: "threads", label: BOOT_STEP_LABELS.threads.live, state: "live", fraction: 0.25 }]),
  ]
  for (const frame of frames) assert.equal(keys(frame), "stop,start,threads")
  assert.deepEqual(bootPhases(frames[0]!).map((p) => p.state), ["live", "todo", "todo"])
  assert.deepEqual(bootPhases(frames[1]!).map((p) => p.state), ["done", "live", "todo"])
  // Through launch ownership and the runtime checks the launcher keeps "Starting the server" running, and a
  // pending "Load threads" stays pending until it says otherwise.
  assert.deepEqual(bootPhases(frames[2]!).map((p) => p.state), ["done", "live", "todo"])
  assert.equal(bootNow(frames[2]!).label, BOOT_STEP_LABELS.start.live)
  assert.deepEqual(bootPhases(view("restart", [stopped, claude, codex, { key: "threads", label: BOOT_STEP_LABELS.threads.todo, state: "todo" }])).map((p) => p.state), ["done", "done", "todo"])
  assert.equal(bootPhases(frames[3]!)[2]!.exact, 0.25)
  assert.deepEqual(bootPhases(frames[1]!)[1]!.creep, [0, 0.75], "a step with no reading creeps inside its slice")
  assert.deepEqual(bootPhases(frames[0]!, true).map((p) => p.state), ["done", "done", "done"])
})

test("an update led by a download or a build keeps that phase first, named for which it was", () => {
  const built = view("update", [{ key: "prepared", label: BOOT_PREPARED_LABELS.build, version: "e4f5a6b", state: "done" }, { key: "stop", label: BOOT_STEP_LABELS.stop.live, state: "live" }])
  assert.equal(keys(built), "prepared,stop,start,threads")
  assert.equal(bootPhases(built)[0]!.label, BOOT_PHASE_LABELS.build.label)
  const downloaded = view("update", [{ key: "prepared", label: BOOT_PREPARED_LABELS.download, state: "done" }, stopped])
  assert.equal(bootPhases(downloaded)[0]!.label, BOOT_PHASE_LABELS.prepared.label)
  const building = view("prepare", [{ key: "capture", label: "Copying the source", state: "done" }, { key: "typecheck", label: "Type-checking", state: "live" }, { key: "web", label: "Building the web UI", state: "todo" }], bootViewTitle("prepare", undefined, true))
  assert.equal(keys(building), "prepared,stop,start,threads")
  assert.deepEqual(bootPhases(building)[0], { key: "prepared", label: "Build", short: "Build", state: "live", creep: [1 / 3, 1.75 / 3] })
  assert.equal(keys(view("start", [claude])), "start,threads", "a first boot stops nothing")
})

test("the running step's slot names the step, its reading, and what is worth a second line", () => {
  const downloading: BootViewStep = { key: "codex", label: "Downloading Codex", version: "0.169.0", state: "live", note: "60%", fraction: 0.6, meta: "212 of 348 MB" }
  assert.deepEqual(bootNow(view("restart", [stopped, claude, downloading])), { state: "live", label: "Downloading Codex", version: "0.169.0", note: "60%", line: "212 of 348 MB" })
  assert.deepEqual(bootNow(view("restart", [stopped, claude, codex, { key: "threads", label: BOOT_STEP_LABELS.threads.live, state: "live" }])), { state: "live", label: BOOT_STEP_LABELS.threads.live, line: "Claude Code and Codex ready" })
  assert.deepEqual(bootNow(view("restart", [stopped, { key: "start", label: BOOT_STEP_LABELS.start.live, state: "live" }])), { state: "live", label: BOOT_STEP_LABELS.start.live, line: "Stopped 0.4.2 · 900ms" })
  // Codex connecting, nothing to read yet: Claude Code's version and place are not Codex's.
  const connecting: BootViewStep = { key: "codex", label: "Downloading Codex", version: "0.169.0", state: "live", note: "connecting" }
  assert.equal(bootNow(view("update", [stopped, claude, connecting])).line, "Claude Code ready")
  assert.equal(bootNow(view("restart", [{ key: "stop", label: BOOT_STEP_LABELS.stop.live, state: "live" }]), false, "Waiting for the old server").line, "Waiting for the old server")
  assert.deepEqual(bootNow(view("restart", [stopped]), true), { state: "done", label: BOOT_READY_LABEL })
})

// Open Frizz now leaves a runtime downloading behind the board: its step is done, but it is not ready.
test("a runtime the boot stopped waiting on reads as finishing, never as ready", () => {
  const behind: BootViewStep = { key: "claude", label: "Claude Code", version: "2.1.325", state: "done", note: BOOT_RUNTIME_BACKGROUND_NOTE }
  const threads: BootViewStep = { key: "threads", label: BOOT_STEP_LABELS.threads.live, state: "live" }
  assert.equal(bootNow(view("update", [stopped, behind, codex, threads])).line, `Claude Code ${BOOT_RUNTIME_BACKGROUND_NOTE}`)
  assert.equal(bootNow(view("update", [stopped, claude, codex, threads])).line, "Claude Code and Codex ready")
})

test("a stalled step with no reading holds its fill, and the slot names it stalled", () => {
  const silent = view("restart", [stopped, { key: "start", label: BOOT_STEP_LABELS.start.live, state: "stalled", meta: `${BOOT_SILENT_LEAD} 12s` }])
  const start = bootPhases(silent)[1]!
  assert.equal(start.state, "stalled")
  assert.equal(start.exact, undefined)
  assert.equal(start.creep, undefined)
  assert.deepEqual(bootNow(silent), { state: "stalled", label: BOOT_STEP_LABELS.start.live, line: `${BOOT_SILENT_LEAD} 12s` })
})

// Start's steps share it by the work they stand for: a runtime found on disk was an instant's check, and
// the server's own start is held a share from the first frame, so a download fills Start by itself and a
// finished one leaves room for the start after it.
test("a runtime download fills Start by its own progress, not by the checks beside it", () => {
  const onDisk: BootViewStep = { key: "claude", label: "Claude Code", state: "done", note: "on this Mac" }
  const downloading: BootViewStep = { key: "codex", label: "Downloading Codex", state: "live", fraction: 0.12, meta: "44 of 348 MB" }
  const start = (steps: BootViewStep[]) => bootPhases(view("update", [stopped, ...steps]))[1]!
  assert.equal(start([onDisk, downloading]).exact, 0.06)
  const fetched: BootViewStep = { key: "codex", label: "Codex", state: "done", note: "downloaded" }
  assert.deepEqual(start([onDisk, fetched, { key: "start", label: BOOT_STEP_LABELS.start.live, state: "live" }]).creep, [0.5, 0.875])
})

// The track's frames run only while a fill moves: a fill at its reading, a held one, and a creep that has
// run its course all stop them, and a fill never heads anywhere but forward.
const frames = (fill: BootFill, from: number, ms: number) => {
  let moving = true
  for (let t = from + 16; t <= from + ms; t += 16) moving = bootFillStep(fill, t, 16, BOOT_FILL_FOLLOW_MS, BOOT_FILL_CREEP_MS, BOOT_FILL_CREEP_SETTLED_MS, false)
  return moving
}

test("a fill heads for its reading, creeps toward the end of its slice, or holds, and says when it has stopped", () => {
  const reading = bootFillRead({}, 0.2, undefined, 0)
  bootFillRead(reading, 0.6, undefined, 0)
  assert.equal(frames(reading, 0, 1_000), true)
  assert.equal(frames(reading, 1_000, 3_000), false)
  assert.equal(reading.v, 0.6)
  const held = bootFillRead({}, 0.4, undefined, 0)
  bootFillRead(held, undefined, undefined, 0)
  assert.equal(frames(held, 0, 1_000), false, "a stalled step with no reading holds where it is")
  assert.equal(held.v, 0.4)
  const creeping = bootFillRead({}, undefined, [0, 0.75], 0)
  assert.equal(frames(creeping, 0, 2_000), true, "a young creep still moves")
  assert.ok(creeping.v > 0 && creeping.v < 0.75)
  assert.equal(frames(creeping, 2_000, 58_000), false, "an old one has nothing left worth a frame")
  assert.ok(creeping.v < 0.75, "a creep never claims the step is done")
})

// A creep runs ahead of a reading that arrives after it (the server starting, then a download), and the bar
// sat still until the reading caught up: Start held at 48% while Codex went from 12% to 75% (pullfrog on #229).
test("a reading that lands behind its fill moves the bar from where it is, and the phase's end fills it", () => {
  const fill = bootFillRead({}, undefined, [0, 0.75], 0)
  frames(fill, 0, 3_000)
  const crept = fill.v
  assert.ok(crept > 0.4)
  let t = 3_000
  const at = (exact: number) => {
    bootFillRead(fill, exact, undefined, t)
    frames(fill, t, 3_000)
    t += 3_000
    return fill.v
  }
  assert.equal(at(0.06), crept, "the first reading behind the fill holds it")
  let last = crept
  for (const exact of [0.15, 0.25, 0.375, 0.5]) {
    const v = at(exact)
    assert.ok(v > last + 0.01, `${exact} moved the bar on from ${last} to ${v}`)
    last = v
  }
  assert.ok(at(1) > 0.999, "the phase's end fills it")
})
