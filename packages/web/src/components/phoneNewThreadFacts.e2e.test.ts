import assert from "node:assert/strict"
import test from "node:test"

// THE PHONE'S NEW-THREAD PAGE SAYS WHAT THE DESKTOP BOX SAYS: the mode a new Claude thread starts in, read-only,
// beside the Claude heading in the model sheet (MobileModelSheet GroupMarks), as the desktop joins its selector to
// the model chip. It sat under the project's name in the header until 2026-12-13, where it took half the header's
// height from the project picker. Which element a touch lands on, and whether the tool row holds one line at 375px
// with every chip in it, are layout, which only a real browser computes.
//
// Drives dispatch-composer-profile-fixture with `?phone`. Skipped unless FRIZZ_PHONE_NEW_THREAD_FACTS_E2E_URL names
// a vite serving the fixtures (scripts/e2e-web.mjs sets it):
//
//   cd packages/web && nubx vite --port 5961 --strictPort
//   FRIZZ_PHONE_NEW_THREAD_FACTS_E2E_URL=http://127.0.0.1:5961 nub run test packages/web/src/components/phoneNewThreadFacts.e2e.test.ts
const baseUrl = process.env.FRIZZ_PHONE_NEW_THREAD_FACTS_E2E_URL

const PROMPT = "[data-phone-new-thread] textarea"
const SHEET = "[data-mobile-model-sheet]"
const MARK = "[data-mobile-model-permission]"

type Page = import("puppeteer").Page

async function open(query: string, viewport = { width: 375, height: 667 }) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  await page.evaluateOnNewDocument(() => {
    document.addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.font = "sans" })
  })
  await page.setViewport({ ...viewport, deviceScaleFactor: 1, isMobile: true, hasTouch: true })
  await page.goto(`${baseUrl}/dispatch-composer-profile-fixture.html?phone&${query}`, { waitUntil: "networkidle0" })
  await page.waitForSelector(PROMPT)
  await page.focus(PROMPT)
  await page.keyboard.type("Fix the flaky upload")
  return { browser, page, errors }
}

const present = (page: Page, sel: string) => page.$(sel).then((el) => el !== null)
const settingsWrites = (page: Page) => page.evaluate(() => (window as unknown as { dispatchComposerProfileFixture: { settingsWrites: unknown[] } }).dispatchComposerProfileFixture.settingsWrites.length)

/** The tool row holds one line: nothing past its edge, no chip taller than its 32px, the text in each on one line. */
async function rowFits(page: Page) {
  return page.$eval("[data-phone-tool-row]", (row) => {
    const box = row.getBoundingClientRect()
    const buttons = [...row.querySelectorAll("button")]
    return {
      overflow: row.scrollWidth - row.clientWidth,
      pastEdge: buttons.filter((b) => b.getBoundingClientRect().right > box.right + 0.5).map((b) => b.textContent),
      tall: buttons.filter((b) => b.getBoundingClientRect().height > 36.5).map((b) => b.textContent),
      pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
    }
  })
}

/** Open the model sheet from its chip and read which group heading carries the permission mark, and what it says. */
async function sheetMark(page: Page) {
  await page.tap("[data-phone-profile-chip]")
  await page.waitForSelector(SHEET)
  return page.$$eval(MARK, (marks) => marks.map((mark) => ({
    group: mark.closest("[data-mobile-model-group]")?.getAttribute("data-mobile-model-group"),
    mode: mark.getAttribute("data-mobile-model-permission"),
  })))
}

test("on All projects the project picker takes the header's full height", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { browser, page, errors } = await open("console&backend=claude&project=frizz&permission=auto")
  try {
    await page.waitForSelector("button[data-phone-new-thread-title]")
    // Every row of pixels down the header, under the name: each one a touch can land on opens the list.
    const rows = await page.evaluate(() => {
      const header = document.querySelector("[data-phone-new-thread] header")!.getBoundingClientRect()
      const x = document.querySelector("[data-phone-new-thread-title]")!.getBoundingClientRect().left + 20
      const missed: number[] = []
      for (let y = Math.ceil(header.top); y < header.bottom; y++) {
        if (!document.elementFromPoint(x, y)?.closest("button[data-phone-new-thread-title]")) missed.push(y)
      }
      return { height: header.height, missed }
    })
    assert.equal(rows.height, 56)
    assert.deepEqual(rows.missed, [], "no row of the header under the name answers to anything but the picker")
    assert.equal(await present(page, "[data-phone-new-thread] header [data-mobile-model-permission]"), false)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("the model sheet names the mode beside Claude's heading, whichever model is checked, and changes nothing", { skip: !baseUrl, timeout: 90_000 }, async () => {
  // Bypass, Auto, and a Codex model checked: the mark is Claude's, so it stays on Claude's heading.
  for (const [query, mode] of [["backend=claude&project=frizz", "bypass"], ["backend=claude&project=frizz&permission=auto", "auto"], ["project=frizz&permission=auto", "auto"]]) {
    const { browser, page, errors } = await open(query)
    try {
      assert.deepEqual(await sheetMark(page), [{ group: "claude", mode }], query)
      assert.equal(await present(page, `${SHEET} ${MARK} button, ${MARK}[role]`), false, "nothing in it changes the mode")
      assert.equal(await settingsWrites(page), 0, "read-only: the phone writes no permission")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
  // A signed-out Claude: its heading says so, and the mode waits until a Claude thread can start.
  const { browser, page, errors } = await open("backend=claude&project=frizz&signedOut")
  try {
    assert.deepEqual(await sheetMark(page), [])
    assert.equal(await present(page, '[data-mobile-model-group="claude"] [data-mobile-model-signed-out]'), true)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("at 375px the tool row holds one line, with every chip on one line", { skip: !baseUrl, timeout: 90_000 }, async () => {
  // Codex's "GPT-5.6 Sol · medium" is the long name: before the GitHub chip kept its width, it squeezed "Issue or
  // PR" onto two lines.
  for (const query of ["github&project=frizz", "backend=claude&github&project=long"]) {
    const { browser, page, errors } = await open(query)
    try {
      await page.waitForSelector("[data-phone-github-trigger]")
      assert.deepEqual(await rowFits(page), { overflow: 0, pastEdge: [], tall: [], pageOverflow: 0 }, query)
      // Its box is a fixed 32px whatever its words do, so count the LINES the words take.
      const lines = await page.$eval("[data-phone-tool-row]", (row) =>
        [...row.querySelectorAll("button")].filter((b) => /\S/.test(b.textContent ?? "")).map((b) => {
          // The text nodes' own line boxes, not the elements', whose tops differ by their glyphs' boxes.
          const tops = new Set<number>()
          const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!/\S/.test(node.textContent ?? "")) continue
            const range = document.createRange()
            range.selectNodeContents(node)
            for (const r of range.getClientRects()) if (r.width > 0) tops.add(Math.round(r.bottom))
          }
          return { text: b.textContent?.trim(), lines: tops.size }
        }))
      assert.deepEqual(lines.filter((l) => l.lines !== 1), [], `every chip's words hold one line: ${JSON.stringify(lines)}`)
      // The project's name truncates in the header without pushing Start off it.
      const start = await page.$eval("[data-phone-start]", (el) => el.getBoundingClientRect().right)
      assert.ok(start <= 375, "Start stays on the screen")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
})
