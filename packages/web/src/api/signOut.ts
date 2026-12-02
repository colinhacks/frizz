import type { FrizzSupervisorStatus } from "./restart.ts"
import { navigate } from "../lib/navigation.ts"
import { forgetProjectIcons } from "../lib/projectIconSeen.ts"
import { forgetUsage } from "../lib/usageKept.ts"
import { isLoopbackUrl } from "../lib/mobileThread.ts"

// ── "Sign out this device" ─────────────────────────────────────────────────────────────────────────────
// Ends the remote-access session of the browser that asks, and no other. The supervisor reads the id
// out of this request's own session cookie, so there is nothing here to name another device with — and
// there must not be: signing out OTHER devices is `frizz --sign-out` on the host, loopback only, so a
// stolen phone cannot evict the laptop (docs/remote-access.md).

export const SIGN_OUT_THIS_DEVICE_PATH = "/_frizz/control/sign-out"

/** Mirrors SignOutThisDeviceResult in packages/server/src/restart-supervisor.ts. */
export type SignOutThisDeviceResult =
  | { protocol: 1; result: "signed-out"; id: string }
  | { protocol: 1; result: "cookie-cleared" }
  | { protocol: 1; result: "no-remote-session" }

/**
 * Is this page on a remote session it could sign out? Strict, like isDevFrizzBuild: an unreachable
 * supervisor, one that predates the field, and the operator's own loopback tab all read "no".
 */
export function isRemoteSession(status: FrizzSupervisorStatus | null | undefined): boolean {
  return status?.remoteSession === true
}

/**
 * Has this browser stopped holding a session, so the next navigation lands on the sign-in page?
 *
 * `no-remote-session` from the TUNNEL (401) means the cookie was already dead — signed out from another
 * tab, or with `--sign-out` — which is the state the row was asking for. From loopback (200) it means
 * there never was one, and a caller that expected to end a session should say so rather than navigate.
 */
export function signedOutOutcome(status: number, body: SignOutThisDeviceResult): boolean {
  if (body.result === "signed-out" || body.result === "cookie-cleared") return true
  return status === 401
}

export async function signOutThisDevice(fetcher: typeof fetch = fetch): Promise<{ signedOut: boolean; result: SignOutThisDeviceResult }> {
  const response = await fetcher(SIGN_OUT_THIS_DEVICE_PATH, {
    method: "POST",
    headers: { "cache-control": "no-store" },
    // Explicit, though same-origin is fetch's default: the Set-Cookie that clears the session must be
    // honoured, and the request must carry the cookie it is ending.
    credentials: "same-origin",
  })
  let body: SignOutThisDeviceResult | undefined
  try {
    body = await response.json() as SignOutThisDeviceResult
  } catch {
    // An older supervisor, or `pnpm dev` with none, answers HTML or 404.
  }
  const known = body?.protocol === 1
    && (body.result === "signed-out" || body.result === "cookie-cleared" || body.result === "no-remote-session")
  if (!known || !body) throw new Error("This Frizz cannot sign a device out from the browser")
  return { signedOut: signedOutOutcome(response.status, body), result: body }
}

const SIGN_OUT_CHANNEL = "frizz:sign-out"
const SIGN_OUT_STORAGE_KEY = "frizz:signed-out-at"

/** Non-sensitive visual preference keys preserved across sign-out. */
const VISUAL_PREF_KEYS = new Set([
  "frizz:theme",
  "frizz:themePreset",
  "frizz:font",
  "frizz:codeWrap",
])

/**
 * Remove all sensitive Frizz client state from localStorage and sessionStorage: cached project icons,
 * seen-icon maps, usage readings, unsent prompt/question drafts, preferences/paths, and session state.
 * Preserves only non-sensitive visual appearance keys (theme, font, code-wrap).
 */
export function clearSensitiveStorage(): void {
  forgetProjectIcons()
  forgetUsage()
  try {
    if (typeof localStorage !== "undefined") {
      const toRemove: string[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (!key || VISUAL_PREF_KEYS.has(key)) continue
        if (/^frizz[-:.]/i.test(key) || key === "openWith" || key === "sidebarBands") {
          toRemove.push(key)
        }
      }
      for (const key of toRemove) localStorage.removeItem(key)
    }
  } catch {
    // Storage unavailable.
  }
  try {
    if (typeof sessionStorage !== "undefined") sessionStorage.clear()
  } catch {
    // Storage unavailable.
  }
}

function broadcastSignOut(): void {
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(SIGN_OUT_CHANNEL)
      channel.postMessage("signed-out")
      channel.close()
    }
  } catch {
    // BroadcastChannel unavailable.
  }
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(SIGN_OUT_STORAGE_KEY, String(Date.now()))
      localStorage.removeItem(SIGN_OUT_STORAGE_KEY)
    }
  } catch {
    // Storage unavailable.
  }
}

function directReplaceRoot(): void {
  if (typeof window !== "undefined" && window.location) {
    window.location.replace("/")
  }
}

let evicting = false

/**
 * Evict an expired or revoked remote session automatically when a 401 arrives: wipes client caches
 * and replaces the page with `/` (the supervisor's sign-in gate). No-op on loopback origins.
 */
export function evictExpiredRemoteSession(): void {
  if (evicting || typeof window === "undefined" || !window.location) return
  if (isLoopbackUrl(window.location.href)) return
  evicting = true
  clearSensitiveStorage()
  broadcastSignOut()
  directReplaceRoot()
}

let listening = false

/** Listen for sign-out broadcasts from sibling tabs so every open tab clears and leaves together. */
export function installSignOutListener(): void {
  if (listening || typeof window === "undefined") return
  listening = true
  const onSignOut = () => {
    if (evicting) return
    evicting = true
    clearSensitiveStorage()
    directReplaceRoot()
  }
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(SIGN_OUT_CHANNEL)
      channel.addEventListener("message", (event) => {
        if (event.data === "signed-out") onSignOut()
      })
    }
  } catch {
    // BroadcastChannel unavailable.
  }
  window.addEventListener("storage", (event) => {
    if (event.key === SIGN_OUT_STORAGE_KEY && event.newValue !== null) onSignOut()
  })
}

/**
 * Where a signed-out browser goes: the root, which the supervisor now answers with the same
 * "needs a current access link" page any visitor without a session gets. `replace`, so Back cannot
 * return to a board this browser can no longer load.
 *
 * Uses direct `window.location.replace("/")` when no custom navigator is injected, so the auto-nav
 * rate limiter in `index.html` can never block an explicit user sign-out.
 */
export function leaveAfterSignOut(go?: typeof navigate): void {
  clearSensitiveStorage()
  broadcastSignOut()
  if (go) {
    go("/", { replace: true, reason: "this device signed out" })
    return
  }
  directReplaceRoot()
}
