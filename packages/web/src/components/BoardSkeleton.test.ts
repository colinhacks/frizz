import assert from "node:assert/strict"
import { test } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { readPhoneRows, writePhoneRows } from "../lib/sidebarPresence.ts"
import { PHONE_BOARD_SKELETON_ROWS, PhoneBoardSkeleton } from "./BoardSkeleton.tsx"
import { queueKnownEmptyBeforeBoard } from "./MobileBoard.tsx"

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

test("a list's length is kept per scope and list, and nothing is read for one never written", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  const stored = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) },
  })
  try {
    assert.equal(readPhoneRows("acme", "queue"), null)
    assert.equal(readPhoneRows(null, "queue"), null)
    writePhoneRows("acme", "queue", 0)
    writePhoneRows("acme", "running", 2)
    writePhoneRows("@console", "queue", 4)
    assert.equal(readPhoneRows("acme", "queue"), 0)
    assert.equal(readPhoneRows("acme", "running"), 2)
    assert.equal(readPhoneRows("@console", "queue"), 4)
    assert.equal(readPhoneRows("acme", "done"), null, "a list never drawn")
    assert.equal(readPhoneRows("other", "queue"), null, "a board never drawn")
    stored.set("frizz-phone-rows:acme:queue", "garbage")
    assert.equal(readPhoneRows("acme", "queue"), null, "an unreadable value draws the default rows")
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})

test("a Queue draws empty before its board only when the counts and its remembered length both say so", () => {
  assert.equal(queueKnownEmptyBeforeBoard(0, 0), true, "nothing queued, and nothing drawn last time")
  assert.equal(queueKnownEmptyBeforeBoard(0, null), true, "nothing queued, in a browser that has not drawn this Queue")
  // The counts leave out a pinned thread at rest; the remembered length has the open shelf's rows.
  assert.equal(queueKnownEmptyBeforeBoard(0, 1), false, "a shelf drawn last time keeps the placeholder")
  assert.equal(queueKnownEmptyBeforeBoard(2, 0), false, "something queued")
  assert.equal(queueKnownEmptyBeforeBoard(undefined, 0), false, "counts not read yet")
})
