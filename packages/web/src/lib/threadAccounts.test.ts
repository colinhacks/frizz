import assert from "node:assert/strict"
import { test } from "node:test"
import type { HelperAccount } from "@frizz/shared"
import { encodeAccountPick, newThreadAccounts, parseAccountPick, profileGridChipAccount } from "./threadAccounts.ts"

const account = (id: string): HelperAccount => ({ id, label: `${id}@example.com`, state: "ok", windows: [] })
const pick = { id: "b", name: "b@example.com" }
const noop = () => {}

test("the account control is there when there is a choice to make, and always when one has been made", () => {
  const two = { active: "a", accounts: [account("a"), account("b")] }
  assert.equal(newThreadAccounts(undefined, undefined, noop), undefined, "the operator has not turned it on")
  assert.equal(newThreadAccounts({ accounts: [account("a")] }, undefined, noop), undefined, "one account is no choice")
  assert.equal(newThreadAccounts(two, undefined, noop)?.signedIn, "a@example.com")
  // Dropping the row would start the thread on the signed-in account without a word.
  assert.deepEqual(newThreadAccounts(undefined, pick, noop)?.picked, pick, "the list could not be read")
  assert.deepEqual(newThreadAccounts({ active: "a", accounts: [account("a")] }, pick, noop)?.picked, pick, "the account is gone from it")
})

test("the closed trigger names the account only where the thread would start on it", () => {
  const accounts = newThreadAccounts({ accounts: [account("a"), account("b")] }, pick, noop)
  assert.equal(profileGridChipAccount(accounts, { provider: "claude" }), pick.name)
  assert.equal(profileGridChipAccount(accounts, { provider: "codex" }), undefined, "another agent's thread has no account")
  assert.equal(profileGridChipAccount({ list: [], picked: pick }, { provider: "claude" }), undefined, "a running thread's trigger")
})

test("a pick survives its draft, and a draft that is not one is no pick", () => {
  assert.deepEqual(parseAccountPick(encodeAccountPick(pick)), pick)
  for (const raw of ["", "b", "null", "{}", '{"id":""}', '{"id":1,"name":"x"}']) assert.equal(parseAccountPick(raw), undefined, raw)
})
