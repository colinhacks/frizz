import assert from "node:assert/strict"
import { test } from "node:test"
import { COLD_WAKE_COMPACT_MIN_TOKENS, compactBeforeWake, type ColdWake } from "./cold-wake-compaction.ts"

const NOW = Date.parse("2026-12-16T12:00:00.000Z")
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()
const rested = (over: Partial<NonNullable<ColdWake["telemetry"]>> = {}) =>
  ({ turn: "idle", permPrompt: false, pendingQuestion: false, contextTokens: 400_000, lastAssistantAt: ago(61), ...over }) as NonNullable<ColdWake["telemetry"]>
const due = (telemetry: ColdWake["telemetry"], over: Partial<ColdWake> = {}) =>
  compactBeforeWake({ telemetry, settings: { promptCacheTtl: "auto" }, lastInputAt: undefined, nowMs: NOW, env: {}, ...over })

test("a long conversation past its cache's life compacts first, and one inside it does not", () => {
  assert.equal(due(rested()), true)
  assert.equal(due(rested({ lastAssistantAt: ago(59) })), false, "the cache still holds it")
  assert.equal(due(rested({ lastAssistantAt: ago(59) }), { cacheLeftBehind: true }), true, "on another account or model it does not")
  assert.equal(due(rested({ contextTokens: COLD_WAKE_COMPACT_MIN_TOKENS })), true)
  assert.equal(due(rested({ contextTokens: COLD_WAKE_COMPACT_MIN_TOKENS - 1 })), false)
})

test("the 5-minute tier shortens the cache's life", () => {
  assert.equal(due(rested({ lastAssistantAt: ago(6) }), { settings: { promptCacheTtl: "5m" } }), true)
  assert.equal(due(rested({ lastAssistantAt: ago(4) }), { settings: { promptCacheTtl: "5m" } }), false)
  assert.equal(due(rested({ lastAssistantAt: ago(6) }), { settings: { promptCacheTtl: "1h" } }), false)
})

test("a worker that is not at rest, or is holding a card, is left alone", () => {
  assert.equal(due(undefined), false)
  assert.equal(due(rested({ turn: "in-flight" })), false)
  assert.equal(due(rested({ permPrompt: true })), false)
  assert.equal(due(rested({ pendingAsk: { id: "toolu_1", questions: [] } })), false)
  assert.equal(due(rested({ lastAssistantAt: undefined })), false)
  assert.equal(due(rested({ contextTokens: undefined })), false)
})

// A wake and a steer seconds apart both read the transcript before the first one's records land.
test("an input handed over since the rest rules it out, so two wakes never compact twice", () => {
  assert.equal(due(rested(), { lastInputAt: NOW - 1_000 }), false)
  assert.equal(due(rested(), { lastInputAt: Date.parse(ago(90)) }), true, "the input that turn answered is not one of them")
})

test("FRIZZ_COLD_WAKE_COMPACT_OFF turns it off", () => {
  assert.equal(due(rested(), { env: { FRIZZ_COLD_WAKE_COMPACT_OFF: "1" } }), false)
})
