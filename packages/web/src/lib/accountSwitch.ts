import type { ProviderQuota } from "@frizz/shared"

/**
 * A provider's reading the moment its account helper switches to `id`, before a fresh one has been read: that
 * account's row in the list becomes the gauge's own reading, and the plan and the note, which described the
 * account just left, go. A row that said the account had no plan was read before the helper accepted it.
 */
export function switchedTo(quota: ProviderQuota, id: string): ProviderQuota {
  const list = quota.helperAccounts
  const account = list?.accounts.find((a) => a.id === id)
  if (!list || !account) return quota
  return {
    status: account.windows.length > 0 ? "ok" : "unavailable",
    windows: account.windows,
    helperAccounts: {
      ...list,
      active: id,
      accounts: list.accounts.map((a) => (a.id === id && a.problem ? { ...a, state: "ok", problem: undefined, detail: undefined } : a)),
    },
  }
}
