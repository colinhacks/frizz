import { doneHistory } from "./doneHistory.ts"

// WHAT ⌘K SEARCHES: ALL OF FRIZZ, FROM EVERY PAGE (maintainer 2026-12-23).
//
// The page's own boards are searched one by one, each a scope (lib/doneHistory.ts): "" on a project's page,
// each project's slug on All projects, which is every open project. A project's page holds one board, so it
// has one scope more, ELSEWHERE: every other project the server has open, searched there in one read. Until
// 2026-12-23 it had none, and a thread in another project was found only from All projects. What the page's
// own board matches is listed first, and what is found elsewhere is named by its key (lib/threadKey.ts), as
// All projects names every thread, and opened on its own project's page (lib/threadElsewhere.ts).

/** The other open projects of a project's page. `*` is no project's slug. */
export const ELSEWHERE = "*"

/** The scopes a search from this page asks, its own boards first. */
export function searchScopes(): string[] {
  const boards = Object.keys(doneHistory.scopes)
  return boards.includes("") ? [...boards, ELSEWHERE] : boards
}
