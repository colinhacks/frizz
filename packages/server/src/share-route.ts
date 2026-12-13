// THE ONE THING THE LAUNCHER KNOWS ABOUT SHARE LINKS: WHICH PATH IS ONE. The server keeps the links,
// checks the file and serves it (share-links.ts). The launcher only lets `GET`/`HEAD /s/<token>` past its
// sign-in gate to a server that said it answers there (restart-supervisor.ts). This file is all of share
// links the `frizz` shell carries, so it imports nothing: a rule kept here ships only with a shell release.

/**
 * `/s/<token>`: 32 random bytes, base64url, so exactly 43 characters and nothing after them. FROZEN: a shell
 * already installed lets exactly these paths through to whatever server it runs, so every server must go on
 * answering each of them itself. A new shape of link is a second route beside this one, never an edit to it.
 */
export const SHARE_ROUTE = /^\/s\/([A-Za-z0-9_-]{43})$/

/**
 * Set by a launcher that passes `/s/<token>` through to its server (dev-supervisor.ts devChildEnv). A
 * server behind an older launcher mints nothing, because a visitor's request would never reach it.
 */
export const LAUNCHER_SHARES_ENV = "FRIZZ_LAUNCHER_SHARES"

/**
 * The launcher's word to its server, over the child's IPC channel, of the public address it serves:
 * `{ type, origin: string | null }`, at the server's ready and at every change (share-origin.ts).
 */
export const PUBLIC_ORIGIN_MESSAGE = "frizz-public-origin"

/** The token a request's path carries, or undefined when the path is not a share link. */
export function shareTokenOf(url: string | undefined): string | undefined {
  const path = (url ?? "/").split("?", 1)[0] ?? ""
  return SHARE_ROUTE.exec(path)?.[1]
}
