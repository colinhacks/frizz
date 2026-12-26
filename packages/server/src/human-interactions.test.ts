import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { threadIdentityName, wakeDeliveryToken, type TranscriptMessage } from "@frizz/shared"
import { createClaudeBackend } from "./backend/claude.ts"
import type { Project } from "./project.ts"
import { createStorage, type SessionRow, type ThreadHumanInteractionRow } from "./storage.ts"
import {
  __clearTranscriptCacheForTests,
  latestWindowStart,
  pageProjectedTranscript,
  readEarlierThreadTranscriptPage,
  readLatestThreadTranscriptPage,
  spliceHumanInteractions,
} from "./transcript.ts"

const T = (sec: number) => `2026-12-01T10:${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}.000Z`

const msg = (role: "user" | "assistant", text: string, at?: string, extra: Partial<TranscriptMessage> = {}): TranscriptMessage => ({
  sourceId: `${role}:${text}`,
  role,
  text,
  tools: [],
  parts: [],
  ...(at ? { at } : {}),
  ...extra,
})

const interaction = (id: string, kind: "snooze" | "done", at: string): ThreadHumanInteractionRow => ({
  id,
  thread_slug: "t",
  kind,
  at,
})

test("spliceHumanInteractions places Snooze / Mark as done chronologically, coalesces same-slot actions, and ignores stale ones", () => {
  const base: TranscriptMessage[] = [
    msg("user", "Build X", T(0)),
    msg("assistant", "Sign-off 1", T(60)),
    // Untimestamped rest divider inherits T(60) so the snooze at T(120) lands after it, not before.
    msg("assistant", "Agent rested", undefined, { kind: "event", boundary: "rest" }),
    msg("user", "PR CI passed", T(300), { wake: true }),
    msg("assistant", "Sign-off 2", T(360)),
  ]
  const events: ThreadHumanInteractionRow[] = [
    // Predates the transcript's first timestamp — ignored.
    interaction("stale", "done", "2026-11-30T00:00:00.000Z"),
    // Rapid snooze then mark-as-done at the exact same slot between T(60) and T(300) coalesces onto done.
    interaction("s1", "snooze", T(100)),
    interaction("d1", "done", T(120)),
    // Snooze after T(360) lands at the tail.
    interaction("s2", "snooze", T(400)),
  ]
  const out = spliceHumanInteractions(base, events)
  assert.deepEqual(
    out.map((m) => ({ id: m.sourceId, boundary: m.boundary, kind: m.humanInteraction, text: m.text })),
    [
      { id: "user:Build X", boundary: undefined, kind: undefined, text: "Build X" },
      { id: "assistant:Sign-off 1", boundary: undefined, kind: undefined, text: "Sign-off 1" },
      { id: "assistant:Agent rested", boundary: "rest", kind: undefined, text: "Agent rested" },
      { id: "human-interaction:d1", boundary: "human", kind: "done", text: "Marked as done" },
      { id: "user:PR CI passed", boundary: undefined, kind: undefined, text: "PR CI passed" },
      { id: "assistant:Sign-off 2", boundary: undefined, kind: undefined, text: "Sign-off 2" },
      { id: "human-interaction:s2", boundary: "human", kind: "snooze", text: "Snoozed" },
    ],
  )
})

test("readLatestThreadTranscriptPage and readEarlierThreadTranscriptPage splice stored human interactions before sign-off projection", () => {
  __clearTranscriptCacheForTests()
  const dir = mkdtempSync(join(tmpdir(), "frizz-human-interaction-"))
  const cwdSlug = `frizz-test-hi-${process.pid}-${Date.now()}`
  const logDir = join(homedir(), ".claude", "projects", cwdSlug)
  mkdirSync(logDir, { recursive: true })
  const storage = createStorage(join(dir, "ui.db"), "p")
  try {
    const slug = "reylo"
    const sid = "11111111-2222-3333-4444-555555555555"
    const jsonlPath = join(logDir, `${sid}.jsonl`)
    const row: SessionRow = {
      slug,
      session_id: sid,
      thread_name: threadIdentityName(slug),
      spawned_at: T(0),
      last_read_at: null,
      unread: 0,
      exited: 0,
      archived: 0,
      rested_at: T(360),
      title_auto: 0,
      title: slug,
      state: "open",
      meta: null,
      seen_at: null,
      transcript_id: null,
      permission_mode: null,
    }
    storage.upsertSession(row)
    const stepsFence = "```awaiting\ntitle: Approve deploy\nsteps:\n  - Approve production deploy.\n```"
    const lines = [
      JSON.stringify({ type: "user", uuid: "u1", timestamp: T(0), message: { role: "user", content: "Ship the release." } }),
      JSON.stringify({ type: "assistant", uuid: "a1", timestamp: T(60), message: { id: "m1", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: `Ready for approval.\n\n${stepsFence}` }] } }),
      JSON.stringify({ type: "system", subtype: "turn_duration", uuid: "r1", timestamp: T(61), durationMs: 60_000 }),
      JSON.stringify({ type: "user", uuid: "u2", timestamp: T(300), message: { role: "user", content: `PR #42 updated.\n\n${wakeDeliveryToken("hi-test-wake-1")}` } }),
      // Identical fence pasted back after the human snoozed: because Snooze cleared the standing fence,
      // this rest is marked as a sign-off of the new stretch rather than dropped as a duplicate.
      JSON.stringify({ type: "assistant", uuid: "a2", timestamp: T(360), message: { id: "m2", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: stepsFence }] } }),
      JSON.stringify({ type: "system", subtype: "turn_duration", uuid: "r2", timestamp: T(361), durationMs: 60_000 }),
    ]
    writeFileSync(jsonlPath, `${lines.join("\n")}\n`)

    const project: Project = { dir, id: "p", name: "test", label: "test", stateDir: dir, cwdSlug }
    const backend = createClaudeBackend({ logDir })

    // Without Snooze, the verbatim repeat at a2 is suppressed by restatesSignOff.
    const beforeSnooze = readLatestThreadTranscriptPage(project, storage, slug, () => backend)
    assert.equal(beforeSnooze.messages.filter((m) => m.signOff).length, 1)

    // Recording a Snooze between the two turns splices the divider and lets a2 stand as a sign-off.
    const saved = storage.recordHumanInteraction(slug, "snooze", T(120), "hi_test1")
    const afterSnooze = readLatestThreadTranscriptPage(project, storage, slug, () => backend)
    const idx = afterSnooze.messages.findIndex((m) => m.sourceId === `human-interaction:${saved.id}`)
    assert.ok(idx > 0, "Snoozed divider is spliced into the projected transcript")
    assert.equal(afterSnooze.messages[idx].boundary, "human")
    assert.equal(afterSnooze.messages[idx].humanInteraction, "snooze")
    assert.equal(afterSnooze.messages[idx].text, "Snoozed")
    assert.equal(afterSnooze.messages.filter((m) => m.signOff).length, 2, "the post-snooze rest signs off its own stretch")

    // Earlier pagination respects the human interaction boundary and keeps the cursor stable.
    const paged = pageProjectedTranscript(afterSnooze.messages, afterSnooze.messages.length - 1, { maxItems: afterSnooze.messages.length - 1 - idx + 1 })
    assert.equal(paged.messages[0]?.sourceId, `human-interaction:${saved.id}`, "an earlier page with no room for the turn before stops at the Snoozed boundary")
    assert.equal(paged.reachedTurnBoundary, true)

    // latestWindowStart also stops at a human interaction when reaching back past MAX_MESSAGES.
    const longMessages: TranscriptMessage[] = [
      msg("user", "Ancient task", T(0)),
      ...Array.from({ length: 20 }, (_, i) => msg("assistant", `old-${i}`, T(10 + i))),
      { sourceId: "human-interaction:hi_mid", role: "assistant", kind: "event", boundary: "human", humanInteraction: "done", text: "Marked as done", tools: [], parts: [], at: T(50) },
      ...Array.from({ length: 305 }, (_, i) => msg("assistant", `new-${i}`, T(60 + i))),
    ]
    const start = latestWindowStart(longMessages)
    assert.equal(longMessages[start]?.sourceId, "human-interaction:hi_mid")

    // Cursor round-trip: a Done divider above the latest window is included when paging earlier.
    const pagedSlug = "reylo-paged"
    const pagedSid = "22222222-3333-4444-5555-666666666666"
    storage.upsertSession({ ...row, slug: pagedSlug, session_id: pagedSid, thread_name: threadIdentityName(pagedSlug) })
    const bigLines: string[] = [
      JSON.stringify({ type: "user", uuid: "bu0", timestamp: T(0), message: { role: "user", content: "Start" } }),
      ...Array.from({ length: 320 }, (_, i) =>
        JSON.stringify({ type: "assistant", uuid: `ba${i}`, timestamp: T(10 + i), message: { id: `bm${i}`, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: `line ${i}` }] } }),
      ),
    ]
    writeFileSync(join(logDir, `${pagedSid}.jsonl`), `${bigLines.join("\n")}\n`)
    // Two Done dividers before the 300-message tail: latestWindowStart reaches back to hi_big1 and anchors
    // the cursor ON it, and readEarlierThreadTranscriptPage resolves that cursor and lands on hi_big0.
    storage.recordHumanInteraction(pagedSlug, "snooze", T(120), "hi_big0")
    storage.recordHumanInteraction(pagedSlug, "done", T(150), "hi_big1")
    const latest = readLatestThreadTranscriptPage(project, storage, pagedSlug, () => backend)
    assert.equal(latest.hasEarlier, true)
    assert.equal(latest.messages[0]?.sourceId, "human-interaction:hi_big1", "latest window anchors on the nearest human interaction")
    assert.ok(latest.beforeCursor)
    const earlier = readEarlierThreadTranscriptPage(project, storage, pagedSlug, latest.beforeCursor!, () => backend)
    assert.equal(earlier.messages[0]?.sourceId, "human-interaction:hi_big0", "earlier page resolves the cursor and stops at the previous human interaction")
  } finally {
    storage.close()
    rmSync(logDir, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
    __clearTranscriptCacheForTests()
  }
})
