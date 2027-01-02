import assert from "node:assert/strict"
import test from "node:test"

// The fuel gauge's breakdown opens the INSTANT the pointer reaches the gauge (maintainer 2026-10-26), stays open while the pointer
// crosses into it, shuts when the pointer leaves — and a hover costs no forced quota read, which only a
// click may spend. Hover timing, Radix's outside-interaction dismissal and the RPCs a gesture sends are
// all things a static render cannot see, so this drives the status-row fixture in a real browser.
//
//   cd packages/web && nubx vite --port 5947 --strictPort
//   FRIZZ_QUOTA_GAUGE_E2E_URL=http://127.0.0.1:5947 nub run test packages/web/src/components/quotaGaugeHover.e2e.test.ts
const baseUrl = process.env.FRIZZ_QUOTA_GAUGE_E2E_URL

test("hovering the fuel gauge opens its breakdown at once, and only a click rechecks", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(String(error)))
  // Every quota read the page sends, by its `?input=`: none for the poll, `{"force":"claude"}` for a
  // recheck (quota is a query, so its input rides the URL).
  // Counted IN the page: the fixture answers RPCs from its own `window.fetch` override, so they never
  // reach the network. The trap wraps whatever the fixture installs, so its stubs still answer.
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
  })
  const quotaReads = () => page.evaluate(() => (window as unknown as { __quotaReads: string[] }).__quotaReads)
  const forced = async () => (await quotaReads()).filter((body) => body.includes("force")).length

  const gauge = "[data-quota-gauge]"
  const panel = "[data-quota-panel]"
  const panelOpen = () => page.$(panel).then((el) => el !== null)

  try {
    await page.setViewport({ width: 700, height: 500, deviceScaleFactor: 1 })
    await page.goto(`${baseUrl}/status-row-fixture.html`, { waitUntil: "networkidle0" })
    await page.waitForSelector(gauge)
    const box = (await (await page.$(gauge))!.boundingBox())!
    // Park the pointer well away from the row first, so the hover below is a real entry.
    await page.mouse.move(10, 480)
    assert.equal(await panelOpen(), false, "closed at rest")

    // IMMEDIATE: the panel is in the document by the next frame after the pointer arrives — no open
    // delay, the way a tooltip or a GitHub hovercard waits.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    assert.equal(
      await page.evaluate((sel) => new Promise<boolean>((resolve) => requestAnimationFrame(() => resolve(document.querySelector(sel) !== null))), panel),
      true,
      "the breakdown opens on the frame the pointer reaches the gauge",
    )
    assert.equal(await page.$eval(gauge, (el) => el.getAttribute("aria-expanded")), "true")
    assert.equal(await page.$eval(gauge, (el) => el.getAttribute("title")), null, "no native tooltip to arrive late on top of the panel")
    assert.match(await page.$eval(panel, (el) => (el as HTMLElement).innerText), /5h[\s\S]*\d+%[\s\S]*Weekly/, "it is the full per-window breakdown")
    // The hover leaves focus where it was: the panel must not pull the caret out of the prompt box.
    assert.equal(await page.evaluate((sel) => document.querySelector(sel)!.contains(document.activeElement), panel), false)

    // The pointer can cross the gap into the panel (its account address is selectable) and stay there.
    const panelBox = (await (await page.$(panel))!.boundingBox())!
    await page.mouse.move(panelBox.x + panelBox.width / 2, panelBox.y + panelBox.height / 2, { steps: 4 })
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(await panelOpen(), true, "moving into the panel keeps it open")

    // Leaving both shuts it after the short grace.
    await page.mouse.move(10, 480)
    await page.waitForFunction((sel) => document.querySelector(sel) === null, { timeout: 2_000 }, panel)
    assert.equal(await forced(), 0, "a hover forces no quota read — that spends the usage endpoint's per-token budget")

    // A CLICK is the recheck, and it opens the panel rather than toggling the hover's panel shut.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForSelector(panel)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(await panelOpen(), true, "a click after the hover leaves the panel open")
    assert.equal(await forced(), 1, "the click forces exactly one recheck")
    assert.match((await quotaReads()).at(-1)!, /"force":"claude"/, "…of the selected model's provider")

    // Escape shuts it with the pointer still on the gauge.
    await page.keyboard.press("Escape")
    await page.waitForFunction((sel) => document.querySelector(sel) === null, { timeout: 2_000 }, panel)

    // The keyboard reaches the same panel: focusing the gauge opens it, and tabbing on past it shuts it.
    await page.mouse.move(10, 480)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.focus(gauge)
    await page.waitForSelector(panel)
    await page.keyboard.press("Tab")
    await page.waitForFunction((sel) => document.querySelector(sel) === null, { timeout: 2_000 }, panel)

    // Enter steps into it, whether focus had opened it or Escape has shut it since; Escape steps back out to the
    // gauge and leaves it shut.
    const focusIn = (sel: string) => page.waitForFunction((s) => document.querySelector(s)?.contains(document.activeElement), { timeout: 2_000 }, sel)
    await page.focus(gauge)
    await page.waitForSelector(panel)
    for (const round of ["opened by focus", "shut by Escape"]) {
      await page.keyboard.press("Enter")
      await focusIn(panel).catch(() => assert.fail(`${round}: Enter left the panel out of reach`))
      await page.keyboard.press("Escape")
      await page.waitForFunction((sel) => document.querySelector(sel) === null, { timeout: 2_000 }, panel)
      await focusIn(gauge)
      await new Promise((resolve) => setTimeout(resolve, 200))
      assert.equal(await panelOpen(), false, `${round}: focus coming back does not open it again`)
    }

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("account countdowns fit side by side on desktop and beside two aligned meters in phone Settings", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    const fixture = `${baseUrl}/status-row-fixture.html?state=accounts`
    // The long address and two 100% readings with compound countdowns compete for the same width.
    const row = '[data-helper-account="c"]'
    const checkRow = async (phone: boolean) => {
      await page.waitForSelector(`${row} [data-quota-reset]`)
      const layout = await page.$eval(row, (el) => {
        const list = el.closest("[data-helper-accounts]")!
        const box = (node: Element) => {
          const { top, bottom, left, right } = node.getBoundingClientRect()
          return { top, bottom, left, right }
        }
        const resets = [...el.querySelectorAll("[data-quota-reset]")]
        return {
          address: box(el.firstElementChild!),
          resets: resets.map(box),
          tracks: [...el.querySelectorAll("[data-quota-trail]")].map((t) => box(t.parentElement!)),
          fits: list.scrollWidth <= list.clientWidth && resets.every((r) => r.clientWidth > 0 && r.scrollWidth <= r.clientWidth),
        }
      })
      assert.ok(layout.fits, "neither countdown clips or pushes the list sideways")
      const [short, week] = layout.resets
      assert.ok(short && week)
      assert.equal(layout.resets.length, 2)
      assert.equal(layout.tracks.length, phone ? 2 : 0)
      if (!phone) {
        assert.equal(short.top, layout.address.top)
        assert.equal(week.top, short.top)
        assert.ok(short.right < week.left)
        return
      }
      assert.ok(layout.address.bottom <= short.top && short.bottom <= week.top, "one row per window below the address")
      const [first, second] = layout.tracks
      assert.ok(first && second && first.right > first.left)
      assert.equal(first.left, second.left)
      assert.equal(first.right, second.right)
      for (const [i, track] of layout.tracks.entries()) {
        const reset = layout.resets[i]!
        assert.ok(track.top >= reset.top && track.bottom <= reset.bottom && track.right < reset.left, "meter beside its own countdown")
      }
    }

    await page.setViewport({ width: 1200, height: 800 })
    await page.goto(`${fixture}&providers=all&model=codex`)
    await page.waitForSelector("[data-quota-gauge]")
    await page.hover("[data-quota-gauge]")
    await checkRow(false)
    const panel = await page.$eval("[data-quota-panel]", (el) => ({ lead: el.getAttribute("data-quota-panel"), width: el.clientWidth }))
    assert.equal(panel.lead, "codex")
    assert.ok(panel.width > 384, "even the second provider's accounts widen the panel")
    assert.equal(await page.$$eval('[data-usage-provider="codex"] [data-quota-window-row] [data-quota-reset]', (rows) => rows.length), 2)

    // Whatever a cell holds, it ends where its column's heading does: a reading, a dash, "No limit", a word.
    for (const state of ["accounts", "weeklyaccounts"]) {
      // Its own profile: the card opens on the last reading the browser kept, which here is the other state's.
      const fresh = await (await browser.createBrowserContext()).newPage()
      await fresh.setViewport({ width: 1200, height: 800 })
      await fresh.goto(`${baseUrl}/status-row-fixture.html?state=${state}`)
      await fresh.waitForSelector("[data-quota-gauge]")
      await fresh.hover("[data-quota-gauge]")
      await fresh.waitForSelector("[data-helper-account]")
      const table = await fresh.$eval("[data-helper-accounts]", (list) => {
        // The last text node alone: a countdown's visually hidden "resets in" overflows its clipped box.
        const inkRight = (el: Element) => {
          let text: Node = el
          while (text.lastChild) text = text.lastChild
          const range = document.createRange()
          range.selectNodeContents(text)
          return Math.round(range.getBoundingClientRect().right * 10) / 10
        }
        const rights = (selector: string) => [...new Set([...list.querySelectorAll(selector)].map(inkRight))]
        return {
          columns: [...list.querySelectorAll<HTMLElement>("[data-helper-column]")].map((c) => rights(`[data-helper-column="${c.dataset.helperColumn}"], [data-helper-cell="${c.dataset.helperColumn}"]`)),
          words: [...list.querySelectorAll("[data-helper-word]")].map(inkRight),
        }
      })
      assert.equal(table.columns.length, state === "accounts" ? 2 : 1)
      for (const edges of table.columns) assert.equal(edges.length, 1, `${state}: one right edge per column, got ${edges.join(", ")}`)
      for (const word of table.words) assert.equal(word, table.columns.at(-1)![0], `${state}: a word ends on the last column's edge`)
    }

    for (const width of [600, 390, 320]) {
      await page.setViewport({ width, height: 844, isMobile: true, hasTouch: true })
      await page.goto(`${fixture}&view=settings&width=${width - 32}`)
      await checkRow(true)
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("a row opens onto its account, and switching to it redraws the list and the gauge", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    let page: Awaited<ReturnType<typeof browser.newPage>>
    const errors: string[] = []
    const fixture = `${baseUrl}/status-row-fixture.html?state=accounts&usems=300`
    const row = (id: string) => `[data-helper-account="${id}"]`
    const button = (id: string) => `${row(id)} [data-use-account]`
    const visible = (selector: string) => page.$$eval(selector, (els) => els.some((el) => el.getClientRects().length > 0))
    const enabled = (selector: string) => page.$eval(selector, (el) => !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true")

    const still = () => page.waitForFunction((sel) => {
      const card = document.querySelector(sel)!
      return card.getAnimations({ subtree: true }).every((a) => a.playState !== "running")
    }, {}, "[data-helper-accounts]")

    for (const phone of [false, true]) {
      // A context each: the page keeps its last reading across loads, and the fixture's helper starts over.
      page = await (await browser.createBrowserContext()).newPage()
      page.on("pageerror", (error) => errors.push(String(error)))
      if (phone) {
        await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
        await page.goto(`${fixture}&view=settings&width=358`)
      } else {
        await page.setViewport({ width: 1200, height: 800 })
        await page.goto(fixture)
        await page.waitForSelector("[data-quota-gauge]")
        await page.hover("[data-quota-gauge]")
      }
      await page.waitForSelector(`${row("b")}[aria-current="true"]`)
      assert.equal(await visible(button("a")), false, "closed")

      await page.click(`${row("b")} [aria-expanded]`)
      await page.waitForSelector(button("b"), { visible: true })
      assert.equal(await enabled(button("b")), false, "the account in use cannot be picked")

      await page.click(`${row("i")} [aria-expanded]`)
      await page.waitForSelector(button("i"), { visible: true })
      await page.waitForFunction((sel) => !document.querySelector(sel)?.getClientRects().length, {}, button("b"))
      await still()
      await page.click(button("i"))
      await page.waitForSelector(`${row("i")} [data-use-account-failure]`)
      assert.equal(await page.$eval(row("b"), (el) => el.getAttribute("aria-current")), "true", "a refusal changes nothing")

      // From the keyboard, as a button would. The desktop's hands start on the gauge.
      const onto = async (selector: string) => {
        for (let i = 0; i < 20; i++) {
          if (await page.evaluate((sel) => document.activeElement?.matches(sel) ?? false, selector)) return
          await page.keyboard.press("Tab")
        }
        assert.fail(`Tab never reached ${selector}`)
      }
      if (phone) await page.focus(`${row("b")} [aria-expanded]`)
      else {
        await page.mouse.move(10, 780)
        await page.waitForFunction(() => document.querySelector("[data-quota-panel]") === null)
        await page.focus("[data-quota-gauge]")
        await page.keyboard.press("Enter")
      }
      await onto(`${row("a")} [aria-expanded]`)
      await page.keyboard.press("Enter")
      await page.waitForSelector(button("a"), { visible: true })
      await still()
      await onto(button("a"))
      await page.keyboard.press("Enter")
      await page.waitForSelector(`${row("a")}[aria-current="true"]`)
      assert.equal(await page.$eval(row("b"), (el) => el.getAttribute("aria-current")), null)
      assert.equal(await visible(button("a")), true, "the button stays where it was pressed")
      assert.equal(await enabled(button("a")), false)
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
