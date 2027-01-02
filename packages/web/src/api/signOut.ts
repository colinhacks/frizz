import type { FrizzSupervisorStatus } from "./restart.ts"
import { navigate } from "../lib/navigation.ts"
import { forgetProjectIcons } from "../lib/projectIconSeen.ts"
import { forgetSavedBoards } from "../lib/savedBoards.ts"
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

const AUTO_NAV_LEDGER_KEY = "frizz-auto-navigations"

/**
 * Remove all sensitive Frizz client state from localStorage and sessionStorage: cached project icons,
 * seen-icon maps, usage readings, unsent prompt/question drafts, preferences/paths, and session state.
 * Preserves only non-sensitive visual appearance keys (theme, font, code-wrap).
 *
 * Automatic eviction (`evictExpiredRemoteSession`) keeps `frizz-auto-navigations` so index.html's
 * reload loop-breaker still counts repeated 401 redirects; explicit sign-out clears it so an
 * intentional user click is never blocked by earlier automatic reloads.
 */
export function clearSensitiveStorage(options?: { preserveAutoNavLedger?: boolean }): void {
  forgetProjectIcons()
  forgetUsage()
  forgetSavedBoards()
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
    if (typeof sessionStorage !== "undefined") {
      const ledger = options?.preserveAutoNavLedger ? sessionStorage.getItem(AUTO_NAV_LEDGER_KEY) : null
      sessionStorage.clear()
      if (ledger !== null) sessionStorage.setItem(AUTO_NAV_LEDGER_KEY, ledger)
    }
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

let evicting = false

/**
 * Evict an expired or revoked remote session automatically when a 401 arrives: wipes client caches
 * and replaces the page with `/` (the supervisor's sign-in gate) through `navigate()`. No-op on
 * loopback origins.
 */
export function evictExpiredRemoteSession(go: typeof navigate = navigate): void {
  if (evicting || typeof window === "undefined" || !window.location) return
  if (isLoopbackUrl(window.location.href)) return
  evicting = true
  clearSensitiveStorage({ preserveAutoNavLedger: true })
  broadcastSignOut()
  go("/", { replace: true, reason: "remote session expired" })
}

let listening = false

/** Listen for sign-out broadcasts from sibling tabs so every open tab clears and leaves together. */
export function installSignOutListener(go: typeof navigate = navigate): void {
  if (listening || typeof window === "undefined") return
  listening = true
  const onSignOut = () => {
    if (evicting) return
    evicting = true
    clearSensitiveStorage()
    go("/", { replace: true, reason: "signed out in another tab" })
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
 * Where a signed-out browser goes: the root, which the supervisor now answers with the same signed-out
 * page any visitor without a session gets. `replace`, so Back cannot
 * return to a board this browser can no longer load.
 *
 * Clears `sessionStorage` (including `frizz-auto-navigations`) before calling `navigate()`, so an
 * explicit user sign-out goes through the navigation gate without being blocked by prior auto-navs.
 */
export function leaveAfterSignOut(go: typeof navigate = navigate): void {
  clearSensitiveStorage()
  broadcastSignOut()
  go("/", { replace: true, reason: "this device signed out" })
}
