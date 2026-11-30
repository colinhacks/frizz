import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ProjectCard } from "@frizz/shared"
import { ProjectSquare, projectIconSrc } from "../components/ProjectRail.tsx"
import {
  failedUnknownProjectIcon,
  holdsProjectIconCopy,
  projectIconKey,
  projectIconStandIn,
  rememberDrawnProjectIcon,
  rememberFailedUnknownProjectIcon,
  rememberProjectIcon,
  resetProjectIconSeenForTests,
  seenProjectIcon,
} from "./projectIconSeen.ts"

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

test("projectIconSeen reads v2 entries, drops v1, and does not adopt stale entries across iconVersion changes", () => {
  withLocalStorage(
    {
      "frizz-project-icons-seen": '{"old:1":true}',
      "frizz-project-icons-seen-v2": JSON.stringify({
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
    },
  )
})

test("ProjectSquare renders a seen icon with synchronous decoding and opacity-100 on mount", () => {
  withLocalStorage({}, () => {
    const project: ProjectCard = {
      id: "p-seen",
      slug: "seen",
      name: "Seen",
      path: "/tmp/seen",
      lastOpenedAt: "2026-11-30T00:00:00.000Z",
      stale: false,
      iconStatus: "icon",
      iconVersion: "hash1",
    }
    const key = projectIconKey(project)
    rememberProjectIcon(key, true)

    // Simulate a reload: clear in-memory state so ProjectSquare reads from localStorage.
    resetProjectIconSeenForTests()
    const html = renderToStaticMarkup(createElement(ProjectSquare, { project, size: 34 }))
    assert.match(html, /decoding="sync"/)
    assert.match(html, /opacity-100/)
    assert.match(html, /object-cover/)
  })
})

test("ProjectSquare keeps showing the monogram while an unknown (iconless/rescanning) project probes, and limits session failure memory to unknown status", () => {
  withLocalStorage({}, () => {
    const unknownProject: ProjectCard = {
      id: "p-unknown",
      slug: "unknown-proj",
      name: "Unknown Project",
      path: "/tmp/unknown",
      lastOpenedAt: "2026-11-30T00:00:00.000Z",
      stale: false,
      iconStatus: "unknown",
      iconVersion: "2026-11-30T00:00:00.000Z",
    }
    const probingHtml = renderToStaticMarkup(createElement(ProjectSquare, { project: unknownProject, size: 34 }))
    assert.match(probingHtml, />UP</, "monogram remains visible while probing an unknown iconStatus")
    assert.match(probingHtml, /<img/, "the probe img still renders so the server runs its lazy scan")

    const key = projectIconKey(unknownProject)
    rememberFailedUnknownProjectIcon(key)
    assert.equal(failedUnknownProjectIcon(key), true)
    const after404Html = renderToStaticMarkup(createElement(ProjectSquare, { project: unknownProject, size: 34 }))
    assert.match(after404Html, />UP</)
    assert.doesNotMatch(after404Html, /<img/, "a remounted unknown square does not re-probe the same scan timestamp")

    const knownIconProject: ProjectCard = {
      ...unknownProject,
      iconStatus: "icon",
    }
    const knownIconHtml = renderToStaticMarkup(createElement(ProjectSquare, { project: knownIconProject, size: 34 }))
    assert.match(knownIconHtml, /<img/, "a project with iconStatus: 'icon' is not suppressed by unknown-probe failure memory")

    rememberProjectIcon(key, false)
    assert.equal(failedUnknownProjectIcon(key), false, "recording a loaded icon clears the failed state")
  })
})

test("a held copy stands in for a size the page has not drawn: the smallest at least that size, else the largest", () => {
  withLocalStorage({}, () => {
    assert.equal(projectIconStandIn("p:h1", 48), undefined, "nothing held, no stand-in")
    rememberDrawnProjectIcon("p:h1", "/icon?s=35", 35)
    assert.deepEqual(projectIconStandIn("p:h1", 48), { src: "/icon?s=35", px: 35 }, "only a smaller copy: it stands in")
    rememberDrawnProjectIcon("p:h1", "/icon?s=240", 240)
    rememberDrawnProjectIcon("p:h1", "/icon?s=102", 102)
    assert.deepEqual(projectIconStandIn("p:h1", 48), { src: "/icon?s=102", px: 102 }, "the smallest copy that scales down")
    assert.deepEqual(projectIconStandIn("p:h1", 300), { src: "/icon?s=240", px: 240 }, "past every copy, the largest")
    assert.equal(projectIconStandIn("p:h2", 48), undefined, "another iconVersion is another picture")
    assert.equal(holdsProjectIconCopy("p:h1", "/icon?s=102"), true)
  })
})

test("ProjectSquare draws the copy another surface already holds, and its own once that is held", () => {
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
    // The phone's Projects tab drew its 34px rows; a 16px Working row mounts afterwards.
    const rows = projectIconSrc(project, 34)
    rememberDrawnProjectIcon(key, rows, 34)
    const attr = (src: string) => src.replaceAll("&", "&amp;")
    assert.ok(renderToStaticMarkup(createElement(ProjectSquare, { project, size: 16 })).includes(`src="${attr(rows)}"`))
    const own = projectIconSrc(project, 16)
    rememberDrawnProjectIcon(key, own, 16)
    assert.ok(renderToStaticMarkup(createElement(ProjectSquare, { project, size: 16 })).includes(`src="${attr(own)}"`))
    // A different iconVersion never borrows the old picture.
    const replaced = { ...project, iconVersion: "hash2" }
    assert.ok(renderToStaticMarkup(createElement(ProjectSquare, { project: replaced, size: 16 })).includes(`src="${attr(projectIconSrc(replaced, 16))}"`))
  })
})
