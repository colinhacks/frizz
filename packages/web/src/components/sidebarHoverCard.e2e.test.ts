import assert from "node:assert/strict"
import test from "node:test"

// THE SIDEBAR'S HOVER CARD ON EVERY ROW THAT STANDS FOR A THREAD, and when it opens. Until 2026-12-29 a child
// thread's row had no card, because the card looked for the ordinary row's own attribute, and an ordinary row's
// opened 220ms after the pointer came onto it, however long ago it had stopped there.
//
// Drives sidebar-hover-card-fixture. Skipped unless FRIZZ_SIDEBAR_HOVER_CARD_E2E_URL names a vite serving the
// fixtures (scripts/e2e-web.mjs sets it). The card's reach, and its button, are fullScreenLinks.e2e.test.ts's.
const baseUrl = process.env.FRIZZ_SIDEBAR_HOVER_CARD_E2E_URL
const CARD = "[data-sidebar-hover-card]"
const ROW = "[data-hover-card-thread]"

test("a child thread's row opens its card as an ordinary row does, and a passing pointer opens none", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1100, height: 700, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.goto(`${baseUrl}/sidebar-hover-card-fixture.html`, { waitUntil: "networkidle0" })
    await page.waitForSelector(ROW)

    /** Point at a thread's row and read the card that opens. */
    const point = async (id: string) => {
      await page.mouse.move(1000, 650)
      await page.waitForFunction((card) => document.querySelector(card) === null, {}, CARD)
      const row = `[data-hover-card-thread="${id}"]`
      const at = await page.$eval(row, (el) => {
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })
      await page.mouse.move(at.x, at.y)
      await page.waitForSelector(`${CARD} [data-hover-card-arrow]`, { timeout: 5000 })
      return page.evaluate((row, card) => {
        const el = document.querySelector(row)!
        const mark = el.querySelector("[data-hover-card-mark]")!.getBoundingClientRect()
        const box = document.querySelector<HTMLElement>(card)!
        const arrow = box.querySelector("[data-hover-card-arrow]")!.getBoundingClientRect()
        return {
          of: box.dataset.sidebarHoverCard,
          text: box.innerText.replace(/\s+/g, " "),
          title: box.querySelector("[data-hover-card-full-title]")?.textContent ?? null,
          tip: arrow.left - el.getBoundingClientRect().right,
          level: arrow.top + arrow.height / 2 - (mark.top + mark.height / 2),
          lit: el.hasAttribute("data-card-open"),
        }
      }, row, CARD)
    }

    // Whatever the row's shape: an ordinary one, one with a square before its mark, and each child.
    const cards = new Map<string, Awaited<ReturnType<typeof point>>>()
    for (const id of ["first", "third", "child-running", "child-long", "child-waiting", "child-asking", "child-crashed"]) {
      const card = await point(id)
      cards.set(id, card)
      assert.equal(card.of, id)
      assert.ok(card.lit, `${id}: its row stays lit`)
      assert.ok(card.tip >= 0 && card.tip <= 5, `${id}: the arrow's tip is at the row, ${card.tip}px`)
      assert.ok(Math.abs(card.level) <= 1, `${id}: …level with its mark, ${card.level}px`)
    }
    // The card is the row's one tooltip: the browser would draw a native one over it.
    assert.equal(await page.$$eval(`[data-hover-card-thread^="child-"]`, (rows) => rows.filter((r) => r.matches("[title]") || r.querySelector("[title]")).length), 0)
    // A title the row cuts short is whole on the card, and one it does not is not said twice.
    assert.equal(cards.get("child-long")!.title, "Port the connection pool to the new driver and keep its retry behavior")
    assert.equal(cards.get("child-running")!.title, null)
    // A child waits; it is in no Snoozed band.
    assert.match(cards.get("child-waiting")!.text, /waiting on acme\/app#391/)
    assert.doesNotMatch(cards.get("child-waiting")!.text, /Snoozed/)

    // A POINTER ON ITS WAY SOMEWHERE ELSE, and a list scrolling under a still one, open nothing. Both are acted
    // out in the page, each step due before the card's next look at the pointer, so a slow machine cannot make a
    // stop out of a pass.
    const passing = (kind: "cross" | "scroll") => page.evaluate(async (kind, row, card) => {
      const rows = [...document.querySelectorAll<HTMLElement>(row)]
      const send = (type: string, on: Element, x: number, y: number, from: Element | null) =>
        on.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse", clientX: x, clientY: y, relatedTarget: from }))
      const opened: string[] = []
      const step = () => new Promise((resolve) => setTimeout(resolve, 10)).then(() => {
        const up = document.querySelector<HTMLElement>(card)
        if (up) opened.push(up.dataset.sidebarHoverCard!)
      })
      if (kind === "cross") {
        const row = rows[1]!
        const y = row.getBoundingClientRect().top + 10
        send("pointerover", row, 900, y, document.body)
        for (let i = 0; i < 30; i++) {
          send("pointermove", row, 900 - i * 30, y, null)
          await step()
        }
        send("pointerout", row, 0, y, document.body)
      } else {
        const rail = document.querySelector("[data-sidebar-rail]")!
        for (let i = 0; i < 6; i++) {
          send("pointerover", rows[i]!, 200, 200, i ? rows[i - 1]! : document.body)
          for (let n = 0; n < 8; n++) {
            rail.dispatchEvent(new Event("scroll"))
            await step()
          }
          send("pointerout", rows[i]!, 200, 200, i < 5 ? rows[i + 1]! : document.body)
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (document.querySelector(card)) opened.push("after")
      return opened
    }, kind, ROW, CARD)
    await page.mouse.move(1000, 650)
    await page.waitForFunction((card) => document.querySelector(card) === null, {}, CARD)
    // Past the moment in which a closed card is reopened at once.
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.deepEqual(await passing("cross"), [], "a pointer crossing the sidebar")
    assert.deepEqual(await passing("scroll"), [], "a list scrolled under the pointer")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

test("a label's × on the card takes the label off and leaves the card up, and a refusal puts it back", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    // Short enough that the labeled row's card has no room to hang from the row.
    await page.setViewport({ width: 1100, height: 620, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    // The server's answer to each edit. The fixture's board never carries one back, so what the card shows after a
    // click is what the click drew.
    const edits: unknown[] = []
    let refuse = false
    await page.setRequestInterception(true)
    page.on("request", (request) => {
      if (!request.url().endsWith("/rpc/editThreadLabels")) return void request.continue()
      edits.push(JSON.parse(request.postData() ?? "null"))
      void request.respond({
        status: refuse ? 400 : 200,
        contentType: "application/json",
        body: JSON.stringify(refuse ? { error: { message: "refused" } } : { result: { slug: "labeled", labels: [] } }),
      })
    })
    await page.goto(`${baseUrl}/sidebar-hover-card-fixture.html`, { waitUntil: "networkidle0" })
    const row = `[data-hover-card-thread="labeled"]`
    await page.waitForSelector(row)

    const center = (selector: string) => page.$eval(selector, (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    const open = async () => {
      const at = await center(row)
      await page.mouse.move(at.x, at.y)
      await page.waitForSelector(`${CARD} [data-hover-card-arrow]`, { timeout: 5000 })
    }
    const names = () => page.$$eval(`${CARD} [data-label-pill]`, (pills) => pills.map((p) => (p as HTMLElement).dataset.labelPill))
    const cardUp = () => page.$(CARD).then((card) => card !== null)
    const footGap = () => page.$eval(CARD, (card) => window.innerHeight - card.getBoundingClientRect().bottom)
    const press = async (selector: string) => {
      const at = await center(selector)
      await page.mouse.move(at.x, at.y, { steps: 8 })
      await page.mouse.down()
      await page.mouse.up()
    }

    await open()
    assert.deepEqual(await names(), ["bug", "performance", "release blocker"])
    assert.equal(await footGap(), 8, "the card is lifted to stand on the window's foot")
    // A press that misses the × and lands on its pill changes nothing, and the card is still there for the next.
    await press(`${CARD} [data-label-pill="bug"] > span`)
    assert.ok(await cardUp(), "a press on a pill keeps the card")
    assert.deepEqual(edits, [])

    await press(`${CARD} [data-label-remove="performance"]`)
    assert.deepEqual(await names(), ["bug", "release blocker"], "off at the click")
    assert.deepEqual(edits, [{ slug: "labeled", remove: ["performance"] }])

    refuse = true
    await press(`${CARD} [data-label-remove="bug"]`)
    await page.waitForSelector("[data-toast]", { timeout: 5000 })
    assert.deepEqual(await names(), ["bug", "release blocker"], "a label the server kept is back")
    refuse = false

    // The last label takes its line with it, and the shorter card is still on the window's foot.
    await press(`${CARD} [data-label-remove="bug"]`)
    await press(`${CARD} [data-label-remove="release blocker"]`)
    assert.equal(await page.$(`${CARD} [data-hover-card-labels]`), null)
    assert.equal(await footGap(), 8)
    // Past the moment a pointer that had left the card would have closed it in.
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.ok(await cardUp(), "the card outlives its labels")

    const corner = await page.$eval(CARD, (card) => {
      const r = card.getBoundingClientRect()
      return { x: r.left + 4, y: r.bottom - 6 }
    })
    await page.mouse.move(corner.x, corner.y, { steps: 4 })
    await page.mouse.down()
    await page.waitForFunction((card) => document.querySelector(card) === null, { timeout: 5000 }, CARD)
    await page.mouse.up()
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
