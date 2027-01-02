import type { HelperAccount } from "@frizz/shared"

// WHICH CLAUDE ACCOUNT A NEW THREAD STARTS ON (server account-helper.ts). Most boards never see it: the server
// lists accounts only when the operator turned the choice on, and the control is drawn only when there is one.
//
// The pick belongs to ONE THREAD, never to the project. It is kept beside the prompt it was made for
// (lib/drafts.ts dispatchAccount), goes when that prompt is sent, and comes back with the words when the start
// fails, because a second Send on the signed-in account is exactly what the pick was made to prevent.

/** An account picked for a new thread, as its draft keeps it. */
export interface AccountPick {
  id: string
  name: string
}

/** The account in the model menu's Claude heading: a choice on a new thread, a fact on a running one. */
export interface ProfileGridAccounts {
  /** What can be picked. Empty while the helper's answer is missing, and on a running thread. */
  list: readonly HelperAccount[]
  /** What the account the provider's CLI is signed in as is called, when the helper says. */
  signedIn?: string
  /** The account the thread starts on, or runs on. None ⇒ whichever account is signed in. */
  picked?: AccountPick
  /** Absent on a running thread, which stays on the account it started on. */
  onPick?: (account: AccountPick | undefined) => void
}

export const SIGNED_IN_ACCOUNT_LABEL = "Signed-in account"

export function encodeAccountPick(account: AccountPick): string {
  return JSON.stringify({ id: account.id, name: account.name })
}

export function parseAccountPick(raw: string): AccountPick | undefined {
  if (!raw) return undefined
  try {
    const value = JSON.parse(raw) as Partial<AccountPick> | null
    return typeof value?.id === "string" && value.id && typeof value.name === "string" ? { id: value.id, name: value.name || value.id } : undefined
  } catch {
    return undefined
  }
}

/** What the closed trigger says about the account: the one picked for a new Claude thread, and nothing otherwise. A
 *  running thread's trigger stays as it was, and its menu says which account it is on. */
export function profileGridChipAccount(accounts: ProfileGridAccounts | undefined, value: { provider?: string } | undefined): string | undefined {
  return accounts?.onPick && value?.provider === "claude" ? accounts.picked?.name : undefined
}

/**
 * The control for a new thread, or undefined where there is nothing to choose: the choice is off, or the helper
 * holds one account. A pick already made always keeps the control, list or no list, so it can be seen and taken
 * back: dropping it would start the thread on the signed-in account without a word.
 */
export function newThreadAccounts(
  list: { active?: string; accounts: readonly HelperAccount[] } | undefined,
  picked: AccountPick | undefined,
  onPick: (account: AccountPick | undefined) => void,
): ProfileGridAccounts | undefined {
  const accounts = list?.accounts ?? []
  if (!picked && accounts.length < 2) return undefined
  const signedIn = accounts.find((account) => account.id === list?.active)?.label
  return { list: accounts, ...(signedIn ? { signedIn } : {}), ...(picked ? { picked } : {}), onPick }
}
