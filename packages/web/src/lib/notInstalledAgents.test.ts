import { test } from "node:test"
import assert from "node:assert/strict"
import type { AcpAgent } from "@frizz/shared"
import { notInstalledAgents } from "./notInstalledAgents.ts"

const acp: AcpAgent[] = [
  { id: "opencode", label: "OpenCode", command: "opencode", available: true, native: true, homepage: "https://opencode.ai" },
  { id: "gemini", label: "Gemini CLI", command: "gemini", available: false, homepage: "https://geminicli.com" },
  { id: "mine", label: "Mine", command: "mine-acp", available: false },
]

test("lists Antigravity, then each ACP agent missing from PATH that has an install page, and none that is installed", () => {
  assert.deepEqual(notInstalledAgents(acp, false).map((agent) => agent.id), ["antigravity", "gemini"])
  assert.deepEqual(notInstalledAgents(acp, true).map((agent) => agent.id), ["gemini"])
})

test("leaves Antigravity out until the server has said whether agy is installed", () => {
  assert.deepEqual(notInstalledAgents(acp, undefined).map((agent) => agent.id), ["gemini"])
})

test("carries each agent's install page and command", () => {
  const [antigravity, gemini] = notInstalledAgents(acp, false)
  assert.equal(antigravity?.command, "agy")
  assert.match(antigravity?.homepage ?? "", /^https:\/\//)
  assert.deepEqual(gemini, { id: "gemini", label: "Gemini CLI", command: "gemini", homepage: "https://geminicli.com" })
})
