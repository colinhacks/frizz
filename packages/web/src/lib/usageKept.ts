import type { AuthSnapshot, OpencodeUsage, ProviderQuota, QuotaSnapshot } from "@frizz/shared"

// THE USAGE READINGS THIS DEVICE KEPT (lib/usage.ts has why): one localStorage entry, parsed once per page and
// held in memory after that, so the card and every gauge can read it on each render for nothing. This tab is
// the entry's only writer that matters: another tab's write is picked up on its next page load.
//
// It names the machine's accounts (emails, plans, sign-in state) and what OpenCode spent, so signing this
// device out forgets it (api/signOut.ts), as it forgets the project icons.

export type UsageProviderKey = "claude" | "codex" | "antigravity" | "opencode"
export type LastUsed = Partial<Record<UsageProviderKey, number>>

export interface Kept<T> { at: number; value: T }
export interface KeptUsage {
  quota?: Kept<QuotaSnapshot>
  auth?: Kept<AuthSnapshot>
  antigravity?: Kept<ProviderQuota>
  /** Kept with the local day it was read on: "today" means nothing on another day. */
  opencode?: Kept<OpencodeUsage> & { day: string }
  lastUsed?: LastUsed
}

export const USAGE_KEPT_KEY = "frizz.usage.v1"

let memo: KeptUsage | undefined

export function keptUsage(): KeptUsage {
  if (memo) return memo
  try {
    const raw = localStorage.getItem(USAGE_KEPT_KEY)
    const parsed = raw ? JSON.parse(raw) : undefined
    memo = parsed && typeof parsed === "object" ? parsed as KeptUsage : {}
  } catch {
    memo = {}
  }
  return memo
}

export function keepUsage(change: (kept: KeptUsage) => KeptUsage): void {
  memo = change(keptUsage())
  try {
    localStorage.setItem(USAGE_KEPT_KEY, JSON.stringify(memo))
  } catch {
    // A private window or a full quota keeps nothing past this page; the card then starts from its placeholder.
  }
}

/** Signing this device out: nothing about the machine's accounts stays behind on the origin. */
export function forgetUsage(): void {
  memo = undefined
  try {
    localStorage.removeItem(USAGE_KEPT_KEY)
  } catch {
    // Nothing kept, then.
  }
}
