import type { AntigravitySwitchHold } from "@frizz/shared"

// 0.15.109 threw this exact error before sending a prompt. No other delivery error proves that.
export const LEGACY_SWITCH_REFUSAL = "The previous Antigravity account still has work in progress. Try again when it is idle."

/** Only thrown before delivery. A worker's own error text must never make a wake retryable. */
export class AntigravitySwitchBlocked extends Error {
  constructor(readonly hold: AntigravitySwitchHold) {
    super(`Antigravity account switch blocked: ${hold.reason}${hold.retryAt ? ` (recheck at ${hold.retryAt})` : ""}.`)
  }
}
