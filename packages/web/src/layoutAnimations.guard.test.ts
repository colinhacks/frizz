import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { test } from "node:test"

// NOTHING NEW ANIMATES A SIZE.
//
// A height, a width or a grid track that eases is laid out and repainted on the main thread on every frame.
// On a slow phone that is a handful of frames: a phone sheet's height drew three to seven positions of a 320ms move
// (2026-12-23), and the transcript's folds ran well under 30fps (2026-12-10). The layout can change ONCE and the
// rest be a slide the compositor runs, and what does that is already here:
//
//   · something that opens and shuts under a row: ui/Fold
//   · a bottom sheet whose page changes: usePageCrossing's `sheet` (lib/sheetMotion)
//   · a bottom sheet whose content opens and shuts: ui/Fold inside it, and useSheetSlide
//
// So this finds every CSS transition, @keyframes and Web Animations call that names a layout property, and fails on
// one that is not listed below with what makes it affordable. infiniteAnimations.guard.test.ts holds the ones that
// never end to the stricter rule. Fixtures, mockups, kits and tests are left out, as there.

const LAYOUT = /\b(?:(?:min-|max-)?(?:width|height)|(?:min|max)(?:Width|Height)|grid-template-(?:rows|columns)|gridTemplate(?:Rows|Columns)|margin(?:-?\w+)?|padding(?:-?\w+)?)\b/

/** Where a size may animate, by file: how many places, and why it can. */
const ALLOWED: Record<string, { places: number; why: string }> = {
  "components/BootProgress.tsx": { places: 2, why: "the boot page's bar and list, with no app behind them yet" },
  "components/EdgeKnob.tsx": { places: 1, why: "an 8px dot on its own, under a desktop pointer" },
  "components/MobileBoard.tsx": { places: 4, why: "a board row arriving or leaving, and the swipe's own fill; not yet a slide" },
  "components/PhoneTabBadge.tsx": { places: 1, why: "a badge's pill, absolutely placed, a digit wider" },
  "components/UsageCard.tsx": { places: 2, why: "a quota bar's fill, and the other accounts' fold, which the desktop's popover grows with" },
  "components/ui/Dialog.tsx": { places: 1, why: "a desktop dialog gliding between sizes from its center" },
  "components/ui/SegmentedControl.tsx": { places: 1, why: "the thumb, absolutely placed, on a tap" },
  "lib/railControls.ts": { places: 1, why: "a 2px line, half a pixel wider" },
  "styles.css": { places: 4, why: "a desktop dialog's glide, a follow-up question opening and closing (not yet a Fold), and a thread's view transition" },
}

const src = import.meta.dirname
const notApp = /fixture|mockup|-kit\.|\.test\./

/** The body of the bracket that opens at `open`, brackets of its kind nested. */
function inside(text: string, open: number, pair: string): string {
  let depth = 1
  let i = open + 1
  for (; i < text.length && depth > 0; i++) depth += text[i] === pair[0] ? 1 : text[i] === pair[1] ? -1 : 0
  return text.slice(open + 1, i - 1)
}

/** What animates a layout property in one file's text. */
function layoutAnimations(file: string, raw: string): string[] {
  const text = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1")
  const found: string[] = []
  const take = (value: string) => { if (LAYOUT.test(value)) found.push(value.replace(/\s+/g, " ").trim().slice(0, 120)) }
  if (file.endsWith(".css")) {
    for (const [, value] of text.matchAll(/(?:^|[;{\s])transition(?:-property)?\s*:\s*([^;}]+)/g)) take(value)
    for (const m of text.matchAll(/@keyframes\s+[\w-]+\s*\{/g)) take(inside(text, m.index + m[0].length - 1, "{}"))
    return found
  }
  for (const [, value] of text.matchAll(/\btransition-\[([^\]]+)\]/g)) take(value)
  for (const [, value] of text.matchAll(/\btransition(?:Property)?\s*[:=]\s*["'`]([^"'`]+)["'`]/g)) take(value)
  // Its keyframes, not what they are measured from: `${rect.height}px` in a translate is a distance.
  for (const m of text.matchAll(/\.animate\(/g)) take([...inside(text, m.index + m[0].length - 1, "()").matchAll(/([\w-]+)\s*:/g)].map(([, key]) => key).join(" "))
  return found
}

test("nothing outside the list animates a layout property", () => {
  const seen = Object.fromEntries(globSync("**/*.{css,ts,tsx}", { cwd: src })
    .filter((file) => !notApp.test(basename(file)))
    .map((file) => [file, layoutAnimations(file, readFileSync(join(src, file), "utf8"))] as const)
    .filter(([, found]) => found.length > 0))
  const extra = Object.entries(seen).filter(([file, found]) => found.length > (ALLOWED[file]?.places ?? 0)).map(([file, found]) => `${file}: ${found.join(" | ")}`)
  assert.deepEqual(extra, [], "a size that animates is a layout on every frame; use ui/Fold or lib/sheetMotion's slides (see this file's header)")
  const stale = Object.entries(ALLOWED).filter(([file, { places }]) => (seen[file]?.length ?? 0) < places).map(([file]) => file)
  assert.deepEqual(stale, [], "fewer than the list allows: lower its count, so the room is not taken by a new one")
})

test("the scan catches what it is for", () => {
  // The model sheet's levels and the phone sheet's height, as they were, a stylesheet's fold, and an inline one.
  assert.equal(layoutAnimations("a.tsx", 'className={`grid transition-[grid-template-rows,opacity] ease-out`}').length, 1)
  assert.equal(layoutAnimations("a.tsx", "sheet.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 320 })").length, 1)
  assert.equal(layoutAnimations("a.tsx", 'el.style.transition = "max-height 200ms"').length, 1)
  assert.equal(layoutAnimations("a.css", ".a { transition: grid-template-rows 220ms ease, opacity 1s; } @keyframes b { to { height: 0; } }").length, 2)
  // A slide by a measured height, a line height and a comment are none of it.
  assert.deepEqual(layoutAnimations("a.tsx", "el.animate([{ translate: `0 ${box.height}px` }, { translate: '0 0' }], { duration }) // transition-[height]"), [])
  assert.deepEqual(layoutAnimations("a.css", ".a { transition: opacity 1s; height: 0; } /* transition: height 1s */"), [])
})
