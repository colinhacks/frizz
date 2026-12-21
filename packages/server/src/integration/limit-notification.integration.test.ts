import assert from "node:assert/strict"
import { mkdirSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { ListThreadsResult, ThreadReading, wakeDeliveryToken } from "@frizz/shared"
import { mayHaveLiveBackgroundWork, needsFreshProcessForLimit } from "../backend/usage-limit.ts"
import { createScheduler } from "../scheduler.ts"
import { findBoardThreads, listBoardThreads } from "../thread-listing.ts"
import { threadReading } from "../thread-reading.ts"
import { createIntegrationHarness } from "./harness.ts"
import {
  agentDispatchRecord, agentLaunchRecord, assistantEvent, assistantRecord, event, record, resultEvent,
  taskNotificationRecord, userRecord,
} from "./scripted-claude.ts"

const project = { name: "Example", id: "example", slug: "example" }
const stop = (at: string) => record({
  type: "assistant", timestamp: at, isApiErrorMessage: true, error: "rate_limit", apiErrorStatus: 429,
  message: { model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: "5-hour limit · resets 1am (UTC)" }] },
})

// The two commands see the same evidence, including a child nested in its parent's listing or read
// by its own slug. Exercise the wire schemas too: dropping a field on either route loses the distinction.
function reads(h: ReturnType<typeof createIntegrationHarness>, slug: string) {
  const board = h.board.refresh().threads
  const nowMs = h.clockMs()
  const view = board.find((t) => t.id === slug)!
  const read = (target: typeof view) => ThreadReading.parse(threadReading(target, project, { board, nowMs }))
  const direct = read(view).thread
  const listed = ListThreadsResult.parse(listBoardThreads(board, project, { nowMs })).threads
  const found = findBoardThreads(slug, [{ project, threads: board }], { nowMs }).matches.find((t) => t.slug === slug)!
  const parent = view.parentSlug
  const rows = parent
    ? [listed.find((t) => t.slug === parent)!.children![0]!, read(board.find((t) => t.id === parent)!).registrations.children[0]!]
    : [listed.find((t) => t.slug === slug)!]
  assert.equal(direct.parent?.slug, parent)
  for (const row of [found, ...rows]) {
    assert.equal(row.runtime, direct.runtime)
    assert.equal(row.limited, direct.limited)
    assert.deepEqual(row.limitPause, direct.limitPause)
    assert.deepEqual(row.unconfirmedLimitResume, direct.unconfirmedLimitResume)
  }
  return direct
}

test("a task notice after a Claude limit is not proof of a resume or permission to take over", async (t) => {
  const h = createIntegrationHarness()
  t.after(() => h.close())
  const at = () => new Date(h.clockMs()).toISOString()
  const root = h.dispatch("root")
  const child = h.dispatch("child")
  h.storage.setParentSlug(child.slug, root.slug)
  const limitAt = at()
  for (const s of [root, child]) {
    const dir = join(h.project.dir, "claude-logs", s.sessionId, "subagents")
    mkdirSync(dir, { recursive: true })
    const out = join(dir, "agent-task-1.jsonl")
    writeFileSync(out, "")
    utimesSync(out, h.clockMs() / 1000, h.clockMs() / 1000)
    s.play(record(userRecord("start", at())), record(agentDispatchRecord("tool", "Check", at())),
      record(agentLaunchRecord("tool", out, at(), "task-1")), stop(at()), event(resultEvent(s.sessionId, true)))
  }
  await h.settle()
  for (const s of [root, child]) {
    const stopped = reads(h, s.slug)
    assert.equal(stopped.runtime, "turn-idle")
    assert.equal(stopped.limited, true)
    assert.equal(stopped.limitPause?.window, "session")
    assert.ok(stopped.limitPause?.resumesAt)
    assert.equal(stopped.subAgents, 1)
    assert.equal(mayHaveLiveBackgroundWork(h.telemetry(s.slug)), true)
  }

  h.advance(30_000)
  const notificationAt = at()
  const queued = taskNotificationRecord("tool", "completed", notificationAt)
  root.play(record(queued))
  child.play(record({ type: "attachment", timestamp: at(), attachment: { type: "queued_command", commandMode: "task-notification", prompt: queued.content } }))
  await h.settle()
  for (const s of [root, child]) {
    const stillStopped = reads(h, s.slug)
    assert.equal(stillStopped.limited, true)
    assert.equal(stillStopped.subAgents, 0)
    assert.equal(stillStopped.runtime, "turn-idle")
  }

  const notice = { type: "user", timestamp: at(), promptSource: "system" }
  root.play(record({ ...notice, message: { content: queued.content } }))
  child.play(record({ ...notice, message: { content: [{ type: "text", text: queued.content }] } }),
    event(assistantEvent("background", child.sessionId, "tool")))
  await h.settle()
  // No events on a cold read, and no chance to see the intermediate idle turn.
  const replay = h.dispatch("replay")
  replay.play(...root.written().map(record))
  const resumes: string[] = []
  const scheduler = createScheduler({
    storage: h.storage, tailer: h.tailer, now: h.clockMs, log: () => {}, wakeQuietWindowMs: 0,
    resume: (slug) => void resumes.push(slug),
  })
  t.after(() => scheduler.stop())
  for (const delta of [0, 3 * 3600_000]) {
    h.advance(delta)
    if (delta) h.storage.setParentSlug(child.slug, replay.slug)
    await h.settle()
    await scheduler.tick()
    for (const s of [root, child, replay]) {
      const uncertain = reads(h, s.slug)
      assert.equal(uncertain.runtime, "unconfirmed")
      assert.equal(uncertain.limited, undefined)
      assert.deepEqual(uncertain.unconfirmedLimitResume, { at: limitAt, window: "session", notificationAt, resetAt: "2026-07-01T01:00:00.000Z" })
      const tele = h.telemetry(s.slug)!
      assert.equal(tele.turn, "in-flight", "the takeover guard stays closed, even past the reset")
      assert.equal(needsFreshProcessForLimit(tele.limitFault, h.clockMs()), false)
    }
    assert.deepEqual(resumes, [], "a possible turn must not earn an automatic restart")
  }
  assert.equal(reads(h, child.slug).parent?.slug, replay.slug)
  assert.equal(reads(h, root.slug).children, undefined)

  // Tool-only progress is real even while the last line still shows the limit. A new refusal is a
  // different stop. A real input such as Continue now still opens its usual protected turn.
  root.play(record(agentDispatchRecord("next", "Review", at())))
  child.play(record(assistantRecord("Checking", "tool_use", at())))
  replay.play(record(userRecord("continue", at())))
  await h.settle()
  for (const s of [root, child, replay]) {
    const resumed = reads(h, s.slug)
    assert.equal(resumed.runtime, "running")
    assert.equal(resumed.unconfirmedLimitResume, undefined)
    assert.equal(resumed.limited, undefined)
  }
  child.play(stop(at()), event(resultEvent(child.sessionId, true)))
  root.play(record(assistantRecord("Finished", "end_turn", at())))
  await h.settle()
  assert.equal(reads(h, child.slug).limited, true)
  assert.equal(reads(h, child.slug).unconfirmedLimitResume, undefined)
  assert.equal(reads(h, root.slug).runtime, "turn-idle")
})

test("a held message survives task completion and goes once, with recovery only for a confirmed stop", async () => {
  const h = createIntegrationHarness()
  const at = () => new Date(h.clockMs()).toISOString()
  const stopped = h.dispatch("stopped")
  const pending = h.dispatch("pending")
  const sessions = [stopped, pending]
  const sent: { slug: string; message: string }[] = []
  const scheduler = createScheduler({
    storage: h.storage, tailer: h.tailer, now: h.clockMs, log: () => {}, wakeQuietWindowMs: 0,
    resume: (slug, message, id) => {
      sent.push({ slug, message })
      sessions.find((s) => s.slug === slug)!.play(record(userRecord(`${message}\n\n${wakeDeliveryToken(id)}`, at())))
    },
  })
  try {
    for (const s of sessions) s.play(stop(at()), event(resultEvent(s.sessionId, true)))
    await h.settle()
    scheduler.start()
    await scheduler.tick()
    for (const { slug, sessionId } of sessions) {
      assert.ok(scheduler.holdThreadMessage?.({ slug, sessionId, id: slug, sender: "other", message: `Report for ${slug}` }))
    }
    await scheduler.tick()
    const queued = taskNotificationRecord("tool", "failed", at())
    stopped.play(record(queued))
    pending.play(record({ ...userRecord(String(queued.content), at()), promptSource: "system" }))
    h.advance(15 * 60_000)
    await h.settle()
    await scheduler.tick()
    assert.equal(sent.length, 0, "the notification alone cannot release a message held until reset")
    h.advance(47 * 60_000)
    await scheduler.tick()
    await h.settle()
    h.advance(15 * 60_000)
    await scheduler.tick()
    assert.equal(sent.length, 2)
    for (const { slug } of sessions) {
      const { message } = sent.find((s) => s.slug === slug)!
      assert.equal(message.split(`Report for ${slug}`).length, 2)
      assert.equal(message.includes("usage limit"), slug === stopped.slug)
      assert.equal(reads(h, slug).runtime, "running")
    }
  } finally {
    await scheduler.stop()
    h.close()
  }
})
