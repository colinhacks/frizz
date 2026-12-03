import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { emptyTranscriptState } from "./emptyTranscript.ts"

const loaded = { pending: false, failed: false }
const failed = { pending: false, failed: true }
const resting = { running: false, adoptable: false }

test("a failed read is drawn as a failed read, whatever the thread is doing", () => {
  // The three things this used to say instead, each a statement about the thread the read cannot support.
  assert.equal(emptyTranscriptState(failed, resting), "failed", "not: No conversation yet.")
  assert.equal(emptyTranscriptState(failed, { running: true, adoptable: false }), "failed", "not: Session starting…")
  assert.equal(emptyTranscriptState(failed, { running: false, adoptable: true }), "failed", "not: an offer to start a session")
})

test("a read still in flight is loading, and has not failed yet", () => {
  assert.equal(emptyTranscriptState({ pending: true, failed: false }, resting), "loading")
  assert.equal(emptyTranscriptState({ pending: true, failed: false }, { running: true, adoptable: false }), "loading")
})

test("a read that came back empty says what the thread is", () => {
  assert.equal(emptyTranscriptState(loaded, { running: true, adoptable: false }), "starting")
  assert.equal(emptyTranscriptState(loaded, { running: false, adoptable: true }), "adopt")
  assert.equal(emptyTranscriptState(loaded, resting), "empty")
})

test("a history Claude Code's cleanup deleted says so, unless a session is starting over it", () => {
  const expired = { pending: false, failed: false, expired: true }
  assert.equal(emptyTranscriptState(expired, resting), "expired", "not: No conversation yet.")
  assert.equal(emptyTranscriptState(expired, { running: true, adoptable: false }), "starting")
  assert.equal(emptyTranscriptState({ ...expired, failed: true }, resting), "failed")
})

test("ChatView does not render bottom-of-chat cards before a loading transcript arrives", () => {
  const source = readFileSync(new URL("../components/ChatView.tsx", import.meta.url), "utf8")
  const branchStart = source.indexOf("{count > 0 ? (")
  const branchEnd = source.indexOf("<ColumnCenteredThreadLoader />", branchStart)
  assert.ok(branchStart >= 0 && branchEnd > branchStart)
  const fallback = source.slice(branchStart, branchEnd)
  const gate = fallback.indexOf('{empty !== "loading" && (')
  const interactions = fallback.indexOf("<InteractionStack")
  const questions = fallback.indexOf("<RegisteredQuestionStack")
  assert.ok(gate >= 0, "empty-transcript fallback must gate pending cards on empty !== \"loading\"")
  assert.ok(interactions > gate && questions > gate, "InteractionStack and RegisteredQuestionStack must sit inside the empty !== \"loading\" gate")
})
