import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { readPhoneRows, writePhoneRows } from "../lib/sidebarPresence.ts"
import { PHONE_BOARD_SKELETON_ROWS, PhoneBoardSkeleton } from "./BoardSkeleton.tsx"

// The phone board's placeholder is as long as the list the board drew last time, so an empty Queue's slow
// reload has no rows to take away for "All clear".

const draw = (rows: number | null) => renderToStaticMarkup(createElement(PhoneBoardSkeleton, { rows }))
const rowsIn = (html: string) => html.split('class="flex items-start gap-3 px-4 py-[11px]"').length - 1
const hairlinesIn = (html: string) => html.split('class="ml-[46px] h-px bg-border/70"').length - 1

test("the phone placeholder draws as many rows as the list drew last time, and a full fading screen when unknown", () => {
  const full = PHONE_BOARD_SKELETON_ROWS.length
  for (const [rows, drawn, fades] of [[null, full, true], [0, 0, false], [2, 2, false], [full, full, true], [full + 5, full, true]] as const) {
    const html = draw(rows)
    assert.match(html, /role="status" aria-label="Loading project"/, `${rows}: still one status while the board loads`)
    assert.equal(rowsIn(html), drawn, `${rows}: rows drawn`)
    assert.equal(hairlinesIn(html), Math.max(0, drawn - 1), `${rows}: a hairline between each two rows`)
    assert.equal(html.includes("mask-image"), fades, `${rows}: fades toward the bar only when the rows fill it`)
  }
})

test("a board's list length is kept per scope, and nothing is read for a scope never written", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  const stored = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) },
  })
  try {
    assert.equal(readPhoneRows("acme"), null)
    assert.equal(readPhoneRows(null), null)
    writePhoneRows("acme", 0)
    writePhoneRows("@console", 4)
    assert.equal(readPhoneRows("acme"), 0)
    assert.equal(readPhoneRows("@console"), 4)
    assert.equal(readPhoneRows("other"), null)
    stored.set("frizz-phone-rows:acme", "garbage")
    assert.equal(readPhoneRows("acme"), null, "an unreadable value draws the default rows")
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})
