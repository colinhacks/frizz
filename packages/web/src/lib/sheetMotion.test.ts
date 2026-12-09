import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { DIALOG_IN_MS, DIALOG_OUT_MS, PAGE_IN_MS, PAGE_OUT_MS, releaseDismisses, SHEET_EASE, SHEET_FADE_MS, SHEET_IN_MS, SHEET_OUT_MS, stepPages, clipFrom } from "./sheetMotion.tsx"

// The phone's sheets move on CSS (styles.css, "phone sheets") and on script (the swipe's release, the
// Settings sheet), so the one set of timings is spelled twice. This holds the two together: the drift
// lib/sheet.ts was extracted to end would otherwise come back between a stylesheet and a module.

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8")
const start = css.indexOf("/* THE PHONE SHEETS AND THE NEW-THREAD PAGE")
const block = css.slice(start, css.indexOf("/* A FOLLOW-UP QUESTION", start))

/** Each rule in the block, by its selector list, with the reduced-motion ones kept apart. */
function rules(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const match of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.set(match[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").trim(), match[2])
  return out
}

const ms = (body: string | undefined) => [...(body ?? "").matchAll(/(\d+)ms/g)].map((m) => Number(m[1]))

test("the stylesheet's phone sheets move on the module's timings and curve", () => {
  assert.ok(start > 0, "the phone sheets block is in styles.css")
  const reducedAt = block.indexOf("@media (prefers-reduced-motion: reduce)")
  const moving = rules(block.slice(0, reducedAt))
  assert.deepEqual(ms(moving.get(".phone-sheet, .phone-page")), [SHEET_OUT_MS])
  assert.deepEqual(ms(moving.get(".phone-page")), [PAGE_OUT_MS])
  assert.deepEqual(ms(moving.get('.phone-sheet[data-sheet-phase="open"], .phone-page[data-sheet-phase="open"]')), [SHEET_IN_MS])
  assert.deepEqual(ms(moving.get('.phone-page[data-sheet-phase="open"]')), [PAGE_IN_MS])
  assert.deepEqual(ms(moving.get(".phone-sheet-scrim")), [SHEET_OUT_MS])
  assert.deepEqual(ms(moving.get('.phone-sheet-scrim[data-sheet-phase="open"]')), [SHEET_IN_MS])
  assert.deepEqual(ms(moving.get(".phone-page-scrim")), [PAGE_OUT_MS])
  assert.deepEqual(ms(moving.get('.phone-page-scrim[data-sheet-phase="open"]')), [PAGE_IN_MS])
  assert.deepEqual([...block.matchAll(/cubic-bezier\([^)]*\)/g)].map((m) => m[0]), [SHEET_EASE])
  assert.deepEqual([...new Set(ms(block.slice(reducedAt)))], [SHEET_FADE_MS])
})

test("the stylesheet's dialogs move on the module's timings, quicker out than in", () => {
  const at = css.indexOf("/* DIALOGS, IN AND OUT")
  assert.ok(at > 0, "the dialogs block is in styles.css")
  const dialogs = rules(css.slice(at, css.indexOf("/* THE PHONE SHEETS AND THE NEW-THREAD PAGE", at)))
  assert.deepEqual(ms(dialogs.get(".dialog-scrim")), [DIALOG_OUT_MS])
  assert.deepEqual(ms(dialogs.get('.dialog-scrim[data-sheet-phase="open"]')), [DIALOG_IN_MS])
  assert.deepEqual(ms(dialogs.get(".dialog-panel")), [DIALOG_OUT_MS, DIALOG_OUT_MS])
  assert.deepEqual(ms(dialogs.get('.dialog-panel[data-sheet-phase="open"]')), [DIALOG_IN_MS, DIALOG_IN_MS])
  assert.deepEqual(ms(dialogs.get('.lightbox-motion[data-sheet-phase="leaving"]')), [DIALOG_OUT_MS])
  assert.ok(DIALOG_OUT_MS < DIALOG_IN_MS)
})

test("a release closes past a quarter of the way down or on a flick, and a tap is never a flick", () => {
  assert.equal(releaseDismisses(101, 400, 0), true)
  assert.equal(releaseDismisses(99, 400, 0.2), false)
  assert.equal(releaseDismisses(30, 400, 0.8), true)
  // A fast twitch inside the slop is a tap that wobbled, not a flick.
  assert.equal(releaseDismisses(4, 400, 2), false)
})

test("a page the layer has shown is a step back, cutting the trail to it, and any other is a step on", () => {
  assert.deepEqual(stepPages(["projects"], "hey-api"), { direction: "forward", trail: ["projects", "hey-api"] })
  assert.deepEqual(stepPages(["projects", "hey-api"], "projects"), { direction: "back", trail: ["projects"] })
  // The ⋯ sheet's Snooze → Custom, then straight back to the actions list.
  assert.deepEqual(stepPages(["actions", "snooze", "snooze-custom"], "actions"), { direction: "back", trail: ["actions"] })
  // An answer's steps, back one.
  assert.deepEqual(stepPages(["q1", "q2", "q3"], "q2"), { direction: "back", trail: ["q1", "q2"] })
})

const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height })

test("a layer grows out of the box it replaces where that box lies in it, and fades where the two hardly meet", () => {
  // The Goal panel above the glyph, ending at the prompt box's edge; its preview above the glyph, further in.
  assert.equal(clipFrom(box(520, 694, 300, 56), box(403, 545, 530, 205)), "149px 113px 0px 117px")
  // The same preview, with the panel flipped below the glyph: they do not meet, so it fades.
  assert.equal(clipFrom(box(520, 694, 300, 56), box(403, 790, 530, 205)), null)
  // Mostly outside the panel (40% inside) still fades rather than growing from a box it cannot show.
  assert.equal(clipFrom(box(0, 0, 100, 100), box(60, 0, 300, 300)), null)
})
