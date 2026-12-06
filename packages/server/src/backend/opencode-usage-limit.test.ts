import { test } from "node:test"
import assert from "node:assert/strict"
import { opencodeLimitFault, opencodeResetInMs } from "./opencode-usage-limit.ts"

const AT = "2026-12-06T10:00:00.000Z"
const at = (ms: number) => new Date(Date.parse(AT) + ms).toISOString()
const H = 3600_000
const M = 60_000

// Verbatim from a real OpenCode database (the org id shortened).
const go = (label: string) => `OpenCode Go usage limit reached (${label}). To keep going now, turn on Extra Usage at https://opencode.ai/console/org_X/go.`

test("an OpenCode Go limit names its window and a reset one smallest unit past what it states", () => {
  assert.deepEqual(opencodeLimitFault({ code: "provider.quota", message: go("weekly, resets in 16h 46m") }, AT), { window: "weekly", at: AT, resetAt: at(16 * H + 47 * M) })
  assert.deepEqual(opencodeLimitFault({ code: "provider.quota", message: go("5-hour, resets in 1h 6m") }, AT), { window: "session", at: AT, resetAt: at(H + 7 * M) })
  assert.deepEqual(opencodeLimitFault({ code: "provider.quota", message: go("weekly, resets in 1d 5h") }, AT), { window: "weekly", at: AT, resetAt: at(30 * H) })
  assert.deepEqual(opencodeLimitFault({ code: "provider.quota", message: go("monthly, resets in 3d") }, AT), { window: "unknown", at: AT, resetAt: at(4 * 24 * H) })
})

test("no clock, another code, a retry or no instant is not a limit pause", () => {
  // Pay-as-you-go credits run out with the same code, and no reset brings them back.
  assert.equal(opencodeLimitFault({ code: "provider.quota", message: "Insufficient balance. This request is pay-as-you-go, billed to OpenCode Models credits. Top up at https://opencode.ai/console/org_X/billing?credits=1." }, AT), undefined)
  assert.equal(opencodeLimitFault({ code: "provider.auth", message: go("weekly, resets in 2h") }, AT), undefined)
  assert.equal(opencodeLimitFault({ message: go("weekly, resets in 2h") }, AT), undefined)
  assert.equal(opencodeLimitFault({ code: "provider.quota", message: go("weekly, resets in 2h"), retrying: true }, AT), undefined)
  assert.equal(opencodeLimitFault({ code: "provider.quota", message: go("weekly, resets in 2h") }, undefined), undefined)
  assert.equal(opencodeLimitFault({ code: "provider.quota", message: go("weekly, resets in soon") }, AT), undefined)
})

// OpenCode 2.2.5's shape (to-session-error.ts `goLimit`): the window in the message, the wait structured.
const goLimit = (name: string, retryAfterMs?: number) => ({
  code: "provider.go-limit",
  message: `OpenCode Go ${name ? `${name} ` : ""}usage limit reached. Switch to a free model, or turn on Extra Usage on the Go page in OpenCode Console to keep going.`,
  ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
})

test("a 2.2.5 Go limit resets after its structured retry delay", () => {
  assert.deepEqual(opencodeLimitFault(goLimit("weekly", 2 * H), AT), { window: "weekly", at: AT, resetAt: at(2 * H) })
  assert.deepEqual(opencodeLimitFault(goLimit("5 hour", 40 * M), AT), { window: "session", at: AT, resetAt: at(40 * M) })
  assert.deepEqual(opencodeLimitFault(goLimit("monthly", 3 * 24 * H), AT), { window: "unknown", at: AT, resetAt: at(3 * 24 * H) })
  assert.deepEqual(opencodeLimitFault(goLimit("", H), AT), { window: "unknown", at: AT, resetAt: at(H) })
})

test("a 2.2.5 Go limit with no usable delay stays an error card", () => {
  assert.equal(opencodeLimitFault(goLimit("weekly"), AT), undefined)
  assert.equal(opencodeLimitFault(goLimit("weekly", 0), AT), undefined)
  assert.equal(opencodeLimitFault(goLimit("weekly", -5), AT), undefined)
  assert.equal(opencodeLimitFault(goLimit("weekly", Number.NaN), AT), undefined)
  assert.equal(opencodeLimitFault(goLimit("weekly", 40 * 24 * H), AT), undefined)
})

test("the duration reads every unit it shows", () => {
  assert.equal(opencodeResetInMs("45s"), 46_000)
  assert.equal(opencodeResetInMs("2d 3h"), 2 * 24 * H + 4 * H)
  assert.equal(opencodeResetInMs("nothing"), undefined)
})
