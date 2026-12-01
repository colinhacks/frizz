import { test } from "node:test"
import assert from "node:assert/strict"
import type { AuthSnapshot } from "@frizz/shared"
import { lastUsedIn, usageProviderOf, usageProviders } from "./usage.ts"

const NOW = Date.parse("2026-12-01T12:00:00Z")
const DAY = 24 * 3600_000
const authed: AuthSnapshot = { claude: "authed", codex: "authed", emails: {} }

test("a thread's provider is its backend, and an ACP thread on OpenCode's agent spends OpenCode's", () => {
  assert.equal(usageProviderOf("claude"), "claude")
  assert.equal(usageProviderOf("opencode"), "opencode")
  assert.equal(usageProviderOf("acp", "acp:opencode@openai/gpt-5.5"), "opencode")
  assert.equal(usageProviderOf("acp", "acp:gemini"), undefined)
  assert.equal(usageProviderOf(undefined), undefined)
})

test("use is the newest thread per provider", () => {
  const used = lastUsedIn([
    { backend: "claude", lastActivityAt: "2026-11-30T10:00:00Z" },
    { backend: "claude", spawnedAt: "2026-11-01T10:00:00Z" },
    { backend: "opencode", lastActivityAt: "2026-11-29T10:00:00Z" },
    { backend: "acp", model: "acp:gemini", lastActivityAt: "2026-11-30T10:00:00Z" },
  ])
  assert.deepEqual(used, { claude: Date.parse("2026-11-30T10:00:00Z"), opencode: Date.parse("2026-11-29T10:00:00Z") })
})

test("a signed-in provider nobody used folds away, and one used in the last 30 days shows", () => {
  const { shown, folded } = usageProviders({ lastUsed: { claude: NOW - DAY, opencode: NOW - 2 * DAY, codex: NOW - 40 * DAY }, defaultProvider: undefined, auth: authed, now: NOW })
  assert.deepEqual(shown, ["claude", "opencode"])
  assert.deepEqual(folded, ["codex"])
})

test("the default for new threads shows even before a thread ran on it", () => {
  const { shown, folded } = usageProviders({ lastUsed: {}, defaultProvider: "codex", auth: authed, now: NOW })
  assert.deepEqual(shown, ["codex"])
  assert.deepEqual(folded, ["claude"])
})

test("the desktop panel leads with its own provider, and the rest keep their order", () => {
  const { shown } = usageProviders({ lastUsed: { claude: NOW, codex: NOW, opencode: NOW }, defaultProvider: undefined, auth: authed, lead: "opencode", now: NOW })
  assert.deepEqual(shown, ["opencode", "claude", "codex"])
})

test("a device that has seen nothing yet shows what it is signed in to rather than an empty card", () => {
  const { shown, folded } = usageProviders({ lastUsed: {}, defaultProvider: undefined, auth: { claude: "authed", codex: "signed-out", emails: {} }, now: NOW })
  assert.deepEqual(shown, ["claude"])
  assert.deepEqual(folded, [])
})
