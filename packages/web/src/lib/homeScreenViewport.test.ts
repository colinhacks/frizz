import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"

// index.html's own script, run as the page runs it: what it does to the viewport tag of a page opened from a
// phone's Home Screen, as the phone turns.
const html = readFileSync(fileURLToPath(new URL("../../index.html", import.meta.url)), "utf8")
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!).find((text) => text.includes("viewport-fit"))!
const plain = /<meta name="viewport" content="([^"]+)"/.exec(html)![1]!

function open({ standalone, portrait }: { standalone?: boolean; portrait: boolean }) {
  const viewport = { content: plain }
  const upright = { matches: portrait, turned: () => {}, addEventListener: (_: string, fit: () => void) => { upright.turned = fit } }
  new Function("navigator", "document", "matchMedia", script)({ standalone }, { querySelector: () => viewport }, () => upright)
  return { viewport, turn: (to: boolean) => { upright.matches = to; upright.turned() } }
}

test("only a page opened from the Home Screen and held upright asks for the whole screen", () => {
  assert.equal(open({ portrait: true }).viewport.content, plain, "a browser tab keeps its tag")
  const { viewport, turn } = open({ standalone: true, portrait: true })
  assert.equal(viewport.content, `${plain}, viewport-fit=cover`)
  turn(false)
  assert.equal(viewport.content, plain)
  turn(true)
  assert.equal(viewport.content, `${plain}, viewport-fit=cover`)
})

test("a turn leaves the words another writer keeps in the tag", () => {
  // As a linked page does while it is open (PageFeedbackPage.tsx useSteadyZoom).
  const { viewport, turn } = open({ standalone: true, portrait: true })
  viewport.content += ", maximum-scale=1"
  turn(false)
  assert.equal(viewport.content, `${plain}, maximum-scale=1`)
  viewport.content = viewport.content.replace(", maximum-scale=1", "")
  assert.equal(viewport.content, plain, "closed sideways, the page is not left under the camera")
})
