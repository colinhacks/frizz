import assert from "node:assert/strict"
import { test } from "node:test"
import type { HibernationBackendDeps } from "./thread-hibernation.ts"
import { createThreadTyping, typingHold } from "./thread-typing.ts"
import type { SessionRow } from "./storage.ts"
import type { SessionTelemetry } from "./tailer.ts"

const row = (over: Partial<SessionRow> = {}): SessionRow =>
  ({ slug: "acme", session_id: "sess-1", backend: "claude", claude_runtime: "broker", state: "open", archived: 0, exited: 0, permission_pending: null, ...over }) as SessionRow
const rest = (over: Partial<SessionTelemetry> = {}): SessionTelemetry =>
  ({ turn: "idle", permPrompt: false, subAgents: [], bgShells: [], ...over }) as SessionTelemetry

function harness(over: { row?: () => SessionRow | undefined; telemetry?: () => SessionTelemetry | undefined; asleep?: () => boolean; wake?: () => Promise<void> } = {}) {
  const calls: string[] = []
  const log: string[] = []
  const port: HibernationBackendDeps = {
    liveDaemons: () => [],
    retire: () => { calls.push("retire"); return true },
    runtimeHold: () => undefined,
    settled: () => true,
    asleep: over.asleep ?? (() => true),
    wake: over.wake ?? (async () => { calls.push("wake") }),
  }
  const typing = createThreadTyping({ backends: { claude: port, antigravity: port }, row: over.row ?? (() => row()), telemetry: over.telemetry ?? (() => rest()), now: () => 1_000, log: (m) => log.push(m) })
  return { typing, calls, log }
}

test("the first keystroke starts a sleeping thread's agent, whichever backend sleeps", async () => {
  for (const over of [{}, { backend: "antigravity", claude_runtime: null }]) {
    const { typing, calls } = harness({ row: () => row(over) })
    assert.equal(await typing.note("acme", "sess-1"), true)
    assert.deepEqual(calls, ["wake"])
  }
})

test("a thread already awake is left alone, and still counts as written to", async () => {
  const { typing, calls } = harness({ asleep: () => false })
  assert.equal(await typing.note("acme", "sess-1"), false)
  assert.deepEqual(calls, [])
  assert.equal(typing.typedAt("sess-1"), 1_000)
})

// Each is a thread whose next message does more than start a process.
test("nothing is started where the message itself has more to do", async () => {
  const cases: [string, Partial<SessionRow>, SessionTelemetry | undefined][] = [
    ["backend-cannot-hibernate", { backend: "codex", claude_runtime: null }, rest()],
    ["archived", { archived: 1 }, rest()],
    ["archived", { state: "archived" }, rest()],
    ["stopped", { exited: 1 }, rest()],
    ["permission-change", { permission_pending: "auto" } as Partial<SessionRow>, rest()],
    ["no-telemetry", {}, undefined],
    ["no-telemetry", {}, rest({ noTranscript: true })],
    ["turn-in-flight", {}, rest({ turn: "in-flight" })],
    ["usage-limit", {}, rest({ limitFault: { window: "five_hour", at: "2026-01-01T00:00:00.000Z" } as unknown as SessionTelemetry["limitFault"] })],
  ]
  for (const [hold, over, telemetry] of cases) {
    assert.equal(typingHold(row(over), telemetry), hold)
    const { typing, calls } = harness({ row: () => row(over), telemetry: () => telemetry })
    assert.equal(await typing.note("acme", "sess-1"), false, hold)
    assert.deepEqual(calls, [], hold)
  }
})

test("a page still showing a replaced session starts nothing", async () => {
  const { typing, calls } = harness({ row: () => row({ session_id: "sess-2" }) })
  assert.equal(await typing.note("acme", "sess-1"), false)
  assert.equal(await harness({ row: () => undefined }).typing.note("acme", "sess-1"), false)
  assert.deepEqual(calls, [])
})

test("an agent that will not start is logged, never thrown at the page", async () => {
  const { typing, log } = harness({ wake: async () => { throw new Error("no binary") } })
  assert.equal(await typing.note("acme", "sess-1"), false)
  assert.match(log.join(), /no binary/)
})

// Marking it done ended a session that had no process yet, so the one that was on its way would stay up.
test("a thread marked done while its agent started does not keep it", async () => {
  let archived = 0
  const { typing, calls } = harness({ row: () => row({ archived }), wake: async () => { archived = 1 } })
  assert.equal(await typing.note("acme", "sess-1"), false)
  assert.deepEqual(calls, ["retire"])
})
