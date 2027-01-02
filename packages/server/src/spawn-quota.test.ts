import assert from "node:assert/strict"
import { test } from "node:test"
import type { Backend, ProviderQuota, QuotaWindow } from "@frizz/shared"
import { parseCodexQuotaFromRateLimits } from "./backend/codex-quota.ts"
import { createLimitWallBook } from "./scheduler.ts"
import { spawnQuotaRefusal, type SpawnQuota } from "./spawn-quota.ts"

const now = Date.parse("2026-10-11T14:00:00Z")
const at = new Date(now - 10_000).toISOString()
const resetsAt = now / 1000 + 3600
const resetAt = new Date(resetsAt * 1000).toISOString()
const window: QuotaWindow = { key: "5h", label: "5h", usedPercent: 100, resetsAt }
const quota: ProviderQuota = { status: "ok", windows: [window], readAt: now }

function harness(backend: Backend) {
  const deps: SpawnQuota = { walls: createLimitWallBook(), read: async () => quota }
  return {
    deps,
    check: (model?: string, reading?: ProviderQuota) => spawnQuotaRefusal(reading ? { ...deps, read: async () => reading } : deps, backend, model, () => now),
  }
}

test("Claude: a current refusal or corroborated account stop, never a gauge alone or a wall already answered", async () => {
  const { deps, check } = harness("claude")
  assert.equal(await check("opus"), undefined)
  assert.match((await check("opus", { ...quota, windows: [{ ...window, rejected: true }] }))!, /Claude 5h/)
  deps.walls.report("other", [{ backend: "claude", slug: "peer", fault: { window: "session", at, resetAt } }])
  assert.ok((await check("sonnet"))?.includes(resetAt))
  for (const q of [
    { ...quota, status: "unavailable" as const },
    { ...quota, readAt: now - 120_000 },
    { ...quota, readAt: now + 1 },
    { ...quota, windows: [{ ...window, readAt: now - 120_000 }] },
    { ...quota, windows: [{ ...window, resetsAt: now / 1000 }] },
    { ...quota, windows: [{ ...window, usedPercent: 99.9 }] },
    { ...quota, windows: [{ ...window, rejected: false }] },
    { ...quota, windows: [{ ...window, key: "weekly" }] },
  ]) assert.equal(await check("opus", q), undefined)
  deps.helper = { switchedSince: () => ({ atMs: now, wall: "session", active: { id: "b", label: "Second" } }) }
  assert.equal(await check("opus"), undefined)
  deps.helper = undefined
  deps.walls.report("other", [{ backend: "claude", slug: "peer", fault: { window: "session", at: new Date(now - 5 * 3600_000).toISOString() } }])
  assert.equal(await check("opus"), undefined, "a fresh full reading from a later window is no proof")
  deps.walls.report("other", [{ backend: "claude", slug: "peer", fault: { window: "session", at, resetAt: at } }])
  assert.equal(await check("opus"), undefined)
  deps.read = async () => { throw new Error("offline") }
  assert.equal(await check(), undefined)
})

test("Claude scoped stops match both the actual model and the named window", async () => {
  const { deps, check } = harness("claude")
  deps.walls.report("project", [{ backend: "claude", slug: "peer", fault: { window: "model", model: "Opus 5", at } }])
  const scoped = { ...quota, windows: [{ ...window, key: "weekly-opus" }] }
  assert.match((await check("claude-opus-5", scoped))!, /Claude opus/)
  assert.equal(await check("sonnet", scoped), undefined)
  assert.equal(await check(undefined, scoped), undefined)
  assert.equal(await check("opus", { ...quota, windows: [{ ...window, key: "weekly-sonnet" }] }), undefined)
  const weekly = { ...window, key: "weekly", resetsAt: resetsAt + 86400, rejected: true }
  assert.ok((await check("opus", { ...quota, windows: [{ ...window, rejected: true }, weekly] }))?.includes(new Date(weekly.resetsAt * 1000).toISOString()))
})

test("Codex: only live denials, accounting for credits, permission, rollover and stale readings", async () => {
  const { deps, check } = harness("codex")
  const live = { observedAt: now, creditsAvailable: false }
  const model = "gpt-example"
  const request = (over: Partial<NonNullable<ProviderQuota["codexRecovery"]>>, w = window) =>
    check(model, { ...quota, windows: [w], codexRecovery: { ...live, ...over } })
  assert.equal(await check(model), undefined)
  assert.equal(await request({}), undefined)
  assert.ok((await request({ ordinaryUsageAllowed: false }))?.includes(resetAt))
  assert.equal(await request({ ordinaryUsageAllowed: false, creditsAvailable: true }), undefined)
  assert.equal(await request({ ordinaryUsageAllowed: false, creditsAvailable: undefined }), undefined)
  assert.equal(await request({ ordinaryUsageAllowed: false }, { ...window, resetsAt: now / 1000 }), undefined)
  assert.equal(await request({ blocked: true, observedAt: now - 60_001 }), undefined)
  assert.equal(await request({ blocked: true, observedAt: now + 1 }), undefined)
  assert.match((await check(model, parseCodexQuotaFromRateLimits({ rateLimits: { spendControlReached: true } }, now)))!, /Codex workspace/)
  assert.match((await request({ blocked: true, creditsAvailable: true, ordinaryUsageAllowed: true }))!, /Codex workspace/)
  const denied = parseCodexQuotaFromRateLimits({ rateLimits: { rateLimitReachedType: "rate_limit_reached", credits: { hasCredits: false, unlimited: false } } }, now)
  assert.match((await check(model, denied))!, /Codex quota/)
  deps.walls.report("p", [{ backend: "codex", slug: "other", model, fault: { window: "unknown", at, codex: "usage" } }])
  assert.match((await request({}))!, /Codex quota/)
  assert.equal(await request({ observedAt: now - 20_000 }), undefined)
  assert.equal(await request({ ordinaryUsageAllowed: null }), undefined)
  assert.equal(await request({ ordinaryUsageAllowed: true }), undefined)
  assert.equal(await request({}, { ...window, usedPercent: 95 }), undefined)
  assert.equal(await check("different", { ...quota, codexRecovery: live }), undefined)
})

test("Antigravity meters groups, Go only the recently refused explicit provider/model; unknown backends pass", async () => {
  const agy = harness("antigravity")
  const group = { ...quota, windows: [{ ...window, models: ["", "alpha"] }] }
  assert.match((await agy.check("antigravity:alpha", group))!, /Antigravity/)
  assert.match((await agy.check("antigravity:", group))!, /Antigravity/)
  assert.equal(await agy.check("antigravity:beta", group), undefined)
  const { check, deps } = harness("opencode")
  const model = "opencode:opencode-go/alpha"
  const hit = { backend: "opencode", slug: "peer", model, fault: { window: "weekly", at, resetAt } } as const
  deps.walls.report("p", [hit])
  assert.match((await check(model + "#high"))!, /OpenCode Go/)
  for (const other of ["opencode:", "opencode:else/alpha", "opencode:opencode-go/beta"]) assert.equal(await check(other), undefined)
  deps.walls.report("p", [{ ...hit, fault: { ...hit.fault, at: new Date(now - 180_000).toISOString() } }])
  assert.equal(await check(model), undefined)
  assert.equal(await harness("acp").check("acp:alpha"), undefined)
})

test("Claude: each account's stop refuses only what would start on that account", async () => {
  const { deps } = harness("claude")
  const named = { id: "b", name: "research@example.com" }
  const check = (account?: typeof named) => spawnQuotaRefusal(deps, "claude", "opus", () => now, account)
  const fault = { window: "session" as const, at, resetAt }
  deps.walls.report("p", [{ backend: "claude", slug: "peer", fault, account: named }])
  assert.ok(await check(named))
  assert.equal(await check(), undefined, "a named account's stop says nothing about the signed-in one")
  assert.equal(await check({ id: "c", name: "other@example.com" }), undefined)
  deps.helper = { switchedSince: () => ({ atMs: now, wall: "session", active: { id: "z", label: "Second" } }) }
  assert.ok(await check(named), "a switch moved the signed-in account, not this one")
  deps.helper = undefined
  deps.walls.report("p", [{ backend: "claude", slug: "peer", fault }])
  assert.ok(await check())
  assert.equal(await check(named), undefined)

  const read: (string | undefined)[] = []
  deps.read = async (_backend, account) => { read.push(account?.id); return quota }
  await check(named)
  await check()
  assert.deepEqual(read, ["b", undefined], "and the reading is the account's own")
})
