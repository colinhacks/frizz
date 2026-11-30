import assert from "node:assert/strict"
import { test } from "node:test"
import type { BootViewStep } from "@frizz/shared"
import { anchorStart, formatBootElapsed, tickSteps } from "./BootProgress.tsx"

test("a running clock keeps the start its first reading gave, until a reading says it is another run", () => {
  const first = anchorStart(undefined, 3_000, 10_000)
  assert.equal(first, 7_000)
  // Each poll measures the same start give or take its round trip: the start does not move.
  assert.equal(anchorStart(first, 4_080, 11_000), 7_000)
  assert.equal(anchorStart(first, 4_920, 12_000), 7_000)
  // A reading 2s off is a different run (a new restart, a tab that slept): it starts over from there.
  assert.equal(anchorStart(first, 1_000, 12_000), 11_000)
})

/**
 * The phone's report (2026-12-01): the build's counter went 5s, 7s. A poll lands a second after the
 * last one plus its own round trip, so a counter that only shows each poll's reading steps over a
 * second now and then. This replays one such poll schedule against both counters.
 */
test("counted on the page's clock, a running step never skips a second however the polls land", () => {
  const stepStart = 1_000
  // A second apart plus a round trip of 40-180ms, as a phone over the relay measured them.
  const roundTrips = [60, 180, 40, 150, 90, 170, 50, 160, 120, 45, 175, 80]
  const polls: Array<{ at: number; elapsedMs: number }> = []
  let at = stepStart + 200
  for (const trip of roundTrips) {
    at += 1_000 + trip
    // The launcher measures when it answers, half a round trip before the page has the answer.
    polls.push({ at, elapsedMs: at - trip / 2 - stepStart })
  }

  const seconds = (readings: string[]) => readings.map((reading) => Number(reading.replace("s", "")))
  const skips = (values: number[]) => values.slice(1).filter((value, index) => value - values[index]! > 1).length

  // The old counter: each poll's reading, as the launcher formatted it. It does skip — the control.
  assert.ok(skips(seconds(polls.map((poll) => formatBootElapsed(poll.elapsedMs)))) > 0, "the poll-only counter skips on this schedule")

  // The new one: anchored by the polls, read every 250ms in between.
  let start: number | undefined
  const shown: string[] = []
  let next = 0
  for (let now = polls[0]!.at; now <= polls.at(-1)!.at; now += 250) {
    while (next < polls.length && polls[next]!.at <= now) {
      start = anchorStart(start, polls[next]!.elapsedMs, polls[next]!.at)
      next++
    }
    const step: BootViewStep = { key: "typecheck", label: "Type-checking", state: "live", elapsedMs: 0 }
    const [ticked] = tickSteps([step], new Map([["typecheck", start!]]), now)
    if (shown.at(-1) !== ticked!.note) shown.push(ticked!.note!)
  }
  const values = seconds(shown)
  assert.equal(skips(values), 0, `skipped a second: ${shown.join(" ")}`)
  assert.ok(values.every((value, index) => index === 0 || value > values[index - 1]!), `went backwards: ${shown.join(" ")}`)
  assert.ok(values.length >= 12, "it counted through the whole build")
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
