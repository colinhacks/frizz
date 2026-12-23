import { test } from "node:test"
import assert from "node:assert/strict"
import type { ThreadView } from "@frizz/shared"
import { echoedSnoozes, optimisticallySnoozed, SNOOZE_OPTIMISM_MS } from "./optimisticSnooze.ts"

const UNTIL = "2026-12-02T09:00:00.000Z"
const thread = (until?: string) => ({ id: "t1", ...(until ? { snooze: { kind: "until", until } } : {}) }) as ThreadView

test("a swiped snooze shows at once, and yields to the board's own once it lands", () => {
  const stamp = { until: UNTIL, at: 1_000 }
  assert.deepEqual(optimisticallySnoozed(thread(), stamp, 1_500).snooze, { kind: "until", until: UNTIL })
  const echoed = thread(UNTIL)
  assert.equal(optimisticallySnoozed(echoed, stamp, 1_500), echoed, "by identity once the server agrees")
  assert.equal(optimisticallySnoozed(thread(), stamp, 1_000 + SNOOZE_OPTIMISM_MS + 1).snooze, undefined, "a stamp the board never echoed expires")
})

test("a stamp the board has echoed is retired, so an unsnooze right after it is not hidden", () => {
  assert.deepEqual(echoedSnoozes([thread(UNTIL)], { t1: { until: UNTIL } }), ["t1"])
  assert.deepEqual(echoedSnoozes([thread()], { t1: { until: UNTIL } }), [], "not yet echoed: the stamp stays")
})
