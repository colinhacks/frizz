import assert from "node:assert/strict"
import test from "node:test"

// HOLD A PHONE PROJECTS ROW AND KEEP MOVING, AND THE ROW MOVES (MobileProjectRows useRowReorder,
// lib/longPress.ts). The hold opens the project's sheet; a finger that carries on closes it, picks the row
// up and writes the new order on the lift. Until 2026-12-02 the same finger scrolled the page under the
// sheet's scrim instead, and a phone had no way to reorder projects at all. Nothing scrolls the page while
// a row is held: not that finger, not a second one, and not the finger resting by the screen's bottom edge.
// The rows are the Projects page's, which the board header's ‹ opens.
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
    await page.click("[data-mobile-projects]")
    await page.waitForSelector(`[data-mobile-project-row="${before[5]!.slug}"]`, { visible: true })

    // Part-way down, so the page could scroll either way under the finger.
    await page.evaluate(() => window.scrollTo(0, 120))
    const scrolled = await page.evaluate(() => window.scrollY)
    assert.ok(scrolled > 0, "the page scrolls")

    const held = before[5]!
    const box = (await (await page.$(`[data-mobile-project-row="${held.slug}"]`))!.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    const viewport = () => page.evaluate(() => ({ scrollY: window.scrollY, scale: window.visualViewport?.scale ?? 1 }))
    const still = { scrollY: scrolled, scale: 1 }
    const finger = await page.touchscreen.touchStart(x, y)
    // The sheet is up while the finger is still down: the hold still opens it.
    await page.waitForSelector("[data-mobile-project-sheet]", { visible: true, timeout: 2_000 })
    // Two rows up, in steps, as a finger moves.
    for (let step = 1; step <= 12; step++) {
      await finger.move(x, y - step * 11)
      await new Promise((r) => setTimeout(r, 16))
    }
    await page.waitForFunction(() => !document.querySelector("[data-mobile-project-sheet]"), { timeout: 3_000 })
    assert.equal(await page.$eval(`[data-mobile-project-row="${held.slug}"]`, (row) => row.closest("li")?.hasAttribute("data-mobile-project-held")), true, "the row is lifted")
    assert.deepEqual(await viewport(), still, "the page does not scroll under a held row")

    // A second finger, swiping on another row, scrolls nothing and moves nothing.
    const lifted = async () => (await (await page.$(`[data-mobile-project-row="${held.slug}"]`))!.boundingBox())!.y
    const liftedAt = await lifted()
    const otherRow = (await (await page.$(`[data-mobile-project-row="${before[1]!.slug}"]`))!.boundingBox())!
    const second = await page.touchscreen.touchStart(otherRow.x + 40, otherRow.y + otherRow.height / 2)
    for (let step = 1; step <= 10; step++) {
      await second.move(otherRow.x + 40, otherRow.y + otherRow.height / 2 - step * 15)
      await new Promise((r) => setTimeout(r, 16))
    }
    await second.end()
    await new Promise((r) => setTimeout(r, 300))
    assert.deepEqual(await viewport(), still, "a second finger does not scroll the page under a held row")
    assert.equal(await lifted(), liftedAt, "a second finger does not move the held row")
    assert.equal(await page.$("[data-mobile-project-sheet]"), null, "nor open a sheet of its own")

    // The finger resting by the screen's bottom edge scrolls nothing either, then comes back up to drop two
    // rows higher.
    await finger.move(x, 640 - 10)
    await new Promise((r) => setTimeout(r, 600))
    assert.deepEqual(await viewport(), still, "a finger by the bottom edge does not scroll the page")
    await finger.move(x, y - 132)
    await new Promise((r) => setTimeout(r, 50))
    await finger.end()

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

    // A thumb already resting on the header does not take the hold from the finger that holds the row, even on
    // a row an earlier finger held (each row remembers the finger its last hold was for).
    const header = (await (await page.$("[data-mobile-projects-page] header"))!.boundingBox())!
    const thumb = await page.touchscreen.touchStart(header.x + 30, header.y + header.height / 2)
    const again = (await (await page.$(`[data-mobile-project-row="${held.slug}"]`))!.boundingBox())!
    const holder = await page.touchscreen.touchStart(again.x + again.width / 2, again.y + again.height / 2)
    await new Promise((r) => setTimeout(r, 450))
    for (let step = 1; step <= 6; step++) {
      await holder.move(again.x + again.width / 2, again.y + again.height / 2 + step * 11)
      await new Promise((r) => setTimeout(r, 16))
    }
    await holder.end()
    await thumb.end()
    const at = expected.indexOf(held)
    expected.splice(at, 1)
    expected.splice(at + 1, 0, held)
    const thumbDeadline = Date.now() + 5_000
    while ((await movable()).map((p) => p.id).join() !== expected.map((p) => p.id).join() && Date.now() < thumbDeadline) await new Promise((r) => setTimeout(r, 100))
    assert.deepEqual((await movable()).map((p) => p.slug), expected.map((p) => p.slug), "a hold beside a resting thumb still drags")
    await page.waitForFunction(() => !document.querySelector("[data-mobile-project-sheet]"), { timeout: 3_000 })

    // A plain hold-and-lift still leaves the sheet up and the order alone.
    const other = expected[1]!
    const otherBox = (await (await page.$(`[data-mobile-project-row="${other.slug}"]`))!.boundingBox())!
    await page.touchscreen.touchStart(otherBox.x + otherBox.width / 2, otherBox.y + otherBox.height / 2)
    await new Promise((r) => setTimeout(r, 450))
    await page.touchscreen.touchEnd()
    // The sheet's first page: its menu, or the settings when the menu would be Project settings alone.
    await page.waitForSelector("[data-mobile-project-sheet] [data-mobile-project-settings], [data-mobile-project-sheet] [data-mobile-project-settings-page]", { visible: true, timeout: 2_000 })
    assert.deepEqual((await movable()).map((p) => p.slug), expected.map((p) => p.slug))
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A hold whose finger never lifts as far as the page can tell (an app switch, a system gesture) still gives
// the page back when the page leaves the foreground, or every later touch would stay cancelled: no scroll,
// no pinch-zoom, until some finger happened to lift.
test("a held Projects row gives the page back when the window loses the foreground", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const projects = ((await createRpcClient(`${baseUrl}/`).query("projectsList")) as Card[]).filter((p) => !p.builtin)
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 390, height: 640, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/project/${projects[0]!.slug}`, { waitUntil: "networkidle2" })
    await page.click("[data-mobile-projects]")
    const row = `[data-mobile-project-row="${projects[2]!.slug}"]`
    await page.waitForSelector(row, { visible: true })
    const prevented = () => page.evaluate(() => (window as unknown as { prevented: boolean[] }).prevented.splice(0))
    const swipe = async () => {
      const finger = await page.touchscreen.touchStart(40, 600)
      for (let step = 1; step <= 4; step++) await finger.move(40, 600 - step * 15)
      await finger.end()
    }
    const box = (await (await page.$(row))!.boundingBox())!
    const held = await page.touchscreen.touchStart(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForSelector("[data-mobile-project-sheet]", { visible: true, timeout: 2_000 })
    // Picked up, so the sheet (whose scroll lock cancels touches of its own) is gone and the block is the hold's.
    for (let step = 1; step <= 3; step++) await held.move(box.x + box.width / 2, box.y + box.height / 2 + step * 8)
    await page.waitForFunction(() => !document.querySelector("[data-mobile-project-sheet]"), { timeout: 3_000 })
    // Whether the hold's block cancelled each touchmove: a window capture listener added after the block runs
    // right after it and before anything on the document, such as a closing sheet's own scroll lock.
    await page.evaluate(() => {
      const w = window as unknown as { prevented: boolean[] }
      w.prevented = []
      window.addEventListener("touchmove", (event) => w.prevented.push(event.defaultPrevented), { capture: true, passive: true })
    })
    await swipe()
    assert.ok((await prevented()).every(Boolean), "while the row is held, another finger's moves are cancelled")
    await page.evaluate(() => window.dispatchEvent(new Event("blur")))
    await swipe()
    const after = await prevented()
    assert.ok(after.length > 0 && after.every((p) => !p), `once the window loses the foreground, nothing is cancelled: ${JSON.stringify(after)}`)
    assert.equal(await page.$("[data-mobile-project-held]"), null, "and the row is put back")
    await held.end()
  } finally {
    await browser.close()
  }
})
