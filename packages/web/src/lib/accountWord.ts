import type { HelperAccount } from "@frizz/shared"

/**
 * What a row says when there is no reading to draw: the account cannot be read, or the helper reports it spent and
 * sends no window. A reading always wins, because what is left is a fact about the account and `state` is the
 * helper's opinion of it. `reserved` (a helper keeping its last few percent back) is that helper's business, so the
 * card never says it: the row reads 5% like any other (maintainer 2026-12-22).
 */
export function accountWord(account: HelperAccount, read: boolean): string | undefined {
  if (account.state === "needs-login") return "Needs sign-in"
  if (account.state === "error") return account.problem === "no-plan" ? "No active plan" : "Unreadable"
  return account.state === "spent" && !read ? "Spent" : undefined
}
