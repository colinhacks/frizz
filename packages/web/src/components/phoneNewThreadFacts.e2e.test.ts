import assert from "node:assert/strict"
import test from "node:test"

// THE PHONE'S NEW-THREAD PAGE SAYS WHAT THE DESKTOP BOX SAYS (PhoneNewThreadFacts.tsx): the mode a new Claude
// thread starts in, under the project's name. It is read by touch, and may not take the prompt's focus, since on an iPhone that drops the keyboard and reflows the
// page under the panel the tap opened. Headless Chrome has no keyboard, so the prompt keeping `document.activeElement`
// is what stands in for it. Whether the tool row holds one line at 375px with every chip in it is layout, which
// only a real browser computes.
//
// Drives dispatch-composer-profile-fixture with `?phone`. Skipped unless FRIZZ_PHONE_NEW_THREAD_FACTS_E2E_URL names
// a vite serving the fixtures (scripts/e2e-web.mjs sets it):
//
//   cd packages/web && nubx vite --port 5961 --strictPort
//   FRIZZ_PHONE_NEW_THREAD_FACTS_E2E_URL=http://127.0.0.1:5961 nub run test packages/web/src/components/phoneNewThreadFacts.e2e.test.ts
const baseUrl = process.env.FRIZZ_PHONE_NEW_THREAD_FACTS_E2E_URL

const PROMPT = "[data-phone-new-thread] textarea"
const NOTE = "[data-phone-new-thread] header [data-phone-permission]"
const NOTE_PANEL = "[data-phone-permission-panel]"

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

const promptFocused = (page: Page) => page.evaluate((sel) => document.activeElement === document.querySelector(sel), PROMPT)
const present = (page: Page, sel: string) => page.$(sel).then((el) => el !== null)
const settingsWrites = (page: Page) => page.evaluate(() => (window as unknown as { dispatchComposerProfileFixture: { settingsWrites: unknown[] } }).dispatchComposerProfileFixture.settingsWrites.length)
const gone = (page: Page, sel: string) => page.waitForFunction((s) => document.querySelector(s) === null, { timeout: 2_000 }, sel)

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

test("the header shows Bypass for a Claude thread, opens its explanation on a tap, and changes nothing", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { browser, page, errors } = await open("backend=claude&github&project=frizz")
  try {
    await page.waitForSelector(NOTE)
    assert.equal(await page.$eval(NOTE, (el) => el.getAttribute("data-phone-permission")), "bypass")

    await page.tap(NOTE)
    await page.waitForSelector(NOTE_PANEL)
    assert.equal(await present(page, `${NOTE_PANEL} button, ${NOTE_PANEL} [role="menuitemradio"]`), false, "nothing in it changes the mode")
    assert.equal(await promptFocused(page), true, "the tap left the caret in the prompt")

    await page.tap(NOTE)
    await gone(page, NOTE_PANEL)
    assert.equal(await promptFocused(page), true)
    assert.equal(await settingsWrites(page), 0, "read-only: the phone writes no permission")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("Auto reads as Auto, and Codex shows no permission", { skip: !baseUrl, timeout: 90_000 }, async () => {
  {
    const { browser, page, errors } = await open("backend=claude&project=frizz&permission=auto")
    try {
      await page.waitForSelector(NOTE)
      assert.equal(await page.$eval(NOTE, (el) => el.getAttribute("data-phone-permission")), "auto")
      await page.tap(NOTE)
      await page.waitForSelector(NOTE_PANEL)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
  {
    // Codex: no permission line, as the desktop shows no selector.
    const { browser, page, errors } = await open("project=frizz")
    try {
      await page.waitForSelector("[data-phone-new-thread-title]")
      await new Promise((resolve) => setTimeout(resolve, 300))
      assert.equal(await present(page, NOTE), false, "only Claude's threads start in a project's permission mode")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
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
