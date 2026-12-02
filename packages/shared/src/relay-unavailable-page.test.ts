import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { RELAY_UNAVAILABLE_CSP, RELAY_UNAVAILABLE_INLINE, relayUnavailableHeaders, relayUnavailablePage } from "./relay-unavailable-page.ts"

const sha256 = (text: string) => `sha256-${createHash("sha256").update(text, "utf8").digest("base64")}`

test("the policy names the page's own style and script by their real hashes", () => {
  // A browser that enforces the policy runs nothing whose hash it does not name, so a stale hash leaves the
  // page unstyled and never retrying. Recompute both after any edit to STYLE or SCRIPT.
  const { style, script, styleHash, scriptHash } = RELAY_UNAVAILABLE_INLINE
  assert.equal(styleHash, sha256(style), "STYLE_HASH is stale")
  assert.equal(scriptHash, sha256(script), "SCRIPT_HASH is stale")
  assert.match(RELAY_UNAVAILABLE_CSP, new RegExp(`style-src '${styleHash.replace(/[+/]/g, "\\$&")}'`))
  assert.match(RELAY_UNAVAILABLE_CSP, new RegExp(`script-src '${scriptHash.replace(/[+/]/g, "\\$&")}'`))
  assert.match(RELAY_UNAVAILABLE_CSP, /default-src 'none'/)
  assert.match(RELAY_UNAVAILABLE_CSP, /connect-src 'self'/)
  assert.ok(relayUnavailableHeaders().some(([name, value]) => name === "content-security-policy" && value === RELAY_UNAVAILABLE_CSP))

  // And the page carries those exact bytes, so the hash matches what the browser hashes.
  const page = relayUnavailablePage("offline", "ada.frizz.sh")
  assert.ok(page.includes(`<style>${style}</style>`))
  assert.ok(page.includes(`<script>${script}</script>`))
})

test("the address is escaped, and nothing on the page loads from another origin", () => {
  const page = relayUnavailablePage("offline", `<img src=x onerror="alert(1)">.frizz.sh`)
  assert.ok(!page.includes("<img src=x"), "the host reached the markup unescaped")
  assert.ok(page.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;.frizz.sh"))

  for (const kind of ["offline", "not-answering", "unclaimed"] as const) {
    const html = relayUnavailablePage(kind, "ada.frizz.sh")
    const sources = [...html.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => m[1]!)
    for (const source of sources) {
      assert.ok(source.startsWith("data:image/webp;base64,") || source === "https://frizz.sh", `${kind} loads ${source.slice(0, 40)}`)
    }
  }
})

test("each answer draws its own state, retries only when waiting can help, and offers the owner the fix only when starting Frizz is it", () => {
  const offline = relayUnavailablePage("offline", "ada.frizz.sh")
  assert.match(offline, /data-kind="offline"/)
  assert.match(offline, /id="retry"/)
  assert.match(offline, /<details>/)

  // Connected but slow: starting Frizz is not the fix.
  const timeout = relayUnavailablePage("not-answering", "ada.frizz.sh")
  assert.match(timeout, /data-kind="not-answering"/)
  assert.match(timeout, /id="retry"/)
  assert.doesNotMatch(timeout, /<details>/)

  // Nothing will appear by waiting.
  const unclaimed = relayUnavailablePage("unclaimed", "ada.frizz.sh")
  assert.match(unclaimed, /data-kind="unclaimed"/)
  assert.doesNotMatch(unclaimed, /id="retry"/)
  assert.doesNotMatch(unclaimed, /<details>/)

  for (const page of [offline, timeout, unclaimed]) assert.match(page, /ada\.frizz\.sh/)
})
