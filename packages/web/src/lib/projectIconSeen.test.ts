import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ProjectCard } from "@frizz/shared"
import { ProjectSquare, projectIconSrc } from "../components/ProjectRail.tsx"
import {
  captureProjectIcon,
  etagIconHash,
  forgetProjectIcons,
  holdProjectIconData,
  holdsProjectIconCopy,
  projectIconKey,
  projectIconStandIn,
  pruneProjectIcons,
  rememberProjectIcon,
  resetProjectIconSeenForTests,
  seenProjectIcon,
  storedProjectIcon,
} from "./projectIconSeen.ts"

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const HASH = "0123456789abcdef"

function card(id: string, iconVersion: string | undefined, iconStatus: ProjectCard["iconStatus"] = "icon"): ProjectCard {
  return { id, slug: id, name: id, path: `/tmp/${id}`, lastOpenedAt: "2026-11-30T00:00:00.000Z", stale: false, iconStatus, iconVersion }
}

/** A localStorage, and a fetch that answers every icon request with `answer`. Both are put back after. */
async function withBrowser(
  answer: (url: string) => { body: Uint8Array | string; type?: string; etag?: string; status?: number },
  fn: (store: Map<string, string>, requests: { url: string; cache?: RequestCache }[]) => Promise<void> | void,
  options: { quota?: number } = {},
): Promise<void> {
  const store = new Map<string, string>()
  const requests: { url: string; cache?: RequestCache }[] = []
  const globals = globalThis as { localStorage?: unknown; fetch?: unknown }
  const previous = { localStorage: globals.localStorage, fetch: globals.fetch }
  globals.localStorage = {
    get length() { return store.size },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      const used = [...store].reduce((sum, [key, value]) => sum + (key === k ? 0 : value.length), 0)
      if (options.quota !== undefined && used + v.length > options.quota) throw new DOMException("full", "QuotaExceededError")
      store.set(k, v)
    },
    removeItem: (k: string) => void store.delete(k),
  }
  globals.fetch = async (url: string, init?: RequestInit) => {
    requests.push({ url, cache: init?.cache })
    const { body, type = "image/png", etag, status = 200 } = answer(url)
    return new Response(status === 200 ? (body as BodyInit) : null, { status, headers: { "content-type": type, ...(etag ? { etag } : {}) } })
  }
  resetProjectIconSeenForTests()
  try {
    await fn(store, requests)
  } finally {
    resetProjectIconSeenForTests()
    globals.localStorage = previous.localStorage
    globals.fetch = previous.fetch
  }
}

test("the ETag's hash is read in the server's forms and behind the relay's key tag", () => {
  assert.equal(etagIconHash(`W/"${HASH}"`), HASH)
  assert.equal(etagIconHash(`W/"${HASH}-68.v1"`), HASH)
  assert.equal(etagIconHash(`W/"ADA0000000000000.${HASH}-68.v1"`), HASH)
  assert.equal(etagIconHash(`"${HASH}"`), HASH)
  assert.equal(etagIconHash(`W/"2026-11-30T00:00:00.000Z"`), undefined)
  assert.equal(etagIconHash(null), undefined)
})

test("a picture is kept only when its answer names the card's version, and survives a reload", async () => {
  await withBrowser((url) => ({ body: PNG, etag: url.includes("&s=68") ? `W/"${HASH}-68.v1"` : `W/"ffffffffffffffff-34.v1"` }), async (store, requests) => {
    const project = card("p", HASH)
    await captureProjectIcon(project, 68, "/_frizz/project-icon?id=p&v=x&s=68")
    assert.equal(requests[0]!.cache, "force-cache", "read back out of the HTTP cache, not fetched again")
    const kept = storedProjectIcon(projectIconKey(project), 68)
    assert.match(kept ?? "", /^data:image\/png;base64,/)
    // A rendition whose answer names another hash is not this version's picture.
    await captureProjectIcon(project, 34, "/_frizz/project-icon?id=p&v=x&s=34")
    assert.equal(storedProjectIcon(projectIconKey(project), 34), undefined)
    // Nothing is kept for another size, and nothing under another version of the same project.
    assert.equal(storedProjectIcon(projectIconKey(card("p", "1111111111111111")), 68), undefined)
    resetProjectIconSeenForTests()
    assert.equal(storedProjectIcon(projectIconKey(project), 68), kept, "read back from storage after a reload")
    assert.equal([...store.keys()].filter((k) => k.startsWith("frizz-project-icon:")).length, 1)
  })
})

test("a card whose version is no hash, an answer that is no image, and an oversized picture keep nothing", async () => {
  await withBrowser((url) => (url.includes("html") ? { body: "<b>x</b>", type: "text/html", etag: `W/"${HASH}"` } : url.includes("big") ? { body: new Uint8Array(60_000), etag: `W/"${HASH}"` } : { body: PNG, etag: `W/"${HASH}"` }), async (store) => {
    await captureProjectIcon(card("unscanned", "2026-11-30T00:00:00.000Z", "unknown"), 68, "/icon")
    await captureProjectIcon(card("never", undefined, "unknown"), 68, "/icon")
    await captureProjectIcon(card("html", HASH), 68, "/icon?html")
    await captureProjectIcon(card("big", HASH), 68, "/icon?big")
    assert.equal(store.size, 0)
  })
})

test("an SVG is kept once and drawn at every size", async () => {
  await withBrowser(() => ({ body: "<svg xmlns='http://www.w3.org/2000/svg'/>", type: "image/svg+xml", etag: `W/"${HASH}"` }), async () => {
    const key = projectIconKey(card("v", HASH))
    await captureProjectIcon(card("v", HASH), 68, "/icon?s=68")
    assert.match(storedProjectIcon(key, 23) ?? "", /^data:image\/svg\+xml;base64,/)
    assert.equal(storedProjectIcon(key, 23), storedProjectIcon(key, 102))
  })
})

test("the project list prunes what no card wears, and signing out forgets every picture", async () => {
  await withBrowser(() => ({ body: PNG, etag: `W/"${HASH}"` }), async (store) => {
    for (const id of ["kept", "replaced", "gone", "lost"]) await captureProjectIcon(card(id, HASH), 68, `/icon?${id}`)
    store.set("frizz:theme", "dark")
    pruneProjectIcons([card("kept", HASH), card("replaced", "fedcba9876543210"), card("lost", HASH, "unknown")])
    const left = () => [...store.keys()].filter((k) => k.startsWith("frizz-project-icon:"))
    assert.deepEqual(left(), [`frizz-project-icon:kept:${HASH}@68`])
    assert.equal(storedProjectIcon(projectIconKey(card("replaced", HASH)), 68), undefined)
    forgetProjectIcons()
    assert.deepEqual(left(), [])
    assert.equal(store.get("frizz:theme"), "dark", "only the kept pictures go")
  })
})

test("the total is capped, oldest out first, and a full origin keeps nothing without throwing", async (t) => {
  let now = 1_000
  t.mock.method(Date, "now", () => now++)
  // ~53K characters each, so nine cannot all fit under the 512K cap.
  const big = new Uint8Array(40_000).fill(7)
  await withBrowser(() => ({ body: big, etag: `W/"${HASH}"` }), async (store) => {
    for (let i = 0; i < 12; i++) await captureProjectIcon(card(`p${i}`, HASH), 68, `/icon?${i}`)
    const kept = [...store.keys()].filter((k) => k.startsWith("frizz-project-icon:"))
    assert.ok(kept.length < 12 && kept.length >= 9, `${kept.length} kept`)
    assert.ok(!kept.includes(`frizz-project-icon:p0:${HASH}@68`), "the oldest went first")
    assert.ok(kept.includes(`frizz-project-icon:p11:${HASH}@68`), "the newest stays")
  })
  await withBrowser(() => ({ body: PNG, etag: `W/"${HASH}"` }), async (store) => {
    store.set("frizz-prefs", "x".repeat(100))
    await captureProjectIcon(card("p", HASH), 68, "/icon")
    assert.equal(storedProjectIcon(projectIconKey(card("p", HASH)), 68), undefined)
    assert.equal(store.size, 1)
  }, { quota: 120 })
})

test("a square drawn before is drawn from its kept picture in the first frame, synchronously", async () => {
  await withBrowser(() => ({ body: PNG, etag: `W/"${HASH}"` }), async () => {
    const project = card("p-cached", HASH)
    await captureProjectIcon(project, 34, "/icon")
    rememberProjectIcon(projectIconKey(project), true)
    resetProjectIconSeenForTests()
    const html = renderToStaticMarkup(createElement(ProjectSquare, { project, size: 34 }))
    assert.match(html, /src="data:image\/png;base64,/)
    assert.match(html, /decoding="sync"/)
    assert.match(html, /opacity-100/)
    assert.match(html, /object-cover/)
    // Kept bytes and no remembered fit: the network's copy, faded in, so it cannot land in the wrong shape.
    resetProjectIconSeenForTests()
    localStorage.removeItem("frizz-project-icons-seen-v3")
    const unseen = renderToStaticMarkup(createElement(ProjectSquare, { project, size: 34 }))
    assert.match(unseen, /src="\/_frizz\/project-icon\?id=p-cached/)
    assert.match(unseen, /opacity-0/)
  })
})

test("a square whose project may have no icon shows its monogram while the request that scans it is out", () => {
  const html = renderToStaticMarkup(createElement(ProjectSquare, { project: card("p-unknown", "2026-11-30T00:00:00.000Z", "unknown"), size: 34 }))
  assert.match(html, />PU</, "the monogram")
  assert.match(html, /<img[^>]*src="\/_frizz\/project-icon\?id=p-unknown/, "and the request that runs the scan")
})

function withLocalStorage(initial: Record<string, string>, fn: (store: Map<string, string>) => void): void {
  const store = new Map(Object.entries(initial))
  const prev = (globalThis as { localStorage?: Storage }).localStorage
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }
  resetProjectIconSeenForTests()
  try {
    fn(store)
  } finally {
    resetProjectIconSeenForTests()
    if (prev === undefined) delete (globalThis as { localStorage?: Storage }).localStorage
    else (globalThis as { localStorage?: Storage }).localStorage = prev
  }
}

test("projectIconSeen reads v3 entries, drops v1 and v2, and does not adopt stale entries across iconVersion changes", () => {
  withLocalStorage(
    {
      "frizz-project-icons-seen": '{"old:1":true}',
      "frizz-project-icons-seen-v2": '{"old:2":false}',
      "frizz-project-icons-seen-v3": JSON.stringify({
        "p:": true,
        "p:h1": true,
      }),
    },
    (store) => {
      rememberProjectIcon("p:", true)
      rememberProjectIcon("p:h1", true)
      assert.equal(seenProjectIcon("p:h1"), true)
      assert.equal(seenProjectIcon("p:h2"), undefined, "a new iconVersion never adopts an older or unversioned entry")
      assert.equal(store.has("frizz-project-icons-seen"), false, "retired v1 key is removed")
      assert.equal(store.has("frizz-project-icons-seen-v2"), false, "retired v2 key is removed")
    },
  )
})

test("a held copy stands in for a size the page has not drawn: the smallest at least that size, else the largest", () => {
  withLocalStorage({}, () => {
    assert.equal(projectIconStandIn("p:h1", 48), undefined, "nothing held, no stand-in")
    holdProjectIconData("p:h1", "/icon?s=35", 35, "data:35")
    assert.deepEqual(projectIconStandIn("p:h1", 48), { src: "/icon?s=35", px: 35, data: "data:35" }, "only a smaller copy: it stands in")
    holdProjectIconData("p:h1", "/icon?s=240", 240, "data:240")
    holdProjectIconData("p:h1", "/icon?s=102", 102, "data:102")
    assert.deepEqual(projectIconStandIn("p:h1", 48), { src: "/icon?s=102", px: 102, data: "data:102" }, "the smallest copy that scales down")
    assert.deepEqual(projectIconStandIn("p:h1", 300), { src: "/icon?s=240", px: 240, data: "data:240" }, "past every copy, the largest")
    assert.equal(projectIconStandIn("p:h2", 48), undefined, "another iconVersion is another picture")
    assert.equal(holdsProjectIconCopy("p:h1", "/icon?s=102"), true)
  })
})

test("ProjectSquare draws the network URL the first time, then the bytes the page holds, never a URL WebKit would revalidate", () => {
  withLocalStorage({}, () => {
    const project: ProjectCard = {
      id: "p-held",
      slug: "held",
      name: "Held",
      path: "/tmp/held",
      lastOpenedAt: "2026-11-30T00:00:00.000Z",
      stale: false,
      iconStatus: "icon",
      iconVersion: "hash1",
    }
    const key = projectIconKey(project)
    rememberProjectIcon(key, true)
    const own = projectIconSrc(project, 16)
    const attr = (src: string) => src.replaceAll("&", "&amp;")
    const draws = (p: ProjectCard, src: string) => renderToStaticMarkup(createElement(ProjectSquare, { project: p, size: 16 })).includes(`src="${attr(src)}"`)
    assert.ok(draws(project, own), "nothing held: the square loads its own copy from the network")
    // The phone's Projects tab drew its 34px rows; a 16px Working row mounts afterwards.
    holdProjectIconData(key, projectIconSrc(project, 34), 34, "data:image/png;base64,rows")
    assert.ok(draws(project, "data:image/png;base64,rows"), "another surface's copy stands in")
    holdProjectIconData(key, own, 16, "data:image/png;base64,own")
    assert.ok(draws(project, "data:image/png;base64,own"), "its own copy once held")
    // A different iconVersion never borrows the old picture.
    const replaced = { ...project, iconVersion: "hash2" }
    assert.ok(draws(replaced, projectIconSrc(replaced, 16)))
  })
})

test("held copies are capped, oldest out first", () => {
  withLocalStorage({}, () => {
    for (let i = 0; i < 401; i++) holdProjectIconData(`p${i}:h`, `/icon?id=p${i}`, 16, `data:${i}`)
    assert.equal(holdsProjectIconCopy("p0:h", "/icon?id=p0"), false, "the oldest is evicted")
    assert.equal(projectIconStandIn("p0:h", 16), undefined)
    assert.equal(holdsProjectIconCopy("p400:h", "/icon?id=p400"), true)
  })
})

test("a picture this device kept is drawn ahead of a copy the page holds at another size", async () => {
  await withBrowser(() => ({ body: PNG, etag: `W/"${HASH}"` }), async () => {
    const project = card("p-both", HASH)
    const key = projectIconKey(project)
    await captureProjectIcon(project, 34, "/icon")
    rememberProjectIcon(key, true)
    holdProjectIconData(key, projectIconSrc(project, 68), 68, "data:image/png;base64,AAAA")
    assert.match(renderToStaticMarkup(createElement(ProjectSquare, { project, size: 34 })), /src="data:image\/png;base64,iVBOR/)
    // A size this device never kept takes the page's held copy, as before.
    assert.match(renderToStaticMarkup(createElement(ProjectSquare, { project, size: 16 })), /src="data:image\/png;base64,AAAA"/)
  })
})
