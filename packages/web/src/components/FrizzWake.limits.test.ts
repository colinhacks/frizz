import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { LIMIT_STOP_NAME, LimitWindow, boardWatchWakeMessage } from "@frizz/shared"
import { FrizzWake } from "./FrizzWake.tsx"

// A watch's hairline reads what a thread stopped on back out of the server's sentence. A plan that ended was written
// in words the hairline did not know, so it said the thread had come to rest, which is what a finished one does.
test("a watched thread stopped on any limit never reads as one that came to rest", () => {
  const nowMs = Date.UTC(2026, 11, 30, 12, 0)
  const drawn = (what: string) => renderToStaticMarkup(createElement(FrizzWake, {
    text: boardWatchWakeMessage({ id: "bdw_1", board: "acme", nowMs, changes: [{ slug: "t", title: "Send the digest once", classes: ["stuck"], questions: [], steps: [], rested: { what, at: new Date(nowMs - 60_000).toISOString() } }] }),
  })).replace(/<[^>]*>/g, "").split("Click")[0]
  const rest = drawn("rested for a reason no hairline knows")
  for (const window of LimitWindow.options) assert.notEqual(drawn(`stopped on ${LIMIT_STOP_NAME[window]}`), rest, window)
})
