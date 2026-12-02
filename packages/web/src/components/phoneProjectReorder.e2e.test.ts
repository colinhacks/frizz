import assert from "node:assert/strict"
import test from "node:test"

// HOLD A PHONE PROJECTS ROW AND KEEP MOVING, AND THE ROW MOVES (MobileProjectRows useRowReorder,
// lib/longPress.ts). The hold opens the project's sheet; a finger that carries on closes it, picks the row
// up and writes the new order on the lift. Until 2026-12-02 the same finger scrolled the page under the
// sheet's scrim instead, and a phone had no way to reorder projects at all.
//
// Real server, a dozen projects so the page can scroll (the test scrolls it part-way, so a page that moved
// with the finger would show):
//   for n in $(seq 1 12); do git init -q p$n; done
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs p1> --also-project=<abs p2> … --also-project=<abs p12>
//   FRIZZ_PHONE_PROJECT_REORDER_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
const baseUrl = process.env.FRIZZ_PHONE_PROJECT_REORDER_E2E_URL

type Card = { id: string; slug: string; builtin?: string }

test("holding a phone Projects row and moving reorders the projects, and the page stays put", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const client = createRpcClient(`${baseUrl}/`)
  const movable = async () => ((await client.query("projectsList")) as Card[]).filter((p) => !p.builtin)
  const before = await movable()
  assert.ok(before.length >= 8, `the stack lists enough projects to scroll: ${before.length}`)
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 390, height: 640, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/project/${before[0]!.slug}`, { waitUntil: "networkidle2" })
    await page.click('[data-mobile-tab="projects"]')
    await page.waitForSelector(`[data-mobile-project-row="${before[5]!.slug}"]`, { visible: true })

    // Part-way down, so the page could scroll either way under the finger.
    await page.evaluate(() => window.scrollTo(0, 120))
    const scrolled = await page.evaluate(() => window.scrollY)
    assert.ok(scrolled > 0, "the page scrolls")

    const held = before[5]!
    const box = (await (await page.$(`[data-mobile-project-row="${held.slug}"]`))!.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.touchscreen.touchStart(x, y)
    // The sheet is up while the finger is still down: the hold still opens it.
    await page.waitForSelector("[data-mobile-project-sheet]", { visible: true, timeout: 2_000 })
    // Two rows up, in steps, as a finger moves.
    for (let step = 1; step <= 12; step++) {
      await page.touchscreen.touchMove(x, y - step * 11)
      await new Promise((r) => setTimeout(r, 16))
    }
    await page.waitForFunction(() => !document.querySelector("[data-mobile-project-sheet]"), { timeout: 3_000 })
    assert.equal(await page.$eval(`[data-mobile-project-row="${held.slug}"]`, (row) => row.closest("li")?.hasAttribute("data-mobile-project-held")), true, "the row is lifted")
    assert.equal(await page.evaluate(() => window.scrollY), scrolled, "the page does not scroll under a held row")
    await page.touchscreen.touchEnd()

    const expected = [...before]
    expected.splice(5, 1)
    expected.splice(3, 0, held)
    const deadline = Date.now() + 5_000
    let after = await movable()
    while (after.map((p) => p.id).join() !== expected.map((p) => p.id).join() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100))
      after = await movable()
    }
    assert.deepEqual(after.map((p) => p.slug), expected.map((p) => p.slug), "the lift writes the new order")
    // And the list draws it.
    const drawn = await page.$$eval("[data-mobile-project-reorderable] [data-mobile-project-row]", (rows) => rows.map((r) => r.getAttribute("data-mobile-project-row")))
    assert.deepEqual(drawn, expected.map((p) => p.slug))
    assert.equal(await page.evaluate(() => window.scrollY), scrolled, "nor after the lift")

    // A plain hold-and-lift still leaves the sheet up and the order alone.
    const other = expected[1]!
    const otherBox = (await (await page.$(`[data-mobile-project-row="${other.slug}"]`))!.boundingBox())!
    await page.touchscreen.touchStart(otherBox.x + otherBox.width / 2, otherBox.y + otherBox.height / 2)
    await new Promise((r) => setTimeout(r, 450))
    await page.touchscreen.touchEnd()
    await page.waitForSelector("[data-mobile-project-sheet] [data-mobile-project-rename]", { visible: true, timeout: 2_000 })
    assert.deepEqual((await movable()).map((p) => p.slug), expected.map((p) => p.slug))
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
