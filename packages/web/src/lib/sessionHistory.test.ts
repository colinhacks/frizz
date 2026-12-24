import assert from "node:assert/strict"
import { test } from "node:test"
import type { BoardSnapshot, OlderSession, SessionSearchInput, SessionSearchResult, ThreadView } from "@frizz/shared"
import { setBoard, store } from "../store.ts"
import { openOlderSession, searchSessions, setSessionSource, type OlderSessionHit } from "./sessionHistory.ts"
import { ELSEWHERE } from "./searchScopes.ts"
import { threadKey } from "./threadKey.ts"

// THE PALETTE'S OLDER SESSIONS (lib/sessionHistory.ts): every board the page holds is searched a page at a
// time, the matches merge newest first under the ids the board will hold them by, and a picked one is
// opened only once the page's board has it.

const at = (day: number) => new Date(Date.UTC(2026, 10, day)).toISOString()
const session = (id: string, day: number): OlderSession => ({ id, backend: "claude", title: `Session ${id}`, titleAuto: false, modifiedAt: at(day) })

function pagedSource(all: OlderSession[], keyOf: (slug: string) => string, reads: SessionSearchInput[]) {
  return {
    searchSessions: async (input: SessionSearchInput): Promise<SessionSearchResult> => {
      reads.push(input)
      const from = input.before ? all.findIndex((s) => s.id === input.before!.id) + 1 : 0
      const page = all.slice(from, from + input.limit)
      const more = from + input.limit < all.length
      return { sessions: page, ...(more ? { next: { at: Date.parse(page.at(-1)!.modifiedAt), id: page.at(-1)!.id } } : {}) }
    },
    openSession: async ({ id }: { id: string }) => ({ slug: keyOf(id) }),
    key: ({ id }: { id: string }) => keyOf(id),
  }
}

test("searchSessions: each board's matches merge newest first under their board ids, and read on page by page", async () => {
  const readsA: SessionSearchInput[] = []
  const readsB: SessionSearchInput[] = []
  // 40 sessions in one project, so the first read is a page and `more()` reads the rest.
  const many = Array.from({ length: 40 }, (_, i) => session(`a${String(i).padStart(2, "0")}`, 28 - (i % 28)))
    .sort((x, y) => Date.parse(y.modifiedAt) - Date.parse(x.modifiedAt))
  setSessionSource("alpha", pagedSource(many, (slug) => `alpha~${slug}`, readsA))
  setSessionSource("beta", pagedSource([session("b1", 29)], (slug) => `beta~${slug}`, readsB))
  let hits: OlderSessionHit[] = []
  let landed = 0
  const search = searchSessions(" release notes ", (h) => {
    hits = h
    landed++
  }, ["alpha", "beta", "gone"])
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(landed, 2)
  assert.equal(readsA[0]!.query, "release notes")
  assert.equal(hits[0]!.key, "beta~b1", "the newest session leads, whichever board it came from")
  assert.ok(hits.every((h, i) => i === 0 || Date.parse(hits[i - 1]!.modifiedAt) >= Date.parse(h.modifiedAt)))
  assert.equal(hits.length, 31)
  assert.equal(search.hasMore(), true)
  search.more()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(hits.length, 41)
  assert.ok(readsA[1]!.before, "the second read starts where the first stopped")
  assert.equal(readsB.length, 1, "a board with nothing left is not asked again")
  assert.equal(search.hasMore(), false)
  search.cancel()
})

test("openOlderSession: answers with the board's id once the board holds that thread", async () => {
  setSessionSource("", pagedSource([], (slug) => slug, []))
  setBoard({ threads: [], errors: [], warnings: [] } as unknown as BoardSnapshot)
  const opening = openOlderSession({ id: "s1", scope: "" })
  let done = false
  void opening.then(() => (done = true))
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(done, false, "not before the board has the thread")
  setBoard({ threads: [{ id: "s1", title: "s1", kind: "session" } as unknown as ThreadView], errors: [], warnings: [] } as unknown as BoardSnapshot)
  assert.equal(await opening, "s1")
  assert.ok(store.board)
})

// From a project's page the other open projects' sessions are found too, behind the page's own, and one is
// opened on its own project, which this page's board will never hold.
test("searchSessions: a project's page lists its own sessions before the other projects', and opens theirs there", async () => {
  const opened: Array<[string, string | undefined]> = []
  setSessionSource("", pagedSource([session("own", 1)], (slug) => slug, []))
  setSessionSource(ELSEWHERE, {
    searchSessions: async () => ({ sessions: [{ ...session("theirs", 20), project: "beta" }] }),
    openSession: async ({ id }, project) => {
      opened.push([id, project])
      return { slug: id }
    },
    key: ({ id, project }) => threadKey(project!, id),
  })
  let hits: OlderSessionHit[] = []
  searchSessions("release", (h) => (hits = h), ["", ELSEWHERE])
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(hits.map((h) => h.key), ["own", "beta~theirs"], "the page's own first, though the other is newer")
  assert.equal(await openOlderSession(hits[1]!), "beta~theirs", "without waiting on this page's board")
  assert.deepEqual(opened, [["theirs", "beta"]])
})
