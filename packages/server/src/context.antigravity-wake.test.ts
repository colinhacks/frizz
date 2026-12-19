import assert from "node:assert/strict"
import { test } from "node:test"
import { deliverAntigravityWake } from "./context.ts"

function bridge(agySessionId = "agy-1") {
  const calls: Parameters<Parameters<typeof deliverAntigravityWake>[0]["bridge"]["followUp"]>[0][] = []
  return {
    calls,
    followUp: async (input: (typeof calls)[number]) => {
      calls.push(input)
      return { agySessionId, state: "delivered" as const, resumed: "live" as const }
    },
  }
}

const row = {
  session_id: "sess-1",
  agent_session_id: "agy-1",
  model: "antigravity:gemini-4-neon",
  effort: "xhigh",
  permission_mode: "bypassPermissions",
  exited: 0,
  runtime_generation: 1,
}

function storage() {
  const pinned: Array<[string, string]> = []
  const exited: Array<[string, boolean]> = []
  return {
    pinned,
    exited,
    setAgentSession: (slug: string, id: string) => void pinned.push([slug, id]),
    setExitedIfCurrent: (slug: string, _sid: string, _gen: number, next: boolean) => {
      exited.push([slug, next])
      return true
    },
  }
}

test("question-answer wakes forward human: true so Antigravity profile switches override sub-agent holds", async () => {
  const b = bridge("agy-2")
  const s = storage()
  await deliverAntigravityWake({
    bridge: b, storage: s, cwd: "/tmp", row, slug: "t",
    deliveryMessage: "Answers to earlier questions:\n1. Ship it? → Yes",
    deliveryId: "d-answer", human: true,
  })
  assert.equal(b.calls.length, 1)
  assert.equal(b.calls[0].human, true)
  assert.deepEqual(s.pinned, [["t", "agy-2"]])
})

test("unattended wakes omit human so Antigravity profile switches still wait out live sub-agents", async () => {
  const b = bridge()
  const s = storage()
  await deliverAntigravityWake({
    bridge: b, storage: s, cwd: "/tmp", row, slug: "t",
    deliveryMessage: "timer fired", deliveryId: "d-timer",
  })
  assert.equal(b.calls.length, 1)
  assert.equal(b.calls[0].human, undefined)
  assert.deepEqual(s.pinned, [])
})
