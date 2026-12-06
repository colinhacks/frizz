import assert from "node:assert/strict"
import test, { after, before } from "node:test"

// The composer's SKILLS TYPEAHEAD (issue #21). A draft that is exactly one `/`-led token opens a menu
// of the thread's invocable skills; these tests pin the whole keyboard contract against the real
// <Composer> in a real browser: lazy single fetch, prefix-then-substring filtering, ArrowDown/Enter
// completion, Tab completion, Escape dismissing WITHOUT blurring (and staying dismissed until the
// draft changes), and — the seam that matters most — the ⌘/Ctrl-Enter send still reaching the worker
// the moment the menu is NOT showing, exactly as before the feature existed.
//
// A BARE Enter and the SEND CHORD are two different keys here (maintainer 2026-08-26,
// `lib/composerKeyboard.ts`): ⌘/Ctrl-Enter is the app-wide send, a plain Enter is a newline, and while
// the menu is open the menu claims the unmodified Enter as its accept key.
//
// Skipped unless a Vite URL serving the fixtures is provided (same pattern as the other *.e2e.test.ts
// here): start `vite` in packages/web and set FRIZZ_SKILLS_TYPEAHEAD_E2E_URL to its origin.
const baseUrl = process.env.FRIZZ_SKILLS_TYPEAHEAD_E2E_URL

const BOX = 'textarea[data-surface="chatComposer"]'
const MENU = "[data-slash-menu]"

type Hooks = { fetches: number; submitted: string[] }
type PuppeteerModule = typeof import("puppeteer")
type Browser = Awaited<ReturnType<PuppeteerModule["launch"]>>
type Page = Awaited<ReturnType<Browser["newPage"]>>

let browser: Browser | undefined
let page: Page | undefined
let errors: string[] = []

before(async () => {
  if (!baseUrl) return
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  browser = await launchHeadless()
  page = await browser.newPage()
  page.setDefaultTimeout(60_000)
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 })
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
})

after(async () => { await browser?.close() })

const hooks = (): Promise<Hooks> => page!.evaluate(() => {
  const h = (window as unknown as { __typeahead: Hooks }).__typeahead
  return { fetches: h.fetches, submitted: h.submitted }
})
const menuRows = (): Promise<string[]> => page!.evaluate((sel) =>
  [...document.querySelectorAll(`${sel} button`)].map((row) => row.querySelector("[data-skill-name]")!.textContent!), MENU)
const menuVisible = (): Promise<boolean> => page!.evaluate((sel) => Boolean(document.querySelector(sel)), MENU)
const boxValue = (): Promise<string> => page!.$eval(BOX, (el) => (el as HTMLTextAreaElement).value)
// Accepting a suggestion restores the caret in a requestAnimationFrame — the same idiom the
// Option-Enter newline path uses, because a controlled re-render has to commit before the offset means
// anything. A human cannot type inside that ~16ms; puppeteer's `type()` dispatches CDP events with no
// frame pacing and does, which lands the first characters at the OLD offset and scrambles the draft
// ("/frizz:gh heck the PRc"). Measured at roughly one run in four, on this file's own base. So wait for
// the caret the product actually reaches rather than racing it — this asserts the post-accept state, it
// does not paper over it.
// The accept places the caret in a frame (`accept` in SlashTypeahead.tsx), but setting the value has already
// left it at the end, so the check alone passes before that frame runs and the next typed character lands
// ahead of it: one run in five typed "/frizz:gh heck the PRc" on 2026-11-30. Wait the frame out first.
const waitForCaretAtEnd = async (): Promise<unknown> => {
  await page!.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  return page!.waitForFunction((sel) => {
    const el = document.querySelector(sel) as HTMLTextAreaElement | null
    return Boolean(el) && el!.selectionStart === el!.value.length && el!.selectionEnd === el!.value.length
  }, {}, BOX)
}
// Each row's SOURCE cell, as the operator reads it: the visible label, and the cell's own box so the
// column's uniformity can be asserted rather than eyeballed. The invisible sizers under the label are
// excluded by `:not([aria-hidden])` — they exist only to reserve the width.
type SourceCell = { label: string; left: number; right: number }
const menuSources = (): Promise<Array<SourceCell | null>> => page!.evaluate((sel) =>
  [...document.querySelectorAll(`${sel} button`)].map((row) => {
    const cell = row.querySelector("span.grid > span:not([aria-hidden])")
    if (!cell) return null
    const box = cell.getBoundingClientRect()
    return { label: cell.textContent ?? "", left: Math.round(box.left), right: Math.round(box.right) }
  }), MENU)

// The app-wide send chord. Held as Meta because <Composer> accepts metaKey OR ctrlKey, and puppeteer
// sets the modifier on the CDP event regardless of the host OS.
async function pressSendChord() {
  await page!.keyboard.down("Meta")
  await page!.keyboard.press("Enter")
  await page!.keyboard.up("Meta")
}

async function open() {
  errors = []
  await page!.goto(`${baseUrl}/skills-typeahead-fixture.html`, { waitUntil: "networkidle2" })
  await page!.waitForSelector(BOX)
  await page!.click(BOX)
}

test("typing `/` opens the menu once fetched, filters as the name grows, and a space closes it", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "/")
  await page!.waitForSelector(MENU)
  assert.equal((await menuRows()).length, 7, "a bare slash offers the whole list")

  await page!.type(BOX, "fr")
  // Prefix matches lead; the namespaced `frizz:gh` is still reachable this way.
  assert.deepEqual(await menuRows(), ["/frizz-stack", "/frizz:gh"])

  await page!.type(BOX, "izz-stack now")
  assert.equal(await menuVisible(), false, "arguments have begun — the menu must be gone")
  assert.equal((await hooks()).fetches, 1, "the list is fetched exactly once")
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

// The new-thread box hands the composer a new source when its model chip moves to another agent
// (colinhacks/frizz#79). A list fetched for the first agent must not survive the switch: the next `/`
// asks the new source, once, and shows only what it answered.
test("a new suggestion source is asked again, and its list replaces the old one", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "/")
  await page!.waitForSelector(MENU)
  assert.equal((await menuRows()).length, 7)
  await page!.keyboard.press("Backspace")
  await page!.click("[data-switch-agent]")
  await page!.click(BOX)
  await page!.type(BOX, "/")
  await page!.waitForFunction((sel) => document.querySelectorAll(`${sel} button`).length === 1, {}, MENU)
  assert.deepEqual(await menuRows(), ["/codex-local"])
  await page!.keyboard.press("Backspace")
  await page!.type(BOX, "/")
  await page!.waitForSelector(MENU)
  assert.equal((await hooks()).fetches, 2, "one fetch per source, however often the menu reopens")
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

// MID-TEXT, as Notion's `/` menu and Claude Code's open (lib/slashToken.ts): a `/` after whitespace
// anywhere in the draft opens the menu on that token, and accepting replaces only the token.
test("a `/` after a space opens the menu mid-sentence, and accepting completes only that token", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "please run /fr")
  await page!.waitForSelector(MENU)
  assert.deepEqual(await menuRows(), ["/frizz-stack", "/frizz:gh"])
  await page!.keyboard.press("Enter")
  await waitForCaretAtEnd()
  assert.equal(await boxValue(), "please run /frizz-stack ")
  assert.deepEqual((await hooks()).submitted, [], "Enter completed the name; nothing was sent")
  await page!.type(BOX, "first")
  assert.equal(await boxValue(), "please run /frizz-stack first")
  assert.equal(await menuVisible(), false)
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

test("a `/` inside a word or a path opens nothing", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  for (const typed of ["see src/fr", " and/or", " /Users/fr"]) {
    await page!.type(BOX, typed)
    // Give a menu that should not open the time a real one takes (the list is local here).
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(await menuVisible(), false, `no menu after typing ${JSON.stringify(typed)}`)
  }
})

test("moving the caret back into a `/` token opens the menu there, and accepting keeps the text after it", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "run /fr then report")
  assert.equal(await menuVisible(), false)
  // Back over " then report" (12 characters): the caret sits right after `/fr`.
  for (let i = 0; i < 12; i++) await page!.keyboard.press("ArrowLeft")
  await page!.waitForSelector(MENU)
  assert.deepEqual(await menuRows(), ["/frizz-stack", "/frizz:gh"])
  await page!.keyboard.press("ArrowDown")
  await page!.keyboard.press("Tab")
  await page!.waitForFunction((sel) => (document.querySelector(sel) as HTMLTextAreaElement).value === "run /frizz:gh then report", {}, BOX)
  // The existing space is reused, and the caret lands past it, before "then".
  await page!.waitForFunction((sel, at) => (document.querySelector(sel) as HTMLTextAreaElement).selectionStart === at, {}, BOX, "run /frizz:gh ".length)
  // Escape closes the menu over THAT token, and it stays closed until the caret or the text moves on.
  for (let i = 0; i < 6; i++) await page!.keyboard.press("ArrowLeft")
  await page!.waitForSelector(MENU)
  await page!.keyboard.press("Escape")
  assert.equal(await menuVisible(), false)
  assert.equal(await page!.evaluate((sel) => document.activeElement === document.querySelector(sel), BOX), true, "Escape kept focus")
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

// Where a skill came FROM, which the harness reports and frizz normalizes to one vocabulary. The
// column has to be ONE width across every row — including the row whose source is unknown — or an
// unlabelled row's description truncates ~50px further right than its neighbours' and the list reads
// ragged. The width is reserved by invisible sizers so the browser measures it in whichever of this
// app's two fonts is set, rather than by a constant that could only be right in one.
test("each suggestion names its source, in one column that every row shares", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "/")
  await page!.waitForSelector(MENU)
  const cells = await menuSources()
  assert.deepEqual(cells.map((cell) => cell?.label), ["project", "plugin", "project", "global", "built-in", "global", ""],
    "the harness's own scopes, in frizz's vocabulary — and an empty cell where it reported none")
  const lefts = new Set(cells.map((cell) => cell!.left))
  const rights = new Set(cells.map((cell) => cell!.right))
  assert.equal(lefts.size, 1, `every source cell starts at one x: ${[...lefts].join(", ")}`)
  assert.equal(rights.size, 1, `every source cell ends at one x: ${[...rights].join(", ")}`)
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

test("ArrowDown+Enter completes the highlighted skill instead of sending, and the send still works after", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "/fr")
  await page!.waitForSelector(MENU)
  await page!.keyboard.press("ArrowDown")
  await page!.keyboard.press("Enter")
  // The exact value also proves the accept swallowed the key: no newline, no send.
  assert.equal(await boxValue(), "/frizz:gh ", "Enter with the menu open completes, with a trailing space for arguments")
  assert.deepEqual((await hooks()).submitted, [], "…and must NOT send the draft")

  await waitForCaretAtEnd()
  await page!.type(BOX, "check the PR")
  await pressSendChord()
  assert.deepEqual((await hooks()).submitted, ["/frizz:gh check the PR"], "⌘-Enter with the menu closed sends as always")
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

// On a touch screen Return is the newline (lib/composerKeyboard.ts), and the open menu still has it first.
test("a touch screen's Return accepts the open menu's row, then makes a line", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  try {
    await page!.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
    await open()
    await page!.type(BOX, "/head")
    await page!.waitForSelector(MENU)
    await page!.keyboard.press("Enter")
    assert.equal(await boxValue(), "/headless-browser ")
    await waitForCaretAtEnd()
    await page!.keyboard.press("Enter")
    assert.equal(await boxValue(), "/headless-browser \n")
    assert.deepEqual((await hooks()).submitted, [])
    assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
  } finally {
    await page!.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 })
  }
})

test("⌘-Enter overrides the open menu and sends the draft as typed", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "/fr")
  await page!.waitForSelector(MENU)
  // The menu claims only the UNMODIFIED Enter. A send chord mid-name is the operator overriding the
  // suggestion, so the draft goes out uncompleted rather than turning into `/frizz-stack`.
  await pressSendChord()
  assert.deepEqual((await hooks()).submitted, ["/fr"], "the send chord is not the menu's accept key")
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

test("Tab completes the highlighted skill", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "/head")
  await page!.waitForSelector(MENU)
  await page!.keyboard.press("Tab")
  assert.equal(await boxValue(), "/headless-browser ")
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

test("Escape dismisses without blurring and stays dismissed until the draft changes", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "/vis")
  await page!.waitForSelector(MENU)
  await page!.keyboard.press("Escape")
  assert.equal(await menuVisible(), false, "Escape closes the menu")
  const focused = await page!.evaluate((sel) => document.activeElement === document.querySelector(sel), BOX)
  assert.equal(focused, true, "…but must NOT blur the box — that is the NEXT Escape's job")
  await page!.type(BOX, "u")
  await page!.waitForSelector(MENU)
  assert.deepEqual(await menuRows(), ["/visual-review"], "typing again reopens the menu")
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

// NO PANEL IS AS WIDE AS THE BOX IT OPENS OFF (maintainer 2026-11-06). The menu took the box's exact span
// until then. It keeps the box's left edge, where its `/name` lands under the row that offered it.
test("the menu takes a share of the prompt box, from its left edge", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "/")
  await page!.waitForSelector(MENU)
  const { share, offset, boxWidth } = await page!.evaluate((menu, textarea) => {
    const panel = document.querySelector(menu)!.getBoundingClientRect()
    const box = document.querySelector(textarea)!.closest("[data-composer-box]")!.getBoundingClientRect()
    return { share: panel.width / box.width, offset: panel.left - box.left, boxWidth: box.width }
  }, MENU, BOX)
  assert.ok(share <= 0.72, `the menu takes ${share} of the ${boxWidth}px box`)
  assert.ok(Math.abs(offset) < 0.5, `it starts on the box's left edge, off by ${offset}`)
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

// FINDING A SKILL BY WHAT IT DOES, and reading all of it (a phone shows ~30 characters of a one-line
// description). Name matches still lead; skills whose description holds the query follow them. The
// highlighted row alone shows the argument hint and the whole description; the others stay one line.
test("the query also matches descriptions, after names, and the highlighted row reads in full", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "/glyph")
  await page!.waitForSelector(MENU)
  assert.deepEqual(await menuRows(), ["/visual-review"], "found by its description")
  for (let i = 0; i < "glyph".length; i++) await page!.keyboard.press("Backspace")
  // `todo` by its name, then `frizz:gh` because its description says "signed into GitHub".
  await page!.type(BOX, "to")
  await page!.waitForFunction((sel) => document.querySelectorAll(`${sel} button`).length === 2, {}, MENU)
  assert.deepEqual(await menuRows(), ["/todo", "/frizz:gh"], "a description match follows every name match")
  await page!.keyboard.press("Backspace")
  await page!.keyboard.press("Backspace")
  await page!.type(BOX, "fr")
  await page!.waitForFunction((sel) => document.querySelectorAll(`${sel} button`).length === 2, {}, MENU)
  assert.deepEqual(await menuRows(), ["/frizz-stack", "/frizz:gh"])

  const rows = (): Promise<Array<{ expanded: boolean; hint: string | null; full: string | null; height: number }>> => page!.evaluate((sel) =>
    [...document.querySelectorAll(`${sel} button`)].map((row) => ({
      expanded: row.hasAttribute("data-expanded"),
      hint: row.querySelector("[data-argument-hint]")?.textContent ?? null,
      full: row.querySelector("[data-full-description]")?.textContent ?? null,
      height: row.getBoundingClientRect().height,
    })), MENU)
  const first = await rows()
  assert.equal(first[0]!.expanded, true)
  assert.equal(first[0]!.hint, "[--projects <n>] [--creds]")
  assert.match(first[0]!.full ?? "", /works in a running Frizz\.$/, "the whole description, not a truncation")
  assert.ok(first[0]!.height > first[1]!.height * 2, "the long description wraps onto lines of its own")
  assert.deepEqual([first[1]!.expanded, first[1]!.full], [false, null])

  await page!.keyboard.press("ArrowDown")
  const second = await rows()
  assert.deepEqual(second.map((r) => r.expanded), [false, true], "the highlight carries the expansion")
  assert.equal(second[1]!.hint, null, "a skill with no hint shows none")
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

// A DESCRIPTION MATCH NEVER CLAIMS ENTER BY ITSELF (review on colinhacks/frizz#251). The query may be a
// path or a word that only appears in some description: `Check /glyph` and Enter is the box's own Enter.
// An arrow key picks the row, and then Enter completes it.
test("a description-only match is offered but not highlighted, so Enter stays the box's until an arrow picks it", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "Check /glyph")
  await page!.waitForSelector(MENU)
  assert.deepEqual(await menuRows(), ["/visual-review"])
  assert.equal(await page!.$$eval(`${MENU} [data-selected]`, (rows) => rows.length), 0, "nothing is selected")
  assert.equal(await page!.$$eval(`${MENU} [data-expanded] [data-full-description]`, (rows) => rows.length), 1, "but the match reads in full")
  await page!.keyboard.press("Enter")
  // The box's own Enter, whatever it does there (this fixture's sends), with the draft as typed.
  assert.deepEqual((await hooks()).submitted, ["Check /glyph"], "Enter reached the box with the token untouched")

  await page!.type(BOX, "Check /glyph")
  await page!.waitForSelector(MENU)
  await page!.keyboard.press("ArrowDown")
  await page!.waitForSelector(`${MENU} [data-selected]`)
  await page!.keyboard.press("Enter")
  await waitForCaretAtEnd()
  assert.equal(await boxValue(), "Check /visual-review ", "a picked description match completes")
  assert.equal((await hooks()).submitted.length, 1, "and is not sent")
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})

// THE POINTER NEVER MOVES THE LIST UNDER ITSELF (review on colinhacks/frizz#251). The highlighted row is
// taller than the rest; when the pointer moved the highlight, the row above collapsed and a different
// skill slid under a still pointer, which the click then inserted.
test("a click inserts the row the pointer rests on, after the pointer has moved onto it", {
  skip: !baseUrl,
  timeout: 150_000,
}, async () => {
  await open()
  await page!.type(BOX, "/")
  await page!.waitForSelector(MENU)
  const target = await page!.$eval(`${MENU} [data-suggest-index="2"]`, (row) => {
    const r = row.getBoundingClientRect()
    return { x: r.left + 40, y: r.top + r.height / 2, name: row.querySelector("[data-skill-name]")!.textContent }
  })
  await page!.mouse.move(target.x, target.y, { steps: 4 })
  await new Promise((resolve) => setTimeout(resolve, 200))
  await page!.mouse.click(target.x, target.y)
  await waitForCaretAtEnd()
  assert.equal(await boxValue(), `${target.name} `)
  assert.deepEqual(errors, [], `no page errors: ${errors.join(" | ")}`)
})
