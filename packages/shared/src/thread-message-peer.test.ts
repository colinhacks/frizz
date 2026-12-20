import assert from "node:assert/strict"
import { test } from "node:test"
import { formatThreadMessage, mergedWakeMessage, parseMergedWake, stripWakeTrailer, threadMessagePeer } from "./index.ts"

// A message from another thread that a usage limit held rides the thread's recovery as one part of a merged
// wake (server scheduler.ts THE WALL HOLD). The chat cuts that delivery back into its parts (FrizzWake's
// MergedWake) and draws this one through the same mapping the server uses for a lone message
// (transcript.ts userProjection), so a held message reads exactly as an unheld one does.

const message = formatThreadMessage(
  { slug: "bump-the-sdk", title: "Bump the SDK", project: "nub" },
  "The relay needs 0.3.311.",
  { ask: { id: "ask_1", kind: "question" }, inboxId: "0b1f3a52-58c4-4c6e-9d0e-7f8a2b3c4d5e" },
)

test("a held message from another thread splits back out of a merged wake as the same peer a lone one is", () => {
  const lone = threadMessagePeer(message)
  assert.ok(lone)
  assert.equal(lone.body, "The relay needs 0.3.311.")
  assert.deepEqual(lone.peer, { name: "Bump the SDK", thread: { project: "nub", slug: "bump-the-sdk", title: "Bump the SDK" }, ask: "question" })
  const parts = parseMergedWake(mergedWakeMessage([
    { reason: "session usage limit reset", message: "The session usage limit that interrupted you has reset." },
    { reason: "a message from another thread (nub/bump-the-sdk)", message },
  ], Date.UTC(2026, 11, 19, 19, 27)))
  assert.ok(parts)
  const peers = parts.map((part) => threadMessagePeer(stripWakeTrailer(part.body)))
  assert.equal(peers[0], undefined, "the recovery's own part is a wake, not a message")
  assert.deepEqual(peers[1], lone)
})
