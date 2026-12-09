import assert from "node:assert/strict"
import test from "node:test"
import { composerRail, GOAL_GLYPH, markGlyph, MIC_GLYPH, PAPERCLIP_GLYPH, PLUG_GLYPH, PLUG_MARK, PROMPT_BOX_CORNER, PROMPT_FOOTER_ROW, PROMPT_ROW_INSET, RAIL_MARK_SQUARE, SEND_SPLIT_LABEL_WIDTH, sendSplitWidth } from "./iconRhythm.ts"

// Measured with scripts/ink-gaps.mjs (the table's comment in iconRhythm.ts).
test("without a microphone the rail keeps its measured offsets", () => {
  assert.deepEqual(composerRail({}), { right: { send: 7, paperclip: 39 }, reserve: 71 })
  assert.deepEqual(composerRail({ lead: true }), { right: { send: 7, paperclip: 39, lead: 64 }, reserve: 96 })
})

// The maintainer, 2026-11-07, of the model chip in the box's corner: "The buttons, the radius of the prompt box,
// and the model selector button don't even slot together in a good way." Each control on the bottom row is the
// chip's height and corner, on one inset from the box's edges, and the box's corner is the control's plus that
// inset, so the two arcs share a centre.
test("the prompt box's bottom row sits in its corners: one height, one inset, arcs that share a centre", () => {
  const px = (classes: string, utility: string) => Number(new RegExp(`(?:^| )${utility}\\[([\\d.]+)px\\]`).exec(classes)![1])
  const BORDER = 1
  const CONTROL = 24 // h-6
  const CONTROL_CORNER = 6 // rounded-md
  assert.match(RAIL_MARK_SQUARE, /(?:^| )h-6 w-6 rounded-md(?: |$)/)
  assert.equal(px(PROMPT_BOX_CORNER, "rounded-"), CONTROL_CORNER + PROMPT_ROW_INSET + BORDER, "the box's corner is the control's plus the inset")
  assert.equal(px(PROMPT_FOOTER_ROW, "pb-"), PROMPT_ROW_INSET, "the chip's inset from the bottom")
  assert.equal(px(PROMPT_FOOTER_ROW, "pl-"), PROMPT_ROW_INSET, "the chip's inset from the left, the same")
  assert.equal(px(PROMPT_FOOTER_ROW, "min-h-"), CONTROL + PROMPT_ROW_INSET, "the row holds a 24px control above its inset")
  assert.equal(composerRail({}).right.send, PROMPT_ROW_INSET, "Send's inset from the right, the same")
})

// Painted px = strokeWidth x (rendered px per viewBox unit). A viewBox or size change that leaves the raw
// `strokeWidth` alone still changes what the eye reads, so the painted width is what is pinned.
const painted = (glyph: { size: number; strokeWidth: number; viewBox?: string }) =>
  glyph.strokeWidth * (glyph.size / (glyph.viewBox ? Number(glyph.viewBox.split(" ")[2]) : 24))

test("every bare mark in the prompt box paints one pen", () => {
  const row14 = 2 * (14 / 24)
  for (const glyph of [PAPERCLIP_GLYPH, GOAL_GLYPH, MIC_GLYPH, PLUG_GLYPH]) {
    assert.ok(Math.abs(painted(glyph) - row14) < 1e-9, `${JSON.stringify(glyph)} paints ${painted(glyph)}`)
  }
})

// The plug beside the model chip is the rail's square (maintainer 2026-11-11: "These icon buttons are the only ones
// that are not square on the entire website"), and its target reaches a little past it.
test("the agent's mark is the rail's square, with a target a little wider than its fill", () => {
  const px = (classes: string, utility: string) => Number(new RegExp(`(?:^| )${utility}\\[([\\d.]+)px\\]`).exec(classes)![1])
  assert.ok(` ${PLUG_MARK} `.includes(` ${RAIL_MARK_SQUARE} `), "the plug draws the rail's square")
  const reach = px(PLUG_MARK, "before:-inset-x-")
  assert.ok(reach > 0 && reach <= 4, `the plug's target reaches ${reach}px past its square`)
})

test("a scaled glyph keeps an even box and its ink centred in it", () => {
  const glyph = markGlyph(12.5)
  assert.equal(glyph.size % 2, 0, "an even box centres on a whole pixel in the 24px square")
  const [x, y, w, h] = glyph.viewBox.split(" ").map(Number)
  assert.equal(x, y)
  assert.equal(w, h)
  assert.ok(Math.abs(x! + w! / 2 - 12) < 1e-9, "the 24-unit grid's centre stays the box's centre")
  assert.ok(Math.abs((24 * glyph.size) / w! - 12.5) < 1e-9, "the 24-unit grid draws at the asked scale")
})

test("the microphone sits beside send and the marks to its left close up behind it", () => {
  const plain = composerRail({ mic: true })
  assert.ok(plain.right.mic! > 8 && plain.right.paperclip! > plain.right.mic!)
  const all = composerRail({ mic: true, lead: true })
  const order = (["send", "mic", "paperclip", "lead"] as const).map((m) => all.right[m]!)
  assert.deepEqual([...order].sort((a, b) => a - b), order, "right to left: send, mic, paperclip, lead")
  assert.equal(all.reserve, all.right.lead! + 24 + 8)
})

// The thread composer's Send is the split button (word, hairline, caret). It is wider than the square
// and nothing else about the rail changes: the same gaps, measured from its left edge instead. The word
// is the ticked way of sending and each word has its own measured width, so the marks follow the word.
test("a wider Send moves every mark to its left by exactly the extra width, on whole pixels", () => {
  assert.equal(sendSplitWidth("steer"), 71.5)
  assert.equal(sendSplitWidth("queue"), 77.5)
  for (const mode of ["steer", "queue"] as const) {
    assert.ok(Number.isInteger(SEND_SPLIT_LABEL_WIDTH[mode] * 2), `${mode}: the hairline lands on a device pixel of a 2x screen`)
    const extra = Math.ceil(sendSplitWidth(mode)) - 24
    for (const present of [{}, { lead: true }, { mic: true, lead: true }]) {
      const square = composerRail(present)
      const split = composerRail({ ...present, sendWidth: sendSplitWidth(mode) })
      assert.equal(split.right.send, square.right.send, "Send keeps its inset from the box's right edge")
      for (const mark of ["mic", "paperclip", "lead"] as const) {
        if (square.right[mark] === undefined) continue
        assert.equal(split.right[mark], square.right[mark]! + extra, `${mode} ${mark}`)
        assert.ok(Number.isInteger(split.right[mark]), `${mode}: ${mark} sits on a whole pixel`)
      }
      assert.equal(split.reserve, square.reserve + extra)
    }
  }
})
