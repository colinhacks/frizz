import assert from "node:assert/strict"
import { test } from "node:test"
import type { ProjectCard } from "@frizz/shared"
import { keepProjectCards, keptProjectCard, resetProjectCardsKeptForTests } from "./projectCardKept.ts"

function card(slug: string, name = slug): ProjectCard {
  return { id: `id-${slug}`, slug, name, path: `/tmp/${slug}`, lastOpenedAt: "2026-12-01T00:00:00.000Z", stale: false, iconStatus: "icon" }
}

function withStorage(fn: (store: Map<string, string>) => void, seed?: string): void {
  const store = new Map<string, string>()
  if (seed !== undefined) store.set("frizz-project-cards-v1", seed)
  const globals = globalThis as { localStorage?: unknown }
  const previous = globals.localStorage
  globals.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }
  resetProjectCardsKeptForTests()
  try {
    fn(store)
  } finally {
    globals.localStorage = previous
    resetProjectCardsKeptForTests()
  }
}

test("a reload finds the card the last list read named its project by", () => {
  withStorage(() => {
    keepProjectCards([card("app", "My app"), card("site")])
    resetProjectCardsKeptForTests() // a new page
    assert.equal(keptProjectCard("app")?.name, "My app")
    assert.equal(keptProjectCard("site")?.name, "site")
    assert.equal(keptProjectCard("gone"), undefined)
    assert.equal(keptProjectCard(null), undefined)
  })
})

test("each read replaces the last, so a removed or renamed project is not named by its old card", () => {
  withStorage(() => {
    keepProjectCards([card("app"), card("old-name")])
    keepProjectCards([card("new-name")])
    resetProjectCardsKeptForTests()
    assert.equal(keptProjectCard("app"), undefined)
    assert.equal(keptProjectCard("old-name"), undefined)
    assert.equal(keptProjectCard("new-name")?.name, "new-name")
  })
})

test("unreadable storage names nothing, and the header waits for the list as before", () => {
  withStorage(() => assert.equal(keptProjectCard("app"), undefined), "{not json")
  withStorage(() => assert.equal(keptProjectCard("app"), undefined), JSON.stringify([{ slug: "app" }, null, 3]))
})
