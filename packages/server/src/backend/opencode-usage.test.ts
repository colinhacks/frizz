import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OpencodeUsageReader, opencodeUsageFromStats } from "./opencode-usage.ts"

// The shape `opencode stats --days 0 --json` printed on 2.0.30, trimmed to what the reader reads and a
// field it ignores.
const STATS = JSON.stringify({
  range: { from: 1796054400000, to: 1796119892157 },
  sessions: 3,
  tokens: { input: 801838, output: 5668, reasoning: 336, cache: { read: 12703403, write: 0 } },
  cost: 5.8681126,
  tools: { mode: "detail" },
})

test("today's usage sums input, output and reasoning tokens and leaves cache reads out", () => {
  assert.deepEqual(opencodeUsageFromStats(STATS), { status: "ok", cost: 5.8681126, tokens: 807842, sessions: 3 })
  assert.deepEqual(opencodeUsageFromStats("{}"), { status: "ok", cost: 0, tokens: 0, sessions: 0 })
})

function fakeBin(): string {
  const dir = mkdtempSync(join(tmpdir(), "frizz-opencode-usage-"))
  const bin = join(dir, "opencode")
  writeFileSync(bin, "#!/bin/sh\nexit 0\n")
  chmodSync(bin, 0o755)
  return bin
}

test("a reading is held for a minute, and the last good one stands behind a failure", async () => {
  let now = 0
  let calls = 0
  let answer: () => Promise<string> = async () => STATS
  const reader = new OpencodeUsageReader({
    env: { FRIZZ_OPENCODE_BIN: fakeBin() },
    now: () => now,
    run: async (_bin, args) => {
      calls++
      assert.deepEqual(args, ["stats", "--days", "0", "--json"])
      return answer()
    },
  })
  assert.equal((await reader.usage()).cost, 5.8681126)
  now = 30_000
  await reader.usage()
  assert.equal(calls, 1, "held for a minute")
  now = 61_000
  answer = async () => { throw new Error("no answer in 10s") }
  assert.equal((await reader.usage()).status, "ok", "a failed read serves the kept reading")
  assert.equal(calls, 2)
  assert.equal((await reader.usage({ force: true })).status, "ok")
  assert.equal(calls, 3, "force reads again")
})

test("a missing binary or an unreadable report is unavailable with the reason, never a throw", async () => {
  const missing = new OpencodeUsageReader({ env: { FRIZZ_OPENCODE_BIN: "/nonexistent/opencode" } })
  assert.deepEqual(await missing.usage(), { status: "unavailable", detail: "OpenCode is not installed" })
  const garbled = new OpencodeUsageReader({ env: { FRIZZ_OPENCODE_BIN: fakeBin() }, run: async () => "not json" })
  assert.equal((await garbled.usage()).status, "unavailable")
})
