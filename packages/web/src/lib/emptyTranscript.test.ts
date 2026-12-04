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
  // While the first read is on its way the branch draws the transcript's placeholder and nothing else; the
  // pending cards belong to the branch after it, which a loading transcript never reaches.
  const source = readFileSync(new URL("../components/ChatView.tsx", import.meta.url), "utf8")
  const branchStart = source.indexOf("{count > 0 ? (")
  const loading = source.indexOf(') : empty === "loading" ? (', branchStart)
  const placeholder = source.indexOf("<TranscriptSkeleton />", loading)
  const settled = source.indexOf(") : (", placeholder)
  assert.ok(branchStart >= 0 && loading > branchStart && placeholder > loading && settled > placeholder, "a loading transcript draws TranscriptSkeleton in its own branch")
  const interactions = source.indexOf("<InteractionStack", branchStart)
  const questions = source.indexOf("<RegisteredQuestionStack", branchStart)
  assert.ok(interactions > settled && questions > settled, "InteractionStack and RegisteredQuestionStack sit in the branch after the loading one")
})
