import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ProjectCard } from "@frizz/shared"
import { ProjectSquare } from "../components/ProjectRail.tsx"
import {
  failedProjectIcon,
  projectIconKey,
  readProjectCountsMirror,
  readProjectsListMirror,
  rememberFailedProjectIcon,
  rememberProjectIcon,
  rememberProjectIconData,
  resetProjectIconSeenForTests,
  seenProjectIcon,
  seenProjectIconData,
  writeProjectCountsMirror,
  writeProjectsListMirror,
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

test("projectIconSeen reads legacy boolean entries and persists sized raster and vector data URLs", () => {
  withLocalStorage(
    {
      "frizz-project-icons-seen": '{"old:1":true}',
      "frizz-project-icons-seen-v2": JSON.stringify({
        "legacy:1": true,
        "legacy-pad:2": false,
      }),
    },
    (store) => {
      assert.equal(seenProjectIcon("legacy:1"), true)
      assert.equal(seenProjectIcon("legacy-pad:2"), false)
      assert.equal(store.has("frizz-project-icons-seen"), false, "retired v1 key is removed")

      const png68 = "data:image/png;base64,AAAA"
      const png23 = "data:image/png;base64,BBBB"
      rememberProjectIconData("raster:v1", 68, true, png68)
      assert.deepEqual(seenProjectIconData("raster:v1", 68), {
        fills: true,
        dataUrl: png68,
        exact: true,
      })
      assert.deepEqual(
        seenProjectIconData("raster:v1", 23),
        {
          fills: true,
          dataUrl: png68,
          exact: false,
        },
        "another size gets the cached rendition immediately while the exact size warms",
      )
      rememberProjectIconData("raster:v1", 23, true, png23)
      assert.deepEqual(seenProjectIconData("raster:v1", 23), {
        fills: true,
        dataUrl: png23,
        exact: true,
      })

      const svg = "data:image/svg+xml;base64,PHN2Zy8+"
      rememberProjectIconData("vector:v1", 68, false, svg)
      assert.deepEqual(
        seenProjectIconData("vector:v1", 23),
        {
          fills: false,
          dataUrl: svg,
          exact: true,
        },
        "a vector icon is exact at every requested size",
      )

      // Simulating a full page reload by clearing in-memory state while keeping localStorage.
      resetProjectIconSeenForTests()
      assert.deepEqual(seenProjectIconData("raster:v1", 68), {
        fills: true,
        dataUrl: png68,
        exact: true,
      })
      assert.deepEqual(seenProjectIconData("vector:v1", 102), {
        fills: false,
        dataUrl: svg,
        exact: true,
      })
    },
  )
})

test("ProjectSquare renders a cached icon immediately from its data URL with synchronous decoding", () => {
  withLocalStorage({}, () => {
    const project: ProjectCard = {
      id: "p-cached",
      slug: "cached",
      name: "Cached",
      path: "/tmp/cached",
      lastOpenedAt: "2026-11-30T00:00:00.000Z",
      stale: false,
      iconStatus: "icon",
      iconVersion: "hash1",
    }
    const key = projectIconKey(project)
    const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    rememberProjectIconData(key, 34, true, dataUrl)

    // Simulate a full page refresh: clear the in-memory cache so ProjectSquare reads from localStorage.
    resetProjectIconSeenForTests()
    const html = renderToStaticMarkup(createElement(ProjectSquare, { project, size: 34 }))
    assert.match(html, new RegExp(`src="${dataUrl.replace(/[+]/g, "\\+")}"`))
    assert.match(html, /decoding="sync"/)
    assert.match(html, /opacity-100/)
    assert.match(html, /object-cover/)
  })
})

test("ProjectSquare keeps showing the monogram while an unknown (iconless/rescanning) project probes for an icon, and remembers 404s across remounts", () => {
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
    rememberFailedProjectIcon(key)
    assert.equal(failedProjectIcon(key), true)
    const after404Html = renderToStaticMarkup(createElement(ProjectSquare, { project: unknownProject, size: 34 }))
    assert.match(after404Html, />UP</)
    assert.doesNotMatch(after404Html, /<img/, "a remounted square does not re-request an icon that already 404'd")

    rememberProjectIcon(key, false)
    assert.equal(failedProjectIcon(key), false, "recording a loaded icon clears the failed state")
  })
})

test("projectsList and projectsRailCounts mirrors survive a reload", () => {
  withLocalStorage({}, () => {
    const list: ProjectCard[] = [
      {
        id: "p-1",
        slug: "one",
        name: "One",
        path: "/tmp/one",
        lastOpenedAt: "2026-11-30T00:00:00.000Z",
        stale: false,
        iconStatus: "icon",
        iconVersion: "abc",
      },
    ]
    const counts = { "p-1": { queued: 2, running: 1, asks: 1 } }
    writeProjectsListMirror(list)
    writeProjectCountsMirror(counts)
    resetProjectIconSeenForTests()
    assert.deepEqual(readProjectsListMirror(), list)
    assert.deepEqual(readProjectCountsMirror(), counts)
  })
})
