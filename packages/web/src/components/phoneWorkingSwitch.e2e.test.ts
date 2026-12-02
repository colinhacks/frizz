import assert from "node:assert/strict"
import test from "node:test"

// DONE IS ONE TAP FROM THE TOP OF THE WORKING TAB, whatever else is in flight (MobileBoard WorkingSwitch).
// Until 2026-12-02 the tab drew Running, then Snoozed, then one "Done ›" row under both: on a board with 14
// running and 22 snoozed threads that row sat three screens down, and how far down moved with the work in
// flight. Real server, real board, a full account's worth of rows.
//
//   · On first view the switch is on screen under the header, with every list's count, and Running picked.
//   · One tap on Done shows every Done thread, and only those, from the top of the tab and from the
//     bottom of a long Running list alike: the switch has stuck there.
//   · A Snoozed row says when it wakes on its second line, and leaves its right-hand column empty, so the
//     title has the row's width.
//
// An isolated adhoc-stack, seeded to the size that hid the old row. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo>   (its json line names `home` and `launcher`)
//   nub scripts/seed-console-bands.mjs --home=<home> --project=<launcher.id>=<launcher.dir> --running=14 --snoozed=22 --done=60
//   FRIZZ_PHONE_WORKING_SWITCH_E2E_URL=http://127.0.0.1:<port>/project/<slug> nub run test <this file>
const url = process.env.FRIZZ_PHONE_WORKING_SWITCH_E2E_URL

test("Done is one tap from the top of the Working tab on a full board", { skip: !url, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(20_000)
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(url!, { waitUntil: "networkidle2" })
    await page.tap('[data-mobile-tab="working"]')
    await page.waitForSelector("[data-mobile-working-switch]")

    const read = () => page.evaluate(() => {
      const segment = (view: string) => {
        const b = document.querySelector<HTMLElement>(`[data-mobile-working-view="${view}"]`)!
        const r = b.getBoundingClientRect()
        return { checked: b.getAttribute("aria-checked") === "true", count: Number(b.querySelector("[data-segment-count]")!.textContent), top: r.top, bottom: r.bottom, width: r.width }
      }
      const list = document.querySelector<HTMLElement>("[data-mobile-board-list]")!
      return {
        running: segment("running"),
        snoozed: segment("snoozed"),
        done: segment("done"),
        list: list.dataset.mobileBoardList,
        rows: [...list.querySelectorAll<HTMLElement>("[data-mobile-thread-row]")].map((el) => el.dataset.mobileRowList),
        headerBottom: document.querySelector("[data-mobile-board-header]")!.getBoundingClientRect().bottom,
        scrollable: document.documentElement.scrollHeight - innerHeight,
      }
    })

    const first = await read()
    assert.ok(first.running.count >= 10 && first.snoozed.count >= 10 && first.done.count >= 10, `a full board: ${JSON.stringify(first)}; seed more`)
    assert.equal(first.running.checked, true, "a first visit opens on Running, which has rows")
    assert.equal(first.list, "working:running")
    assert.deepEqual(new Set(first.rows), new Set(["running"]), "the Running list shows only running rows")
    assert.equal(first.rows.length, first.running.count, "the count is the list's length")
    // On screen under the header, and three equal segments.
    assert.ok(first.done.top >= first.headerBottom && first.done.bottom < 200, `Done is in the first screen, under the header: ${JSON.stringify(first.done)}`)
    assert.ok(Math.abs(first.running.width - first.done.width) < 1 && Math.abs(first.snoozed.width - first.done.width) < 1, "three equal segments")
    assert.ok(first.scrollable > 100, `the Running list runs past the screen (${first.scrollable}px of scroll); seed more`)

    // From the bottom of a long Running list, Done is still where it was: one tap.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const bottom = await read()
    assert.ok(Math.abs(bottom.done.top - first.done.top) < 0.5, `the switch stuck under the header: ${bottom.done.top} vs ${first.done.top}`)
    await page.tap('[data-mobile-working-view="done"]')
    await page.waitForSelector('[data-mobile-board-list="working:done"]')
    const done = await read()
    assert.equal(done.done.checked, true)
    assert.deepEqual(new Set(done.rows), new Set(["done"]), "the Done list shows only Done rows")
    assert.equal(done.rows.length, done.done.count, "every Done thread, behind one count")
    assert.equal(await page.evaluate(() => Math.round(scrollY)), 0, "the Done list opens at its top")

    // A Snoozed row's wake is its second line, and its right-hand column is empty.
    await page.tap('[data-mobile-working-view="snoozed"]')
    await page.waitForSelector('[data-mobile-board-list="working:snoozed"]')
    const snoozed = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-mobile-row-list="snoozed"]')].map((row) => ({
      line: row.querySelector("[data-mobile-row-line]")?.textContent ?? "",
      right: row.querySelector("[data-mobile-row-right]")?.textContent ?? null,
    })))
    assert.equal(snoozed.length, first.snoozed.count)
    for (const row of snoozed) {
      assert.equal(row.right, null, `no right-hand column on a Snoozed row: ${JSON.stringify(row)}`)
      assert.match(row.line, /wakes /i, `the second line says when it wakes: ${JSON.stringify(row)}`)
      assert.doesNotMatch(row.line, /Snoozed by you/, "the generic line is gone")
    }

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
