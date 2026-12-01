import assert from "node:assert/strict"
import test from "node:test"

// THE PHONE'S NEW-THREAD PAGE SAYS WHAT THE DESKTOP BOX SAYS (PhoneNewThreadFacts.tsx): the selected model's quota
// gauge after the model chip, and the mode a new Claude thread starts in under the project's name. Both are read
// by touch, and neither may take the prompt's focus, since on an iPhone that drops the keyboard and reflows the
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
const GAUGE = "[data-phone-tool-row] [data-quota-gauge]"
const GAUGE_PANEL = "[data-quota-panel]"
const NOTE = "[data-phone-new-thread] header [data-phone-permission]"
const NOTE_PANEL = "[data-phone-permission-panel]"

type Page = import("puppeteer").Page

async function open(query: string, viewport = { width: 375, height: 667 }) {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  // Every quota read the page sends, by its `?input=`: a forced one carries `force`. Counted in the page, around
  // the fixture's own fetch stub, as quotaGaugeHover.e2e.test.ts does.
  await page.evaluateOnNewDocument(() => {
    const reads: string[] = ((window as unknown as { __quotaReads: string[] }).__quotaReads = [])
    let current = window.fetch
    Object.defineProperty(window, "fetch", {
      configurable: true,
      get: () => current,
      set: (installed: typeof fetch) => {
        current = (input, init) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
          const parsed = new URL(url, location.href)
          if (parsed.pathname === "/_frizz/rpc/quota") reads.push(parsed.searchParams.get("input") ?? "")
          return installed(input, init)
        }
      },
    })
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
const forcedReads = (page: Page) => page.evaluate(() => (window as unknown as { __quotaReads: string[] }).__quotaReads.filter((r) => r.includes("force")).length)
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

test("a tap on the gauge shows the breakdown and a second shuts it, with the prompt focused and no forced read", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { browser, page, errors } = await open("backend=claude&quota&github&project=frizz")
  try {
    await page.waitForSelector(GAUGE)
    // After the model chip, before "Issue or PR", as the desktop draws it beside its chip.
    const order = await page.$eval("[data-phone-tool-row]", (row) =>
      [...row.querySelectorAll("button")].map((b) => b.hasAttribute("data-quota-gauge") ? "gauge" : b.hasAttribute("data-phone-profile-chip") ? "model" : b.hasAttribute("data-phone-github-trigger") ? "github" : b.hasAttribute("data-phone-attach") ? "attach" : "?"))
    assert.deepEqual(order, ["attach", "model", "gauge", "github"])
    assert.equal(await page.$eval(GAUGE, (el) => el.getAttribute("data-quota-gauge")), "claude", "it reads the selected model's provider")

    await page.tap(GAUGE)
    await page.waitForSelector(GAUGE_PANEL)
    assert.match(await page.$eval(GAUGE_PANEL, (el) => (el as HTMLElement).innerText), /5h[\s\S]*62% left[\s\S]*Weekly/, "the full per-window breakdown")
    assert.equal(await promptFocused(page), true, "the tap left the caret in the prompt, so a phone's keyboard stays up")
    assert.equal(await forcedReads(page), 0, "a look spends no forced quota read")

    await page.tap(GAUGE)
    await gone(page, GAUGE_PANEL)
    assert.equal(await promptFocused(page), true)

    // A tap anywhere else shuts it too, and the prompt still has the caret.
    await page.tap(GAUGE)
    await page.waitForSelector(GAUGE_PANEL)
    // The card's own fold is a button too, and opening it leaves the caret where it was.
    await page.tap(`${GAUGE_PANEL} [data-usage-more]`)
    await page.waitForSelector(`${GAUGE_PANEL} [data-usage-more][aria-expanded="true"]`)
    assert.equal(await promptFocused(page), true, "the card's fold keeps the keyboard up")
    await page.tap(PROMPT)
    await gone(page, GAUGE_PANEL)
    assert.equal(await promptFocused(page), true)
    assert.equal(await forcedReads(page), 0)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("the header says Bypass for a Claude thread, explains it on a tap, and changes nothing", { skip: !baseUrl, timeout: 90_000 }, async () => {
  const { browser, page, errors } = await open("backend=claude&quota&github&project=frizz")
  try {
    await page.waitForSelector(NOTE)
    assert.equal(await page.$eval(NOTE, (el) => el.textContent?.trim()), "Bypass permissions")
    assert.equal(await page.$eval(NOTE, (el) => el.getAttribute("data-phone-permission")), "bypass")

    await page.tap(NOTE)
    await page.waitForSelector(NOTE_PANEL)
    const words = await page.$eval(NOTE_PANEL, (el) => (el as HTMLElement).innerText)
    assert.match(words, /start in Bypass: nothing is checked/)
    assert.match(words, /settings on a computer/)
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

test("Auto reads as Auto, Codex shows no permission, and no reading draws no gauge", { skip: !baseUrl, timeout: 90_000 }, async () => {
  {
    const { browser, page, errors } = await open("backend=claude&quota&project=frizz&permission=auto")
    try {
      await page.waitForSelector(NOTE)
      assert.equal(await page.$eval(NOTE, (el) => el.textContent?.trim()), "Auto permissions")
      await page.tap(NOTE)
      await page.waitForSelector(NOTE_PANEL)
      assert.match(await page.$eval(NOTE_PANEL, (el) => (el as HTMLElement).innerText), /start in Auto/)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
  {
    // Codex: the gauge reads Codex's quota, and there is no permission line, as the desktop shows no selector.
    const { browser, page, errors } = await open("quota&project=frizz")
    try {
      await page.waitForSelector(GAUGE)
      assert.equal(await page.$eval(GAUGE, (el) => el.getAttribute("data-quota-gauge")), "codex")
      assert.equal(await present(page, NOTE), false, "only Claude's threads start in a project's permission mode")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
  {
    // No reading (the quota read fails, as on a machine whose provider reports none): no gauge, and no gap for one.
    const { browser, page } = await open("backend=claude&github&project=frizz")
    try {
      await page.waitForSelector(NOTE)
      await new Promise((resolve) => setTimeout(resolve, 300))
      assert.equal(await present(page, GAUGE), false)
    } finally {
      await browser.close()
    }
  }
})

test("at 375px the tool row holds one line with the gauge and the GitHub chip, and the model name truncates first", { skip: !baseUrl, timeout: 90_000 }, async () => {
  // Codex's "GPT-5.6 Sol · medium" is the long name: before the gauge's chip kept its width, it squeezed "Issue or
  // PR" onto two lines.
  for (const query of ["quota&github&project=frizz", "backend=claude&quota&github&project=long"]) {
    const { browser, page, errors } = await open(query)
    try {
      await page.waitForSelector(GAUGE)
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
      const gauge = await page.$eval(GAUGE, (el) => el.getBoundingClientRect().width)
      assert.equal(gauge, 24, "the gauge keeps its box")
      if (query.startsWith("quota")) {
        const name = await page.$eval("[data-phone-profile-chip] span.truncate", (el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
        assert.ok(name.scroll > name.client, "the model name is what gives way")
      }
      // The project's name truncates in the header without pushing Start off it.
      const start = await page.$eval("[data-phone-start]", (el) => el.getBoundingClientRect().right)
      assert.ok(start <= 375, "Start stays on the screen")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  }
})
