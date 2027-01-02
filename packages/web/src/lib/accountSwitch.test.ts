import assert from "node:assert/strict"
import test from "node:test"
import type { ProviderQuota } from "@frizz/shared"
import { switchedTo } from "./accountSwitch.ts"

const weekly = (usedPercent: number) => [{ key: "weekly", label: "Weekly", usedPercent }]
const QUOTA: ProviderQuota = {
  status: "ok",
  planType: "max",
  account: "a@example.com",
  readAt: 1,
  detail: "Could not refresh",
  windows: weekly(100),
  helperAccounts: {
    helper: "accounts-helper",
    active: "a",
    canUse: true,
    accounts: [
      { id: "a", label: "a@example.com", state: "spent", windows: weekly(100) },
      { id: "b", label: "b@example.com", state: "ok", windows: weekly(10) },
      { id: "c", label: "c@example.com", state: "error", problem: "no-plan", detail: "The plan has ended", windows: [] },
    ],
  },
}

test("a switch draws the new account's own reading, and nothing of the account it left", () => {
  assert.deepEqual(switchedTo(QUOTA, "b"), { status: "ok", windows: weekly(10), helperAccounts: { ...QUOTA.helperAccounts!, active: "b" } })
  const renewed = switchedTo(QUOTA, "c")
  assert.deepEqual([renewed.status, renewed.windows, renewed.helperAccounts?.active], ["unavailable", [], "c"], "with no reading yet, none")
  const { state, problem, detail } = renewed.helperAccounts!.accounts[2]!
  assert.deepEqual([state, problem, detail], ["ok", undefined, undefined], "the helper has just accepted it")
  assert.equal(switchedTo(QUOTA, "gone"), QUOTA)
})
