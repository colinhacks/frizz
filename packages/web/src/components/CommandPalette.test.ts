import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ProjectCard, ThreadView } from "@frizz/shared"
import { threadKey } from "../lib/threadKey.ts"
import { nearListEnd, PaletteThreadBody, RowProject } from "./CommandPalette.tsx"

const source = readFileSync(new URL("./CommandPalette.tsx", import.meta.url), "utf8")

const NOW = Date.parse("2026-12-01T20:00:00Z")

function thread(overrides: Partial<ThreadView>): ThreadView {
  return {
    id: "pr-colinhacks-frizz-123-the-acp-daemon-queues-what-the-agent-says-while-a-runtime-detaches",
    kind: "session",
    title: "Review colinhacks/frizz#123: ACP daemon queues agent output",
    status: "active",
    state: "active",
    runtime: "turn-idle",
    spawnedAt: "2026-12-01T18:00:00Z",
    lastAssistantAt: "2026-12-01T19:45:00Z",
    ...overrides,
  } as ThreadView
}

test("command palette thread rows show title, status mark and age — never the raw slug", () => {
  const t = thread({})
  const html = renderToStaticMarkup(createElement(PaletteThreadBody, { t, now: NOW }))
  assert.ok(html.includes(t.title!), "renders the display title")
  assert.ok(html.includes("15m"), "renders the compact relative age")
  assert.ok(!html.includes(t.id), "never renders the raw slug visibly in the row")
  // Slugs remain searchable via cmdk's value prop.
  assert.match(source, /value=\{`\$\{displayTitle\(t\)\} \$\{t\.id\}`\}/)
})

test("spinning threads omit the rest age in the command palette", () => {
  const t = thread({ runtime: "running", needsYou: false })
  const html = renderToStaticMarkup(createElement(PaletteThreadBody, { t, now: NOW }))
  assert.ok(html.includes(t.title!))
  assert.ok(!html.includes("15m"), "running threads omit the age span")
})

// The palette reads the next page of older Done matches as its list nears the end (lib/doneHistory.ts
// searchDone), so a broad query reads only what is scrolled to and every match stays reachable.
test("the palette's list asks for more within eight rows of its end, or when it is too short to scroll", () => {
  assert.equal(nearListEnd({ scrollTop: 0, clientHeight: 400, scrollHeight: 3200 }), false, "at the top of a long list")
  assert.equal(nearListEnd({ scrollTop: 2400, clientHeight: 400, scrollHeight: 3200 }), false, "nine rows from the end")
  assert.equal(nearListEnd({ scrollTop: 2600, clientHeight: 400, scrollHeight: 3200 }), true, "within eight rows")
  assert.equal(nearListEnd({ scrollTop: 0, clientHeight: 400, scrollHeight: 300 }), true, "a list that does not fill its box")
  assert.match(source, /<Command\.List ref=\{listRef\} onScroll=\{readMoreAtEnd\}/, "the list's own scroll asks")
})

test("a result wears its project's square on the all-projects board, and none on a project's own page", () => {
  const acme = { id: "p-acme", slug: "acme", name: "Acme", iconStatus: "none" } as ProjectCard
  const draw = (id: string) => renderToStaticMarkup(createElement(RowProject, { id, bySlug: new Map([[acme.slug, acme]]) }))
  assert.match(draw(threadKey("acme", "fix-auth")), /data-palette-row-project="acme".*>A</, "the square of the project the key names")
  assert.equal(draw("fix-auth"), "", "a plain slug is the page's own project")
  // A project the list has not named yet still holds the square's place, so the ages keep one column.
  assert.match(draw(threadKey("beta", "fix-auth")), /^<span data-palette-row-project="beta"[^>]*><\/span>$/)
})
