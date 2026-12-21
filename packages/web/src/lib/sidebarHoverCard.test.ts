import assert from "node:assert/strict"
import test from "node:test"
import type { ThreadView } from "@frizz/shared"
import { buildSidebarHoverCardData, formatHoverModelLabel, placeSidebarHoverCard } from "./sidebarHoverCard.ts"
import { threadKey } from "./threadKey.ts"

const NOW = Date.parse("2026-12-20T12:00:00.000Z")
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString()

const base = {
  id: "ship-fix",
  kind: "session",
  backend: "claude",
  model: "opus",
  effort: "xhigh",
  runningModelLabel: "Opus 4.6",
  title: "Ship the resolver fix",
  status: "active",
  state: "open",
  runtime: "turn-idle",
  needsYou: true,
  subAgents: [],
  bgShells: [],
  watches: [],
  lastAssistantAt: minsAgo(45),
  spawnedAt: minsAgo(90),
  context: { tokens: 310_000, window: 500_000 },
} as unknown as ThreadView

test("placeSidebarHoverCard anchors right of the rail and clamps inside viewport bottom", () => {
  const rail = { left: 60, right: 420, top: 0, bottom: 900, width: 360, height: 900 }
  const card = { width: 316, height: 150 }
  const vp = { width: 1440, height: 900 }

  const normal = placeSidebarHoverCard({ left: 66, right: 410, top: 320, bottom: 347, width: 344, height: 27 }, rail, card, vp)
  assert.deepEqual(normal, { left: 444, top: 314, side: "right" })

  const low = placeSidebarHoverCard({ left: 66, right: 410, top: 830, bottom: 857, width: 344, height: 27 }, rail, card, vp)
  assert.deepEqual(low, { left: 444, top: 738, side: "right" })
})

test("placeSidebarHoverCard flips below or above on narrow stacked viewports", () => {
  const rail = { left: 16, right: 744, top: 0, bottom: 900, width: 728, height: 900 }
  const card = { width: 316, height: 140 }
  const vp = { width: 760, height: 900 }

  const below = placeSidebarHoverCard({ left: 20, right: 740, top: 300, bottom: 327, width: 720, height: 27 }, rail, card, vp)
  assert.deepEqual(below, { left: 20, top: 333, side: "bottom" })

  const above = placeSidebarHoverCard({ left: 20, right: 740, top: 820, bottom: 847, width: 720, height: 27 }, rail, card, vp)
  assert.deepEqual(above, { left: 20, top: 674, side: "top" })
})

test("formatHoverModelLabel formats provider, model, and effort with no middots", () => {
  assert.equal(formatHoverModelLabel({ backend: "claude", model: "opus", effort: "xhigh", runningModelLabel: "Opus 4.6" }), "Claude Opus 4.6 › Xhigh")
  assert.equal(formatHoverModelLabel({ backend: "codex", model: "gpt-5.3-codex", effort: "medium" }), "gpt-5.3-codex › Medium")
  assert.equal(formatHoverModelLabel({ backend: "antigravity", model: "antigravity:gemini-4-neon", effort: "high" }), "gemini-4-neon › High")
  assert.equal(formatHoverModelLabel({ backend: "claude", model: undefined, effort: undefined }), "Claude")
})

test("buildSidebarHoverCardData splits multi-line state, awaiting prose, model, and context", () => {
  const data = buildSidebarHoverCardData(base, {
    indicatorTip: "Snoozed until tomorrow at 9:00 AM\nA question is unanswered behind this park\n\nWaiting for CI checks on acme/app#269.",
    nowMs: NOW,
  })
  assert.equal(data.headline, "Snoozed until tomorrow at 9:00 AM")
  assert.deepEqual(data.subHeadlines, ["A question is unanswered behind this park"])
  assert.equal(data.detailText, "Waiting for CI checks on acme/app#269.")
  assert.equal(data.age, "45m ago")
  assert.equal(data.modelLabel, "Claude Opus 4.6 › Xhigh")
  assert.equal(data.contextPercent, 62)
  assert.equal(data.projectSlug, undefined)
})

test("buildSidebarHoverCardData falls back to rowSecondLine for open questions and live tools, and deduplicates snooze text", () => {
  const askThread = {
    ...base,
    pendingQuestion: true,
    questions: [{ id: "q1", standing: true, spec: { question: "Ship v1.0 now?" } }],
  } as unknown as ThreadView
  const ask = buildSidebarHoverCardData(askThread, { indicatorTip: "Needs your input", nowMs: NOW })
  assert.equal(ask.headline, "Needs your input")
  assert.equal(ask.detailText, "Ship v1.0 now?")

  const runningThread = {
    ...base,
    needsYou: false,
    runtime: "running",
    liveTool: { name: "Bash", desc: "Running focused tests" },
    context: undefined,
  } as unknown as ThreadView
  const running = buildSidebarHoverCardData(runningThread, { indicatorTip: "Working", nowMs: NOW })
  assert.equal(running.headline, "Working")
  assert.equal(running.detailText, "Running focused tests")
  assert.equal(running.contextPercent, null)

  // A bare user snooze whose headline already states the wake must not repeat "Snoozed by you" beneath it.
  const snoozedThread = {
    ...base,
    needsYou: false,
    snoozedUntil: new Date(NOW + 12 * 3_600_000).toISOString(),
  } as unknown as ThreadView
  const snoozed = buildSidebarHoverCardData(snoozedThread, { indicatorTip: "Snoozed until tomorrow at 9:00 AM", nowMs: NOW })
  assert.equal(snoozed.headline, "Snoozed until tomorrow at 9:00 AM")
  assert.equal(snoozed.detailText, null)
})

test("buildSidebarHoverCardData extracts project slug for Console threads", () => {
  const consoleThread = { ...base, id: threadKey("acme", "ship-fix") } as unknown as ThreadView
  const data = buildSidebarHoverCardData(consoleThread, { indicatorTip: "At rest", nowMs: NOW })
  assert.equal(data.projectSlug, "acme")
})
