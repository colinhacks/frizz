// A THREAD IN THE ADDRESS BAR, for the e2e tests that check where the app went.
//
// The address names a thread by its number and current title, `?thread=142-improve-the-add-flow` or
// `/thread/142-improve-the-add-flow`, and an old slug link still opens it (packages/web/src/lib/
// threadHandle.ts). A test that seeded a thread knows its slug, not its number, so it reads the numbers
// off the project's board and asks `addressNames` rather than comparing the address to the slug.

import { createRpcClient } from "./rpc-client.mjs"

/** Every thread of `project`'s board on the server at `origin`, slug → number (absent: no number). */
export async function threadNumbers(origin, project) {
  const board = await createRpcClient(origin, project).query("board")
  return Object.fromEntries(board.threads.map((t) => [t.id, t.number]))
}

/** Does an address token (a `?thread=` value, a `/thread/<token>` segment) name this thread? */
export function addressNames(token, slug, number) {
  if (token == null) return false
  return token === slug || (number != null && token.split("-")[0] === String(number))
}
