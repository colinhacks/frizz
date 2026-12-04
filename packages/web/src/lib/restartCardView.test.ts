import assert from "node:assert/strict"
import { test } from "node:test"
import { BOOT_RUNTIME_NAMES, BOOT_SILENT_LEAD, BOOT_STEP_LABELS, bootPhases, bootViewTitle, type BootView } from "@frizz/shared"
import {
  doneLabel,
  PREPARE_SIGHTING_MS,
  readyCardView,
  restartCardView,
  sightPrepare,
  silentCardView,
  startRestartRecord,
  updatedNoticeChangelogVersion,
  updatedNoticeText,
} from "./restartCardView.ts"

// The card's words are the launcher's (@frizz/shared/boot-view) or the page's own, and none is pinned
// here: these tests read the card's shape (which steps, in which states, with which readings) and that
// the page's frames name things the way the launcher does.
const prepareView = (title: string, elapsedMs: number): BootView => ({ kind: "prepare", title, elapsedMs, openNow: false, steps: [] })
const steps = (view: BootView) => view.steps.map((step) => `${step.key}:${step.state}${step.version ? ` ${step.version}` : ""}${step.note ? ` · ${step.note}` : ""}`)

test("a download watched before the restart leads the card, with how long it took", () => {
  let seen = sightPrepare(null, prepareView(bootViewTitle("prepare", "0.5.0"), 10_000), 100_000)
  // Three minutes later (a phone that left Safari polls nothing), an answer half a second slow implies a
  // slightly later start: the earliest start holds.
  seen = sightPrepare(seen, prepareView(bootViewTitle("prepare", "0.5.0"), 210_000), 300_500)
  assert.equal(seen.startedAt, 90_000)
  const record = startRestartRecord({ now: 342_000, update: false, version: "0.4.2", updateVersion: "0.5.0", prepare: seen })
  assert.deepEqual(record, { startedAt: 342_000, kind: "update", from: "0.4.2", to: "0.5.0", prepared: { build: false, ms: 252_000 } })
  const view = restartCardView(record, undefined, 343_000)
  assert.equal(view.title, bootViewTitle("update", "0.5.0"))
  assert.equal(view.elapsedMs, 1_000)
  assert.deepEqual(steps(view), ["prepared:done 0.5.0 · 4m 12s", "stop:live", "start:todo"])
  assert.deepEqual(view.steps.slice(1).map((step) => step.label), [BOOT_STEP_LABELS.stop.live, BOOT_STEP_LABELS.start.live])
})

test("a download retried after a pause, or retargeted, starts its own count", () => {
  const first = sightPrepare(null, prepareView(bootViewTitle("prepare", "0.5.0"), 30_000), 100_000)
  // Abandoned, then started again ten minutes later: the lead row counts the second attempt only.
  const retried = sightPrepare(first, prepareView(bootViewTitle("prepare", "0.5.0"), 5_000), 700_000)
  assert.equal(retried.startedAt, 695_000)
  // Moved on to a newer version between two polls: a new download, a new start.
  const retargeted = sightPrepare(first, prepareView(bootViewTitle("prepare", "0.5.1"), 2_000), 101_000)
  assert.equal(retargeted.startedAt, 99_000)
  assert.equal(retargeted.version, "0.5.1")
  // The same download seen again a poll later keeps its earliest start.
  assert.equal(sightPrepare(first, prepareView(bootViewTitle("prepare", "0.5.0"), 30_500), 101_000).startedAt, 70_000)
})

test("frizz-dev's source build reads as a build, named by its commit", () => {
  const seen = sightPrepare(null, prepareView(bootViewTitle("prepare", "a1b2c3d", true), 6_000), 50_000)
  assert.deepEqual([seen.build, seen.version], [true, "a1b2c3d"])
  const record = startRestartRecord({ now: 80_000, update: false, prepare: seen })
  assert.deepEqual(record.prepared, { build: true, ms: 36_000 })
  assert.equal(restartCardView(record, undefined, 80_000).steps[0]!.version, "a1b2c3d")
  assert.equal(sightPrepare(null, prepareView(bootViewTitle("prepare", undefined, true), 0), 0).version, undefined)
  assert.equal(sightPrepare(null, prepareView(bootViewTitle("prepare"), 0), 0).build, false)
})

test("a download last seen a minute before is not this restart's, and a plain restart says so", () => {
  const stale = sightPrepare(null, prepareView(bootViewTitle("prepare", "0.5.0"), 0), 0)
  const record = startRestartRecord({ now: PREPARE_SIGHTING_MS + 1, update: false, version: "0.4.2", updateVersion: "0.5.0", prepare: stale })
  assert.equal(record.kind, "restart")
  assert.equal(record.to, undefined, "a restart names no target")
  const view = restartCardView(record, undefined, PREPARE_SIGHTING_MS + 1)
  assert.equal(view.title, bootViewTitle("restart"))
  assert.deepEqual(steps(view), ["stop:live", "start:todo"])
})

test("the launcher's checklist replaces the first frame, under the same lead, and the clock never runs back", () => {
  const record = startRestartRecord({ now: 1_000, update: true, version: "0.4.2", updateVersion: "0.5.0", prepare: sightPrepare(null, prepareView(bootViewTitle("prepare", "0.5.0"), 60_000), 1_000) })
  // A launcher that replaced itself starts its own count again: 2s where the page has counted 12s.
  const launcher: BootView = {
    kind: "update",
    title: bootViewTitle("update", "0.5.0"),
    elapsedMs: 2_000,
    openNow: false,
    steps: [{ key: "stop", label: "Stopped", version: "0.4.2", state: "done", note: "900ms" }, { key: "threads", label: BOOT_STEP_LABELS.threads.live, state: "live", note: "3 of 4", fraction: 0.75 }],
  }
  const view = restartCardView(record, launcher, 13_000)
  assert.equal(view.title, restartCardView(record, undefined, 13_000).title, "the title holds when the launcher speaks")
  assert.equal(view.elapsedMs, 12_000)
  assert.deepEqual(steps(view), ["prepared:done 0.5.0 · 1m 00s", "stop:done 0.4.2 · 900ms", "threads:live · 3 of 4"])
  // A launcher further along than the page (a page that arrived late) keeps the launcher's count.
  assert.equal(restartCardView(record, { ...launcher, elapsedMs: 40_000 }, 13_000).elapsedMs, 40_000)
})

test("a source build shown under the overlay keeps its own steps and gets no lead row", () => {
  const record = startRestartRecord({ now: 0, update: true, prepare: null })
  const build: BootView = { kind: "prepare", title: bootViewTitle("prepare", undefined, true), elapsedMs: 5_000, openNow: false, steps: [{ key: "typecheck", label: "Type-checking", state: "live" }] }
  const view = restartCardView(record, build, 3_000)
  assert.equal(view.title, build.title)
  assert.deepEqual(steps(view), ["typecheck:live"])
})

test("the ready frame ticks every step, drops the readings still on their way and names the version that answered", () => {
  const last: BootView = {
    kind: "update",
    title: bootViewTitle("update", "0.5.0"),
    elapsedMs: 19_000,
    openNow: true,
    hint: "slow",
    callout: { text: "Frizz can open now." },
    steps: [
      { key: "stop", label: "Stopped", version: "0.4.2", state: "done", note: "900ms" },
      { key: "codex", label: "Downloading Codex", version: "0.169.0", state: "stalled", note: "60%", fraction: 0.6, meta: "No data for 42s" },
      { key: "threads", label: BOOT_STEP_LABELS.threads.live, state: "live", note: "3,902 of 4,880", fraction: 0.8 },
    ],
  }
  const ready = readyCardView(last, "0.5.0")
  assert.ok(ready.title.includes("0.5.0"))
  assert.equal(ready.openNow, false)
  assert.equal(ready.callout, undefined)
  assert.deepEqual(steps(ready), ["stop:done 0.4.2 · 900ms", "codex:done 0.169.0", "threads:done"])
  assert.deepEqual(ready.steps.map((step) => step.label), ["Stopped", BOOT_RUNTIME_NAMES.codex, BOOT_STEP_LABELS.threads.done])
  assert.ok(!readyCardView(last, undefined).title.includes("undefined"))
})

test("every step the launcher names by what it is doing has a name for when it is done", () => {
  for (const [key, labels] of Object.entries(BOOT_STEP_LABELS)) {
    for (const running of Object.values(labels).filter((label) => label !== labels.done)) assert.equal(doneLabel({ key, label: running }), labels.done)
  }
  for (const [key, name] of Object.entries(BOOT_RUNTIME_NAMES)) assert.equal(doneLabel({ key, label: `Downloading ${name}` }), name)
  assert.equal(doneLabel({ key: "typecheck", label: "Type-checking" }), "Type-checking", "a source build's step keeps its label")
})

test("the reloaded page's notice reads only a well-formed note", () => {
  assert.ok(updatedNoticeText(JSON.stringify({ from: "0.4.2", to: "0.5.0" }))?.includes("0.5.0"))
  assert.equal(updatedNoticeText(null), null)
  assert.equal(updatedNoticeText("{"), null)
  assert.equal(updatedNoticeText(JSON.stringify({ to: "" })), null)
})

test("only a published release's notice opens the changelog", () => {
  assert.equal(updatedNoticeChangelogVersion(JSON.stringify({ from: "0.4.2", to: "0.5.0" })), "0.5.0")
  const dev = JSON.stringify({ from: "a1b2c3d", to: "e4f5a6b-dirty", dev: true })
  assert.equal(updatedNoticeText(dev), "Updated Frizz to e4f5a6b-dirty")
  assert.equal(updatedNoticeChangelogVersion(dev), null)
  assert.equal(updatedNoticeChangelogVersion(null), null)
})

// frizz-dev re-running after its build, or a launcher that updated itself, reports its own first boot. The
// card is still the same restart: its title and its track (Build, Stop, Start, Load threads) stay.
test("a launcher that replaced itself mid-restart keeps the card's title and track", () => {
  const record = { startedAt: 0, kind: "update" as const, from: "a1b2c3d", to: "e4f5a6b", prepared: { build: true, ms: 38_000 } }
  const first = restartCardView(record, undefined, 1_000)
  const relaunched: BootView = { kind: "start", title: bootViewTitle("start"), elapsedMs: 900, openNow: false, steps: [{ key: "threads", label: BOOT_STEP_LABELS.threads.live, state: "live", fraction: 0.4 }] }
  const later = restartCardView(record, relaunched, 9_000)
  assert.equal(later.title, first.title)
  assert.deepEqual(bootPhases(later).map((phase) => phase.key), bootPhases(first).map((phase) => phase.key))
  assert.deepEqual(bootPhases(later).map((phase) => phase.state), ["done", "done", "done", "live"])
})

test("a launcher gone silent stalls the running step, with the silence as its reading and no Open Frizz now", () => {
  const offered: BootView = {
    kind: "update", title: bootViewTitle("update", "0.5.0"), elapsedMs: 9_000, openNow: true, hint: "slow",
    callout: { lead: "This connection is slow.", text: "Frizz can open now.", short: "Slow connection." },
    steps: [{ key: "stop", label: "Stopped", state: "done" }, { key: "codex", label: "Downloading Codex", state: "live", fraction: 0.4, meta: "140 of 348 MB" }, { key: "threads", label: BOOT_STEP_LABELS.threads.todo, state: "todo" }],
  }
  const silent = silentCardView(offered, "12s")
  assert.deepEqual(steps(silent), ["stop:done", "codex:stalled", "threads:todo"])
  assert.equal(silent.steps[1]!.meta, `${BOOT_SILENT_LEAD} 12s`)
  assert.equal(silent.openNow, false)
  assert.equal(silent.callout, undefined)
  // Between two steps, nothing running: the next one is the one waiting on the silence.
  const between = silentCardView({ ...offered, steps: [offered.steps[0]!, { key: "threads", label: BOOT_STEP_LABELS.threads.todo, state: "todo" }] }, "12s")
  assert.deepEqual(steps(between), ["stop:done", "threads:stalled"])
})
