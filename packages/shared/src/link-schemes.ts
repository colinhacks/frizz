// Which links Frizz draws as links: the ONE list, read by the Markdown sanitizer (web/lib/markdown.ts,
// which every message, question card, step and done card goes through) and by the registration behind
// `frizzctl link` (server/thread-links.ts, whose rows the rail and the phone's sheet draw as anchors).
// Each kept a list of its own until 2026-12-15. Add a scheme here and both take it.
//
// Every scheme on it only opens something: none runs code in this page or reads a file. `x-apple.systempreferences:`
// opens a pane of System Settings on the Mac showing Frizz, and does nothing on any other device. It is
// named in full: `x-apple.` is a prefix many unrelated handlers share.
//
// NOT readers, because each means a web page and nothing else: a provider's sign-in page and a pull
// request card's URL (both http(s) only), and the server's own opener (server/open-external.ts), which
// hands an address to the OS with no browser asking first.
const LINK_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:", "mailto:", "x-apple.systempreferences:"])

/** Whether a protocol, spelled as the URL parser spells it (`https:`), is one Frizz draws as a link. */
export function isLinkProtocol(protocol: string): boolean {
  return LINK_PROTOCOLS.has(protocol)
}

/**
 * Whether an untrusted href may stay on an anchor: one of the protocols above, or a path on this origin
 * (an in-app route, the image route, an `#anchor`).
 *
 * Judged on the protocol the URL parser resolves, which is what a click follows: the parser skips a tab
 * or a newline inside a scheme and a control character in front of one, so `java&#9;script:` is
 * `javascript:` to the browser, and a pattern over the raw text misses each.
 */
export function isLinkDestination(href: string): boolean {
  try {
    return isLinkProtocol(new URL(href, "http://frizz.invalid/").protocol)
  } catch {
    return false
  }
}
