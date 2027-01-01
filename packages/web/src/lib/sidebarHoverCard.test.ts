import assert from "node:assert/strict"
import test from "node:test"
import type { ThreadView } from "@frizz/shared"
import { buildSidebarHoverCardData, formatHoverModelLabel, headedForCard, placeSidebarHoverCard, type Rect } from "./sidebarHoverCard.ts"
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

/** An ordinary row: its status mark 28px in, level with a first line 13.5px down. */
const rowAt = (r: Omit<Rect, "width" | "height">) => ({ ...r, width: r.right - r.left, height: r.bottom - r.top, mark: { x: r.left + 28, y: r.top + 13.5 } })

test("placeSidebarHoverCard stands against its row, the arrow level with the row's first line", () => {
  const rail = { left: 60, right: 420, top: 0, bottom: 900, width: 360, height: 900 }
  const card = { width: 316, height: 150 }
  const vp = { width: 1440, height: 900 }

  const normal = placeSidebarHoverCard(rowAt({ left: 66, right: 410, top: 320, bottom: 347 }), rail, card, vp)
  // Clear of the rail's scrollbar, which is what stands between the row's edge and the rail's.
  assert.deepEqual(normal, { left: 422, top: 314, side: "right", arrow: 19.5 })
  // With no gutter the arrow's tip is what keeps the distance.
  assert.equal(placeSidebarHoverCard(rowAt({ left: 66, right: 420, top: 320, bottom: 347 }), rail, card, vp).left, 429)
  // A title on three lines: still its first.
  assert.equal(placeSidebarHoverCard(rowAt({ left: 66, right: 410, top: 320, bottom: 385 }), rail, card, vp).arrow, 19.5)

  // Lifted off the window's foot, the card moves and the arrow stays with the row.
  const low = placeSidebarHoverCard(rowAt({ left: 66, right: 410, top: 830, bottom: 857 }), rail, card, vp)
  assert.deepEqual(low, { left: 422, top: 742, side: "right", arrow: 101.5 })
  // The sidebar's last row, scrolled to its foot (12px short of the window's), still has the arrow on its line.
  const foot = placeSidebarHoverCard(rowAt({ left: 66, right: 410, top: 861, bottom: 888 }), rail, card, vp)
  assert.equal(foot.top + foot.arrow, 861 + 13.5)
  // …as far as the card's rounded corner lets it.
  const last = placeSidebarHoverCard(rowAt({ left: 66, right: 410, top: 873, bottom: 900 }), rail, card, vp)
  assert.deepEqual(last, { left: 422, top: 742, side: "right", arrow: 134 })

  // A child thread's row is shorter, and the arrow is on its mark all the same.
  const child = placeSidebarHoverCard({ left: 66, right: 410, top: 347, bottom: 367, width: 344, height: 20, mark: { x: 117, y: 357 } }, rail, card, vp)
  assert.equal(child.top + child.arrow, 357)
})

test("a pointer crossing other rows toward the card keeps it, and one going down the list does not", () => {
  // A card lifted off the window's foot, its top 92px above the row it belongs to.
  const card = { left: 422, top: 738, bottom: 888 }
  const from = { x: 200, y: 843 }
  assert.equal(headedForCard(from, { x: 300, y: 800 }, card), true, "up and across, to the card's top")
  assert.equal(headedForCard(from, { x: 210, y: 816 }, card), false, "straight up is the row above")
  assert.equal(headedForCard(from, { x: 210, y: 870 }, card), false, "straight down is the row below")
  assert.equal(headedForCard(from, { x: 150, y: 830 }, card), false, "away from the card")
  assert.equal(headedForCard({ x: 430, y: 843 }, { x: 440, y: 840 }, card), false, "already past the card's edge")
})

test("placeSidebarHoverCard flips below or above on narrow stacked viewports", () => {
  const rail = { left: 16, right: 744, top: 0, bottom: 900, width: 728, height: 900 }
  const card = { width: 316, height: 140 }
  const vp = { width: 760, height: 900 }

  const below = placeSidebarHoverCard(rowAt({ left: 20, right: 740, top: 300, bottom: 327 }), rail, card, vp)
  assert.deepEqual(below, { left: 20, top: 336, side: "bottom", arrow: 28 })

  const above = placeSidebarHoverCard(rowAt({ left: 20, right: 740, top: 820, bottom: 847 }), rail, card, vp)
  assert.deepEqual(above, { left: 20, top: 671, side: "top", arrow: 28 })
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
    snooze: { kind: "until", until: new Date(NOW + 12 * 3_600_000).toISOString() },
  } as unknown as ThreadView
  const snoozed = buildSidebarHoverCardData(snoozedThread, { indicatorTip: "Snoozed until tomorrow at 9:00 AM", nowMs: NOW })
  assert.equal(snoozed.headline, "Snoozed until tomorrow at 9:00 AM")
  assert.equal(snoozed.detailText, null)

  // Nor may a wait name its PR twice.
  const onPr = { ...base, needsYou: false, waitStatus: "watching", lastFence: { kind: "awaiting", hints: [{ kind: "pr", value: "acme/app#391" }] } } as unknown as ThreadView
  assert.equal(buildSidebarHoverCardData(onPr, { indicatorTip: "Snoozed — waiting on acme/app#391", nowMs: NOW }).detailText, null)
  assert.equal(buildSidebarHoverCardData(onPr, { indicatorTip: "At rest", nowMs: NOW }).detailText, "PR acme/app#391")
})

test("buildSidebarHoverCardData extracts project slug for Console threads", () => {
  const consoleThread = { ...base, id: threadKey("acme", "ship-fix") } as unknown as ThreadView
  const data = buildSidebarHoverCardData(consoleThread, { indicatorTip: "At rest", nowMs: NOW })
  assert.equal(data.projectSlug, "acme")
})
