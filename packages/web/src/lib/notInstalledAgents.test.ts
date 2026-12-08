import { test } from "node:test"
import assert from "node:assert/strict"
import type { AcpAgent } from "@frizz/shared"
import { notInstalledAgents } from "./notInstalledAgents.ts"

const acp: AcpAgent[] = [
  { id: "opencode", label: "OpenCode", command: "opencode", available: false, homepage: "https://opencode.ai" },
  { id: "cursor", label: "Cursor agent", command: "cursor-agent", available: false },
  { id: "kilo", label: "Kilo", command: "kilo", available: true, homepage: "https://kilo.ai/" },
  { id: "gemini", label: "Gemini CLI", command: "gemini", available: false, homepage: "https://geminicli.com" },
  { id: "mine", label: "Mine", command: "mine-acp", available: false },
]

test("lists each ACP agent missing from PATH that has an install page, but not OpenCode, which keeps its own group", () => {
  assert.deepEqual(notInstalledAgents(acp).map((agent) => agent.id), ["gemini"])
})

test("carries each agent's install page and command", () => {
  assert.deepEqual(notInstalledAgents(acp)[0], { id: "gemini", label: "Gemini CLI", command: "gemini", homepage: "https://geminicli.com" })
})
