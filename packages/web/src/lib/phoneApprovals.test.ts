import { test } from "node:test"
import assert from "node:assert/strict"
import type { InteractionRecord } from "@frizz/shared"
import { phoneApprovalBarChoices, phoneApprovalDecisions, phoneApprovalForBar, phoneApprovalRecords, phoneApprovalSubject } from "./phoneApprovals.ts"

function record(over: Partial<InteractionRecord> = {}): InteractionRecord {
  return {
    protocolVersion: 1,
    contentFormat: "plain-text",
    provider: { kind: "codex" },
    source: { kind: "runtime", id: "runtime" },
    owner: { projectId: "project", threadSlug: "thread", sessionId: "session", turnId: "turn", itemId: "item", sessionEpoch: 1, capabilityRevision: 2 },
    providerRequestId: "provider-request",
    allowedDecisions: [
      { id: "accept", semantic: "approve", label: "accept" },
      { id: "acceptForSession", semantic: "approve", label: "session" },
      { id: "decline", semantic: "deny", label: "decline" },
    ],
    payload: { kind: "command-approval", title: "Run the tests", command: { summary: "Tests", preview: "nub run test", redacted: true } },
    expiresAt: null,
    id: "interaction",
    lifecycle: "pending",
    recordRevision: 0,
    createdAt: "2026-12-02T12:00:00.000Z",
    updatedAt: "2026-12-02T12:00:00.000Z",
    completedAt: null,
    resolution: null,
    cancellationReason: null,
    ...over,
  }
}

const claude = (over: Partial<InteractionRecord> = {}) => record({
  provider: { kind: "claude" },
  allowedDecisions: [{ id: "grant-turn", semantic: "approve", label: "x" }, { id: "deny", semantic: "deny", label: "y" }],
  payload: { kind: "permission-approval", title: "Run a command?", permission: "Bash", preview: "gh pr list" },
  ...over,
})

test("the bar offers the denial and the one-off approval; a persistent approval is only in the sheet", () => {
  const codex = phoneApprovalBarChoices(phoneApprovalDecisions(record()))
  assert.equal(codex.allow?.id, "accept")
  assert.equal(codex.deny?.id, "decline")
  assert.equal(codex.more, true, "Approve for session is left for the sheet")

  const plain = phoneApprovalBarChoices(phoneApprovalDecisions(claude()))
  assert.deepEqual([plain.allow?.id, plain.deny?.id, plain.more], ["grant-turn", "deny", false])

  // Only a persistent approval on offer: nothing reaches the bar that has not said what it allows.
  const sessionOnly = phoneApprovalBarChoices(phoneApprovalDecisions(record({
    allowedDecisions: [{ id: "acceptForSession", semantic: "approve", label: "s" }, { id: "decline", semantic: "deny", label: "d" }],
  })))
  assert.equal(sessionOnly.allow, undefined)
  assert.equal(sessionOnly.more, true)
})

test("only authorization requests move to the bar, oldest first", () => {
  const form = record({
    id: "form",
    allowedDecisions: [{ id: "accept", semantic: "accept", label: "a" }, { id: "decline", semantic: "decline", label: "d" }],
    payload: { kind: "mcp-elicitation-form", title: "Fill it in", fields: [{ id: "name", label: "Name", input: "text", required: true }] },
  } as Partial<InteractionRecord>)
  const later = claude({ id: "later", createdAt: "2026-12-02T12:05:00.000Z" })
  const earlier = record({ id: "earlier", createdAt: "2026-12-02T12:01:00.000Z" })
  const settled = record({ id: "settled", lifecycle: "resolved" } as Partial<InteractionRecord>)
  const unlabeled = record({ id: "unlabeled", allowedDecisions: [{ id: "mystery", semantic: "approve", label: "?" }] })
  assert.deepEqual(phoneApprovalRecords([later, form, settled, unlabeled, earlier]).map((r) => r.id), ["earlier", "later"])
})

test("the bar skips a request that is already sending and answers the next", () => {
  const sending = record({ id: "sending", delivery: { effect: "sending" } } as Partial<InteractionRecord>)
  const next = record({ id: "next", createdAt: "2026-12-02T12:03:00.000Z" })
  assert.equal(phoneApprovalForBar([sending, next])?.id, "next")
  assert.equal(phoneApprovalForBar([sending]), undefined)
})

test("the bar names its request by what it would run or touch, not by its title", () => {
  assert.deepEqual(phoneApprovalSubject(claude({ payload: { kind: "permission-approval", title: "Run a command?", permission: "Bash", preview: "\n  git push --force\n  # and more" } })), { label: "Bash", subject: "git push --force" })
  assert.deepEqual(phoneApprovalSubject(record()), { label: "Command", subject: "nub run test" })
  assert.deepEqual(
    phoneApprovalSubject(record({ payload: { kind: "file-approval", title: "Edit?", operation: "delete", pathLabel: "src/a.ts" } } as Partial<InteractionRecord>)),
    { label: "Delete file", subject: "src/a.ts" },
  )
  // Nothing to quote: the request's own message, then its title.
  assert.equal(phoneApprovalSubject(claude({ payload: { kind: "permission-approval", title: "More access?", permission: "network", message: "Codex wants the network." } })).subject, "Codex wants the network.")
})
