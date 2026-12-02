// A THREAD IN THE ADDRESS BAR, for the e2e tests that check where the app went.
//
// The address names a thread by its number and current title, `?thread=142-improve-the-add-flow` or
// `/thread/142-improve-the-add-flow`, and an old slug link still opens it (packages/web/src/lib/
// threadHandle.ts). A test that seeded a thread knows its slug, not its number, so it reads the numbers
// off the project's board and asks `addressNames` rather than comparing the address to the slug.

import { createRpcClient } from "./rpc-client.mjs"

/**
 * Every thread of `project`'s board on the server at `origin`, slug → number (absent: no number).
 *
 * A thread seeded a moment ago can take a second to reach the board, and read before then it has no
 * number, so `addressNames` would refuse its own address. Name the threads the test will look for in
 * `wait` and this asks again until each is there with a number (up to 15s).
 */
export async function threadNumbers(origin, project, wait = []) {
  const api = createRpcClient(origin, project)
  for (let i = 0; ; i++) {
    const board = await api.query("board")
    const numbers = Object.fromEntries(board.threads.map((t) => [t.id, t.number]))
    if (wait.every((slug) => numbers[slug] != null) || i >= 60) return numbers
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** Does an address token (a `?thread=` value, a `/thread/<token>` segment) name this thread? */
export function addressNames(token, slug, number) {
  if (token == null) return false
  return token === slug || (number != null && token.split("-")[0] === String(number))
}

/**
 * `path` with the thread it names written as `slug`, when the address names that thread by number: so a
 * test can keep comparing whole paths. A path naming any other thread comes back as it was.
 */
export function withThreadSlug(path, slug, number) {
  const url = new URL(path, "http://address.invalid")
  const query = url.searchParams.get("thread")
  if (query !== slug && addressNames(query, slug, number)) url.searchParams.set("thread", slug)
  const segments = url.pathname.split("/")
  const at = segments.lastIndexOf("thread")
  if (at !== -1 && at === segments.length - 2 && segments[at + 1] !== slug && addressNames(segments[at + 1], slug, number)) {
    segments[at + 1] = slug
    url.pathname = segments.join("/")
  }
  const outer = /^https?:\/\//.test(path) ? `${new URL(path).origin}` : ""
  return `${outer}${url.pathname}${url.search}${url.hash}`
}
