import assert from "node:assert/strict"
import { test } from "node:test"
import type { BootView } from "@frizz/shared"
import {
  PREPARE_SIGHTING_MS,
  pastTense,
  readyCardView,
  restartCardView,
  sightPrepare,
  startRestartRecord,
  updatedNoticeText,
} from "./restartCardView.ts"

const prepareView = (title: string, elapsedMs: number): BootView => ({ kind: "prepare", title, elapsedMs, openNow: false, steps: [] })
const steps = (view: BootView) => view.steps.map((step) => `${step.key}:${step.state}:${step.label}${step.version ? ` ${step.version}` : ""}${step.note ? ` · ${step.note}` : ""}`)

test("a download watched before the restart leads the card, with how long it took", () => {
  let seen = sightPrepare(null, prepareView("Getting 0.5.0 ready", 10_000), 100_000)
  // Three minutes later (a phone that left Safari polls nothing), an answer half a second slow implies a
  // slightly later start: the earliest start holds.
  seen = sightPrepare(seen, prepareView("Getting 0.5.0 ready", 210_000), 300_500)
  assert.equal(seen.startedAt, 90_000)
  const record = startRestartRecord({ now: 342_000, update: false, version: "0.4.2", updateVersion: "0.5.0", prepare: seen })
  assert.deepEqual(record, { startedAt: 342_000, kind: "update", from: "0.4.2", to: "0.5.0", prepared: { build: false, ms: 252_000 } })
  const view = restartCardView(record, undefined, 343_000)
  assert.equal(view.title, "Updating Frizz to 0.5.0")
  assert.equal(view.elapsedMs, 1_000)
  assert.deepEqual(steps(view), [
    "prepared:done:Downloaded 0.5.0 · 4m 12s",
    "stop:live:Stopping the server",
    "start:todo:Starting the server",
  ])
})

test("a download retried after a pause, or retargeted, starts its own count", () => {
  const first = sightPrepare(null, prepareView("Getting 0.5.0 ready", 30_000), 100_000)
  // Abandoned, then started again ten minutes later: the lead row counts the second attempt only.
  const retried = sightPrepare(first, prepareView("Getting 0.5.0 ready", 5_000), 700_000)
  assert.equal(retried.startedAt, 695_000)
  // Moved on to a newer version between two polls: a new download, a new start.
  const retargeted = sightPrepare(first, prepareView("Getting 0.5.1 ready", 2_000), 101_000)
  assert.equal(retargeted.startedAt, 99_000)
  assert.equal(retargeted.version, "0.5.1")
  // The same download seen again a poll later keeps its earliest start.
  assert.equal(sightPrepare(first, prepareView("Getting 0.5.0 ready", 30_500), 101_000).startedAt, 70_000)
})

test("frizz-dev's source build reads as built, named by its commit", () => {
  const seen = sightPrepare(null, prepareView("Building a1b2c3d", 6_000), 50_000)
  assert.equal(seen.version, "a1b2c3d")
  const record = startRestartRecord({ now: 80_000, update: false, prepare: seen })
  assert.equal(restartCardView(record, undefined, 80_000).steps[0]!.label, "Built")
  assert.equal(sightPrepare(null, prepareView("Building the update", 0), 0).version, undefined)
})

test("a download last seen a minute before is not this restart's, and a plain restart says so", () => {
  const stale = sightPrepare(null, prepareView("Getting 0.5.0 ready", 0), 0)
  const record = startRestartRecord({ now: PREPARE_SIGHTING_MS + 1, update: false, version: "0.4.2", updateVersion: "0.5.0", prepare: stale })
  assert.equal(record.kind, "restart")
  assert.equal(record.to, undefined, "a restart names no target")
  const view = restartCardView(record, undefined, PREPARE_SIGHTING_MS + 1)
  assert.equal(view.title, "Restarting Frizz")
  assert.deepEqual(steps(view), ["stop:live:Stopping the server", "start:todo:Starting the server"])
})

test("the launcher's checklist replaces the first frame, under the same lead, and the clock never runs back", () => {
  const record = startRestartRecord({ now: 1_000, update: true, version: "0.4.2", updateVersion: "0.5.0", prepare: sightPrepare(null, prepareView("Getting 0.5.0 ready", 60_000), 1_000) })
  // A launcher that replaced itself starts its own count again: 2s where the page has counted 12s.
  const launcher: BootView = {
    kind: "update",
    title: "Updating Frizz to 0.5.0",
    elapsedMs: 2_000,
    openNow: false,
    steps: [{ key: "stop", label: "Stopped", version: "0.4.2", state: "done", note: "900ms" }, { key: "threads", label: "Loading threads", state: "live", note: "3 of 4", fraction: 0.75 }],
  }
  const view = restartCardView(record, launcher, 13_000)
  assert.equal(view.title, "Updating Frizz to 0.5.0")
  assert.equal(view.elapsedMs, 12_000)
  assert.deepEqual(steps(view), ["prepared:done:Downloaded 0.5.0 · 1m 00s", "stop:done:Stopped 0.4.2 · 900ms", "threads:live:Loading threads · 3 of 4"])
  // A launcher further along than the page (a page that arrived late) keeps the launcher's count.
  assert.equal(restartCardView(record, { ...launcher, elapsedMs: 40_000 }, 13_000).elapsedMs, 40_000)
})

test("a source build shown under the overlay keeps its own steps and gets no lead row", () => {
  const record = startRestartRecord({ now: 0, update: true, prepare: null })
  const build: BootView = { kind: "prepare", title: "Building the update", elapsedMs: 5_000, openNow: false, steps: [{ key: "typecheck", label: "Type-checking", state: "live" }] }
  const view = restartCardView(record, build, 3_000)
  assert.equal(view.title, "Building the update")
  assert.deepEqual(steps(view), ["typecheck:live:Type-checking"])
})

test("the ready frame ticks every step and says which version answered", () => {
  const last: BootView = {
    kind: "update",
    title: "Updating Frizz to 0.5.0",
    elapsedMs: 19_000,
    openNow: true,
    hint: "slow",
    callout: { text: "Frizz can open now." },
    steps: [
      { key: "stop", label: "Stopped", version: "0.4.2", state: "done", note: "900ms" },
      { key: "codex", label: "Downloading Codex", version: "0.169.0", state: "stalled", note: "60%", fraction: 0.6, meta: "No data for 42s" },
      { key: "threads", label: "Loading threads", state: "live", note: "3,902 of 4,880", fraction: 0.8 },
    ],
  }
  const ready = readyCardView(last, "0.5.0")
  assert.equal(ready.title, "Frizz 0.5.0 is ready")
  assert.equal(ready.openNow, false)
  assert.equal(ready.callout, undefined)
  assert.deepEqual(steps(ready), ["stop:done:Stopped 0.4.2 · 900ms", "codex:done:Downloaded Codex 0.169.0", "threads:done:Loaded threads"])
  assert.equal(readyCardView(last, undefined).title, "Frizz is ready")
})

test("past tense covers every running label the launcher writes", () => {
  assert.deepEqual(
    ["Stopping the server", "Starting the server", "Loading threads", "Load threads", "Downloading Claude Code", "Unpacking Codex", "Building the update", "Type-checking"].map(pastTense),
    ["Stopped the server", "Started the server", "Loaded threads", "Loaded threads", "Downloaded Claude Code", "Unpacked Codex", "Built the update", "Type-checking"],
  )
})

test("the reloaded page's notice reads only a well-formed note", () => {
  assert.equal(updatedNoticeText(JSON.stringify({ from: "0.4.2", to: "0.5.0" })), "Updated Frizz to 0.5.0")
  assert.equal(updatedNoticeText(null), null)
  assert.equal(updatedNoticeText("{"), null)
  assert.equal(updatedNoticeText(JSON.stringify({ to: "" })), null)
})
