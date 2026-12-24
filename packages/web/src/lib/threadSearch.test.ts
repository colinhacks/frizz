import assert from "node:assert/strict"
import test from "node:test"
import type { ThreadSearchInput, ThreadSearchResult, ThreadView } from "@frizz/shared"
import { ELSEWHERE } from "./searchScopes.ts"
import { searchThreadsElsewhere, THREAD_SEARCH_PAGE, type ElsewhereThread } from "./threadSearch.ts"

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const found = (project: string, id: string) => ({ project, thread: { id } as ThreadView })

test("the other projects' threads are read a page at a time, each under its project's key", async () => {
  const all = Array.from({ length: THREAD_SEARCH_PAGE + 5 }, (_, i) => found(i % 2 ? "acme" : "beta", "same-slug-" + (i >> 1)))
  const reads: ThreadSearchInput[] = []
  let hits: ElsewhereThread[] = []
  const search = searchThreadsElsewhere("  auth ", (h) => (hits = h), async (input): Promise<ThreadSearchResult> => {
    reads.push(input)
    const from = input.offset ?? 0
    const end = from + input.limit
    return { threads: all.slice(from, end), ...(end < all.length ? { next: end } : {}) }
  }, ["", ELSEWHERE])!
  assert.equal(search.hasMore(), true, "while the first read is out")
  await tick()
  assert.equal(hits.length, THREAD_SEARCH_PAGE)
  assert.deepEqual(hits.slice(0, 2).map((h) => h.key), ["beta~same-slug-0", "acme~same-slug-0"], "one slug in two projects is two threads")
  search.more()
  await tick()
  assert.equal(hits.length, all.length)
  assert.equal(search.hasMore(), false)
  assert.deepEqual(reads, [{ query: "auth", limit: THREAD_SEARCH_PAGE }, { query: "auth", limit: THREAD_SEARCH_PAGE, offset: THREAD_SEARCH_PAGE }])
})

test("nothing is asked on All projects, which holds every board; a first read that fails answers no rows", async () => {
  const read = () => Promise.reject(new Error("offline"))
  assert.equal(searchThreadsElsewhere("auth", () => assert.fail(), read, ["acme", "beta"]), null)
  const answer = await new Promise<ElsewhereThread[]>((resolve) => searchThreadsElsewhere("auth", resolve, read, ["", ELSEWHERE]))
  assert.deepEqual(answer, [])
})

test("a query typed over hears nothing more", async () => {
  const search = searchThreadsElsewhere("auth", () => assert.fail("cancelled"), async () => ({ threads: [found("acme", "a")] }), ["", ELSEWHERE])!
  search.cancel()
  await tick()
  assert.equal(search.hasMore(), false)
})
