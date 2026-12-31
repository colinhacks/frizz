import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

// THE KEY IN AN HTML PAGE'S OWN ADDRESS, which is what lets that page load itself again.
//
// `/local-file` serves an agent's HTML page in a sandbox with an opaque origin (local-file.ts HTML_PAGE_CSP), so to
// a browser the page is another site. Its own `location.reload()`, and a reload from the browser's toolbar, say
// `Sec-Fetch-Site: cross-site` and carry no Origin (measured 2026-12-31, Chromium and WebKit), which is exactly what
// a link on somebody else's site says. The origin gate refused both, so a page's "Start over" button landed on
// "Can't open this link".
//
// So the route puts a key in the address of the page it opens, and the gate takes the key as proof that Frizz made
// the address. It is a MAC of the one path it opens and no other site can work one out. A page can read its own and
// give it away, and all it buys is a link to that same page. It stands in for the origin check alone: a remote
// caller still needs a session, which the launcher judges before the request gets here.

export const PAGE_KEY_PARAM = "page-key"

const secrets = new Map<string, Buffer>()

/** One for the machine, beside `shares.json`, and on disk so a tab left open still reloads after Frizz restarts. */
function pageSecret(stateDir: string): Buffer {
  const path = join(dirname(dirname(stateDir)), "page-key")
  const known = secrets.get(path)
  if (known) return known
  let secret = randomBytes(32)
  try {
    writeFileSync(path, secret, { mode: 0o600, flag: "wx" })
  } catch {
    try {
      const kept = readFileSync(path)
      if (kept.byteLength === secret.byteLength) secret = kept
    } catch {
      // Neither written nor read: a key for this process, whose tabs reload until it ends.
    }
  }
  secrets.set(path, secret)
  return secret
}

export function pageKey(stateDir: string, path: string): string {
  return createHmac("sha256", pageSecret(stateDir)).update(path).digest("base64url")
}

/** Does this `/local-file` query carry the key to the path it names? */
export function pageKeyHolds(stateDir: string, search: string): boolean {
  const query = new URLSearchParams(search)
  const given = query.get(PAGE_KEY_PARAM)
  const path = query.get("path")
  if (!given || !path) return false
  const expected = Buffer.from(pageKey(stateDir, path))
  const actual = Buffer.from(given)
  return actual.byteLength === expected.byteLength && timingSafeEqual(actual, expected)
}

/** The same query with the key in it, every other parameter as it was sent: the page may read its own. */
export function withPageKey(stateDir: string, search: string): string {
  const path = new URLSearchParams(search).get("path") ?? ""
  const kept = search.replace(/^\?/u, "").split("&").filter((part) => part && !part.startsWith(`${PAGE_KEY_PARAM}=`))
  return `?${[...kept, `${PAGE_KEY_PARAM}=${pageKey(stateDir, path)}`].join("&")}`
}
