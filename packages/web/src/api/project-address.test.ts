import assert from "node:assert/strict"
import { test } from "node:test"
import { RPC_CALL_HEADER, type BoardSnapshot, type ProjectCard } from "@frizz/shared"

// A PAGE WHOSE PROJECT ADDRESS DIED FINDS WHERE THE PROJECT WENT (api/project-address.ts). A rename that
// also moved the folder, a rename while the page had no socket, and a delete elsewhere each left every
// other tab and phone on an address answering 404 until 2026-11-30. The page now asks the registry, by the
// id its board carries, and follows the project, or goes to the grid when it is gone.

function card(id: string, slug: string): ProjectCard {
  return { id, slug, name: slug, path: `/code/${slug}`, stale: false } as ProjectCard
}
function board(slug: string, projectId?: string): BoardSnapshot {
  return { projectDir: `/code/${slug}`, projectName: slug, projectLabel: slug, projectSlug: slug, ...(projectId ? { projectId } : {}), threads: [], errors: [], warnings: [] }
}

test("a dead address follows its project by id, to the grid when it is gone, and stays put otherwise", async () => {
  const here = { pathname: "/project/alpha/thread/fix", search: "?artifacts=1", hash: "#m3", origin: "http://127.0.0.1:1" }
  const moves: { to: string | null; replace?: boolean }[] = []
  let answer: () => Response = () => new Response("{}", { status: 500 })
  const reads: { url: string; headers: Record<string, string>; bounded: boolean }[] = []
  let duringRead = () => {}
  const saved = {
    location: Object.getOwnPropertyDescriptor(globalThis, "location"),
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    fetch: Object.getOwnPropertyDescriptor(globalThis, "fetch"),
  }
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: here })
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { frizzNavigate: (to: string | null, options: { replace?: boolean }) => (moves.push({ to, replace: options.replace }), true) },
  })
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => {
      reads.push({ url: String(url), headers: init?.headers ?? {}, bounded: init?.signal instanceof AbortSignal })
      duringRead()
      return answer()
    },
  })
  const list = (...projects: ProjectCard[]) => () => new Response(JSON.stringify({ result: projects }), { status: 200 })
  try {
    const { store } = await import("../store.ts")
    const { followProjectAddress } = await import("./project-address.ts")
    store.board = board("alpha", "id-a")

    // Renamed with its folder (or while this page had no socket): same id, new slug. The address moves,
    // keeping the rest of the page's path, its query and its hash, and the list goes to the caller.
    answer = list(card("id-b", "beta"), card("id-a", "alpha-two"))
    let seen: ProjectCard[] | undefined
    await followProjectAddress((projects) => { seen = projects })
    assert.deepEqual(moves, [{ to: "/project/alpha-two/thread/fix?artifacts=1#m3", replace: true }])
    assert.equal(reads[0]?.url, "/_frizz/rpc/projectsList", "asked at the launching project's address, which always answers")
    assert.deepEqual(reads[0]?.headers, { [RPC_CALL_HEADER]: "1" }, "the board's word that it asked, which a LAN board needs from a read")
    assert.equal(reads[0]?.bounded, true, "a read that never answers cannot hold the check for good")
    assert.deepEqual(seen?.map((p) => p.slug), ["beta", "alpha-two"])

    // Deleted: the grid, with the server's own notice of which address went nowhere.
    moves.length = 0
    answer = list(card("id-b", "beta"))
    await followProjectAddress()
    assert.deepEqual(moves, [{ to: "/?unknown=alpha", replace: true }])

    // Still here (the drop was the network or a restart), or no answer at all: the page stays.
    moves.length = 0
    answer = list(card("id-a", "alpha"))
    await followProjectAddress()
    answer = () => new Response("Bad Gateway", { status: 502 })
    await followProjectAddress()
    answer = () => { throw new TypeError("fetch failed") }
    await followProjectAddress()
    assert.deepEqual(moves, [])

    // Another project now holds the old slug: the id says it is not this page's, so the page follows its own.
    answer = list(card("id-c", "alpha"), card("id-a", "alpha-two"))
    await followProjectAddress()
    assert.deepEqual(moves, [{ to: "/project/alpha-two/thread/fix?artifacts=1#m3", replace: true }])

    // The page moved on while the list was read: whatever it is on now is not this check's to move.
    moves.length = 0
    answer = list(card("id-a", "alpha-two"))
    duringRead = () => { here.pathname = "/project/beta" }
    await followProjectAddress()
    assert.deepEqual(moves, [])
    duringRead = () => {}

    // A board from a server too old to carry the id: looked up by slug, and a missing slug reads as gone.
    here.pathname = "/project/alpha"
    store.board = board("alpha")
    answer = list(card("id-a", "alpha"))
    await followProjectAddress()
    assert.deepEqual(moves, [])
    answer = list(card("id-a", "alpha-two"))
    await followProjectAddress()
    assert.deepEqual(moves, [{ to: "/?unknown=alpha", replace: true }])

    // Off a project's page there is no address to lose: nothing is read.
    moves.length = 0
    reads.length = 0
    for (const pathname of ["/", "/console", "/thread/fix"]) {
      here.pathname = pathname
      await followProjectAddress()
    }
    assert.deepEqual(reads, [])
    assert.deepEqual(moves, [])
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
