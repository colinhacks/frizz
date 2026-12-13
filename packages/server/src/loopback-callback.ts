// The paste box behind every OAuth sign-in that ends on a loopback redirect: an MCP server's sign-in
// (mcp-status.ts) and Codex's own login (backend/account-login.ts). On the machine itself the browser's
// redirect reaches the CLI's listener. From a phone it lands on a dead `http://127.0.0.1:<port>/…?code=…`
// page, the person pastes that address, and this server delivers it to the listener locally.
//
// This is the boundary that keeps a paste box from being a way to make the server fetch an arbitrary
// address, so every check lives here, once. The pasted text must be http, on a loopback host, on the port
// the provider's own redirect named, and, where the caller knows them, on its path and carrying this
// attempt's `state`. The request goes to 127.0.0.1 (then [::1]) on that port, never to the host as pasted;
// only the path and query are carried over. Nothing is fetched for a refused paste.

export const isLoopbackHost = (host: string): boolean => host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1"

/** What a delivery is checked against, read from the address the provider handed out. */
export interface LoopbackRedirect {
  port: number
  /** The redirect's path, when the paste must match it. */
  path?: string
  /** The attempt's OAuth `state`, when the paste must carry it. */
  state?: string
  /** The redirect's scheme, host and port, for the copy that says what the paste starts with. */
  origin?: string
}

/** The loopback redirect an authorization URL names, with its `state`, or undefined when it names none. */
export function loopbackRedirect(authUrl: string | undefined): Required<Pick<LoopbackRedirect, "port" | "path" | "origin">> & Pick<LoopbackRedirect, "state"> | undefined {
  if (!authUrl) return undefined
  try {
    const url = new URL(authUrl)
    // Exactly one: with two, which one the provider honors is its business, and the paste could be
    // checked against the other.
    if (url.searchParams.getAll("redirect_uri").length !== 1) return undefined
    const redirect = new URL(url.searchParams.get("redirect_uri") ?? "")
    if (redirect.protocol !== "http:" || !isLoopbackHost(redirect.hostname)) return undefined
    const port = Number(redirect.port)
    if (!Number.isInteger(port) || port <= 0 || port >= 65536) return undefined
    const state = url.searchParams.get("state")
    return { port, path: redirect.pathname, origin: redirect.origin, ...(state ? { state } : {}) }
  } catch {
    return undefined
  }
}

const NOT_AN_ADDRESS = "That isn't an address. Paste the whole address from the browser's address bar."
// Codex 0.177.4 redirects to http://127.0.0.1:1455, an MCP server's CLI to http://localhost:<port>.
const notTheReturn = (expected: LoopbackRedirect | undefined) =>
  `That isn't the sign-in's return address. It starts with ${expected?.origin ?? "http://localhost"}.`
const ANOTHER_SIGN_IN = "That address is from a different sign-in. Start this one again and paste the address it lands on."

/** Where a pasted address may be delivered, in order, or why it is refused (thrown, with copy to show). */
export function loopbackTargets(pasted: string, expected: LoopbackRedirect | undefined): URL[] {
  const text = pasted.trim()
  let url: URL
  try {
    if (!text || text.length > 8192 || /\s/.test(text)) throw new Error("not one address")
    url = new URL(text)
  } catch {
    throw new Error(NOT_AN_ADDRESS)
  }
  if (url.protocol !== "http:" || !isLoopbackHost(url.hostname) || url.username || url.password) throw new Error(notTheReturn(expected))
  if (expected === undefined || Number(url.port) !== expected.port) throw new Error(ANOTHER_SIGN_IN)
  if (expected.path !== undefined && url.pathname !== expected.path) throw new Error(notTheReturn(expected))
  if (expected.state !== undefined) {
    if (!url.searchParams.get("code") && !url.searchParams.get("error")) throw new Error(notTheReturn(expected))
    if (url.searchParams.get("state") !== expected.state) throw new Error(ANOTHER_SIGN_IN)
  }
  // 127.0.0.1 first: a CLI listening on IPv4 alone refuses `localhost` when it resolves to ::1.
  return ["127.0.0.1", "[::1]"].map((host) => {
    const target = new URL(`http://${host}:${expected.port}`)
    target.pathname = url.pathname
    target.search = url.search
    return target
  })
}

/**
 * Deliver a pasted return address to the listener. Throws, with copy to show, when it is refused or fails.
 *
 * `followTo` names the one redirect a caller expects the listener to send back to itself: Codex answers
 * its callback with a 302 to `http://127.0.0.1:<port>/success?…` and keeps listening until that page is
 * requested, and only then does its app-server report the sign-in (codex-rs login/src/server.rs, 0.177.4:
 * `RedirectWithHeader`, then `/success` → `ResponseAndExit`). A browser on the machine follows it; a paste
 * replayed from a phone has to. That one hop is followed by hand, with automatic redirects still off, and
 * only to the SAME listener the callback was delivered to (scheme, host and port) on exactly that path.
 * Any other Location is left alone. Without `followTo` (the MCP sign-in) no redirect is followed.
 */
export async function deliverLoopbackCallback(
  pasted: string,
  expected: LoopbackRedirect | undefined,
  fetchImpl: typeof fetch = fetch,
  options: { followTo?: string } = {},
): Promise<void> {
  let lastError: unknown
  for (const target of loopbackTargets(pasted, expected)) {
    let response: Response
    try {
      response = await fetchImpl(target, { redirect: "manual", signal: AbortSignal.timeout(15_000) })
    } catch (error) {
      lastError = error // nothing listening on this address family: try the next
      continue
    }
    // A listener answered, so its answer is the verdict; the other address family would only hide it.
    await settleAnswer(response)
    const next = options.followTo ? sameListenerHop(target, response, options.followTo) : undefined
    if (next) await settleAnswer(await fetchImpl(next, { redirect: "manual", signal: AbortSignal.timeout(15_000) }))
    return
  }
  throw new Error(`Couldn't deliver it: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

async function settleAnswer(response: Response): Promise<void> {
  if (response.status < 400) {
    await response.body?.cancel().catch(() => {})
    return
  }
  const body = (await response.text().catch(() => "")).trim().split("\n")[0]?.slice(0, 160)
  throw new Error(`Couldn't deliver it: the sign-in listener answered ${response.status}${body ? `: ${body}` : ""}`)
}

/** The redirect's target when it points back at the listener just answered, on `path`; otherwise nothing. */
function sameListenerHop(listener: URL, response: Response, path: string): URL | undefined {
  if (response.status < 300 || response.status >= 400) return undefined
  const location = response.headers.get("location")
  if (!location) return undefined
  let next: URL
  try {
    next = new URL(location, listener)
  } catch {
    return undefined
  }
  if (next.protocol !== "http:" || next.username || next.password || next.pathname !== path) return undefined
  if (next.port !== listener.port) return undefined
  // The same listener: its own host, or the other spelling of loopback it may name itself by.
  if (next.hostname !== listener.hostname && !(isLoopbackHost(next.hostname) && isLoopbackHost(listener.hostname))) return undefined
  // Deliver it to the address that answered, never to the host as the Location spelled it.
  const hop = new URL(listener.origin)
  hop.pathname = next.pathname
  hop.search = next.search
  return hop
}
