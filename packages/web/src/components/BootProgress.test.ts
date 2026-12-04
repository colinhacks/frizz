import assert from "node:assert/strict"
import { test } from "node:test"
import type { BootViewStep } from "@frizz/shared"
import { anchorStart, fillSettled, fillTarget, formatBootElapsed, tickSteps, type ClockAnchor } from "./BootProgress.tsx"

test("a running clock keeps the start its first reading gave, until a reading says it is another run", () => {
  const first = anchorStart(undefined, 3_000, 10_000)
  assert.equal(first.start, 7_000)
  // Each poll measures the same start give or take its round trip: the start does not move.
  assert.equal(anchorStart(first, 4_080, 11_000).start, 7_000)
  assert.equal(anchorStart(first, 4_920, 12_000).start, 7_000)
  // A reading whose elapsed time went down is a different run (a new restart): it starts over from there.
  assert.equal(anchorStart(anchorStart(first, 4_920, 12_000), 1_000, 12_000).start, 11_000)
})

test("a slow answer never sets the clock back, and a fast one after a slow first answer moves it forward", () => {
  // Fast polls, then one answer held up 2.5s on its way back (a phone on the relay, a busy launcher).
  let anchor = anchorStart(undefined, 3_000, 10_050)
  anchor = anchorStart(anchor, 4_000, 11_050)
  const slow = anchorStart(anchor, 5_000, 14_550)
  assert.equal(slow.start, anchor.start, "the late answer is not a later start")
  assert.equal(anchorStart(slow, 8_500, 15_600).start, anchor.start)
  // The other way round: the step started at 7_000 and the FIRST answer was the slow one (measured at
  // 10_000, arrived at 12_550), so the clock read 2.5s low until a prompt answer showed an earlier start.
  const late = anchorStart(undefined, 3_000, 12_550)
  assert.equal(late.start, 9_550)
  assert.equal(anchorStart(late, 5_600, 12_650).start, 7_050)
})

/**
 * The phone's report (2026-11-30): the build's counter went 5s, 7s. A poll lands a second after the
 * last one plus its own round trip, so a counter that only shows each poll's reading steps over a
 * second now and then. This replays one such poll schedule against both counters.
 */
test("counted on the page's clock, a running step never skips a second however the polls land", () => {
  const stepStart = 1_000
  /** Each poll a second after the last answer plus its round trip, measured half a trip before it lands. */
  const schedule = (roundTrips: number[]) => {
    const polls: Array<{ at: number; elapsedMs: number }> = []
    let at = stepStart + 200
    for (const trip of roundTrips) {
      at += 1_000 + trip
      polls.push({ at, elapsedMs: at - trip / 2 - stepStart })
    }
    return polls
  }
  /** What the counter shows, read every 250ms and anchored by the polls as they land. */
  const replay = (polls: Array<{ at: number; elapsedMs: number }>) => {
    let anchor: ClockAnchor | undefined
    const shown: string[] = []
    let next = 0
    for (let now = polls[0]!.at; now <= polls.at(-1)!.at; now += 250) {
      while (next < polls.length && polls[next]!.at <= now) {
        anchor = anchorStart(anchor, polls[next]!.elapsedMs, polls[next]!.at)
        next++
      }
      const step: BootViewStep = { key: "typecheck", label: "Type-checking", state: "live", elapsedMs: 0 }
      const [ticked] = tickSteps([step], new Map([["typecheck", anchor!.start]]), now)
      if (shown.at(-1) !== ticked!.note) shown.push(ticked!.note!)
    }
    return shown
  }
  const seconds = (readings: string[]) => readings.map((reading) => Number(reading.replace("s", "")))
  const skips = (values: number[]) => values.slice(1).filter((value, index) => value - values[index]! > 1).length

  // A round trip of 40-180ms, as a phone over the relay measured them; then the same with one answer
  // held up 4s on its way back.
  const jitter = [60, 180, 40, 150, 90, 170, 50, 160, 120, 45, 175, 80]
  const polls = schedule(jitter)
  // The old counter: each poll's reading, as the launcher formatted it. It does skip — the control.
  assert.ok(skips(seconds(polls.map((poll) => formatBootElapsed(poll.elapsedMs)))) > 0, "the poll-only counter skips on this schedule")

  for (const trips of [jitter, [60, 180, 40, 4_000, 90, 170, 50, 160, 120, 45, 175, 80]]) {
    const shown = replay(schedule(trips))
    const values = seconds(shown)
    assert.equal(skips(values), 0, `skipped a second: ${shown.join(" ")}`)
    assert.ok(values.every((value, index) => index === 0 || value > values[index - 1]!), `went backwards: ${shown.join(" ")}`)
    assert.ok(values.length >= 12, "it counted through the whole build")
  }
})

test("only a running step with a start is counted; finished and waiting steps keep the launcher's words", () => {
  const steps: BootViewStep[] = [
    { key: "capture", label: "Copying the source", state: "done", note: "800ms" },
    { key: "typecheck", label: "Type-checking", state: "live", note: "3s", elapsedMs: 3_000 },
    { key: "codex", label: "Downloading Codex", state: "live", note: "41%" },
    { key: "finalize", label: "Finishing the build", state: "todo" },
  ]
  const ticked = tickSteps(steps, new Map([["typecheck", 0]]), 7_400)
  assert.deepEqual(ticked.map((step) => step.note), ["800ms", "7s", "41%", undefined])
})

// The track's frames run only while a fill moves (PhaseTrack): a fill at its reading, a held one, and a
// creep that has run its course all stop them, and a fill with no reading never heads anywhere but forward.
test("a fill heads for its reading, creeps toward the end of its slice, or holds, and says when it has stopped", () => {
  assert.equal(fillTarget({ v: 0.2, base: 0, since: 0, exact: 0.6 }, 1_000), 0.6)
  assert.equal(fillTarget({ v: 0.4, base: 0, since: 0 }, 60_000), 0.4, "a stalled step with no reading holds where it is")
  const creeping = { v: 0, base: 0, since: 0, creep: [0, 0.75] as [number, number] }
  const early = fillTarget(creeping, 2_000)
  assert.ok(early > 0 && early < 0.75)
  assert.ok(fillTarget(creeping, 60_000) < 0.75, "a creep never claims the step is done")
  assert.equal(fillSettled({ v: 0.6, base: 0, since: 0, exact: 0.6 }, 1_000), true)
  assert.equal(fillSettled({ v: 0.2, base: 0, since: 0, exact: 0.6 }, 1_000), false)
  assert.equal(fillSettled({ v: 0.4, base: 0, since: 0 }, 1_000), true)
  assert.equal(fillSettled({ ...creeping, v: fillTarget(creeping, 2_000) }, 2_000), false, "a young creep still moves")
  assert.equal(fillSettled({ ...creeping, v: fillTarget(creeping, 20_000) }, 20_000), true, "an old one has nothing left worth a frame")
})
