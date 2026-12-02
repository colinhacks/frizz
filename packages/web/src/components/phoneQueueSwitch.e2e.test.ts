import assert from "node:assert/strict"
import test from "node:test"

// THE PHONE QUEUE'S SWITCH: Needs you · Finished · Resting (MobileBoard ListSwitch, lib/phoneLists QueueView).
// Real server, real board, a full account's mix of asks, done reports and bare rests.
//
//   · The three counts add up to the Queue, each segment shows exactly its own rows, and the Queue tab's
//     badge is the Needs you count, read as asks ("N need you").
//   · Finished's "Mark all done" empties Finished: every one of its threads leaves the Queue and is in the
//     Working tab's Done list. Undo in its toast puts them all back.
//   · The picked segment survives a reload, and a project row showing asks opens its board on Needs you.
//   · An empty segment never stays picked while another has rows (lib/phoneLists settledView): Finished,
//     emptied by "Mark all done", gives way to Needs you once its rows have folded; a reload on an emptied
//     pick lands on Needs you; and a segment tapped while already empty stays until the reader leaves.
//
// An isolated adhoc-stack with enough of each kind. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo>   (its json line names `home` and `launcher`)
//   seed asks, ```done reports and bare rests (seed-full-account.mjs in the thread's scratch, or by hand)
//   FRIZZ_PHONE_QUEUE_SWITCH_E2E_URL=http://127.0.0.1:<port>/console (or a project's board) nub run test <this file>
const url = process.env.FRIZZ_PHONE_QUEUE_SWITCH_E2E_URL

test("the Queue splits into Needs you, Finished and Resting, and Finished clears in one tap", { skip: !url, timeout: 180_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 60_000 })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(30_000)
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(url!, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-queue-switch]")

    const counts = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>("[data-mobile-queue-view]")]
      .map((b) => [b.dataset.mobileQueueView!, Number(b.querySelector("[data-segment-count]")!.textContent)])) as Record<string, number>)
    const shown = () => page.evaluate(() => ({
      view: document.querySelector("[data-mobile-queue-switch]")?.getAttribute("data-mobile-queue-switch"),
      list: document.querySelector<HTMLElement>("[data-mobile-board-list]")?.dataset.mobileBoardList,
      rows: [...document.querySelectorAll<HTMLElement>("[data-mobile-board-list] [data-mobile-thread-row]")].map((el) => ({
        id: el.dataset.mobileThreadRow!,
        mark: el.querySelector("[data-mobile-thread-indicator]")?.getAttribute("data-mobile-thread-indicator"),
      })),
      badge: document.querySelector('[data-mobile-tab="queue"]')?.getAttribute("aria-label"),
    }))
    const pick = async (view: string) => {
      await page.tap(`[data-mobile-queue-view="${view}"]`)
      await page.waitForSelector(`[data-mobile-board-list="queue:${view}"]`)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }

    const before = await counts()
    assert.ok(before["needs-you"]! > 0 && before.finished! > 1 && before.resting! > 0, `a mix of every kind: ${JSON.stringify(before)}; seed more`)
    const first = await shown()
    assert.equal(first.view, "needs-you", "a first visit opens on Needs you, which has rows")
    assert.equal(first.badge, `Queue, ${before["needs-you"]} need you`, "the badge is the Needs you count, read as asks")

    // Each list holds exactly its count, and only its kind.
    const seen = new Set<string>()
    let asksBefore: string[] = []
    for (const view of ["needs-you", "finished", "resting"]) {
      await pick(view)
      const now = await shown()
      if (view === "needs-you") asksBefore = now.rows.map((r) => r.id)
      assert.equal(now.rows.length, before[view], `${view}: the count is the list's length`)
      for (const row of now.rows) {
        assert.ok(!seen.has(row.id), `${row.id} is in one list only`)
        seen.add(row.id)
        // Needs you is needsAction, which also queues a crash: a worker gone mid-work keeps its last mark
        // (a done report's check, a stall). So its rows are checked the other way round: no ask is anywhere else.
        if (view === "finished") assert.equal(row.mark, "done", `${row.id}: a done report`)
        if (view !== "needs-you") assert.notEqual(row.mark, "needs-input", `${row.id}: an ask outside Needs you`)
        if (view === "resting") assert.notEqual(row.mark, "done", `${row.id}: a done report outside Finished`)
      }
    }

    // Finished → Mark all done: the list empties, and the switch moves to Needs you once its rows have folded.
    await pick("finished")
    const finished = (await shown()).rows.map((r) => r.id)
    await page.tap("[data-mobile-mark-all-done]")
    await page.waitForFunction(() => document.querySelector('[data-mobile-queue-view="finished"] [data-segment-count]')?.textContent === "0", { timeout: 20_000 })
    await page.waitForSelector('[data-mobile-board-list="queue:needs-you"]', { timeout: 10_000 })
      .catch(() => assert.fail("an emptied Finished stayed picked while Needs you had rows"))
    await page.waitForFunction((n) => document.querySelector("[data-toast]")?.textContent?.includes(`Marked ${n} threads done`), { timeout: 20_000 }, finished.length)
    // Needs you is untouched: every ask is still there. Not its count, which a seeded worker stalling
    // meanwhile ("The agent exited mid-turn") raises on the server's own schedule.
    const asksAfter = new Set((await shown()).rows.map((r) => r.id))
    assert.deepEqual(asksBefore.filter((id) => !asksAfter.has(id)), [], "Needs you is untouched")
    // Undo puts every one back.
    await page.tap("[data-toast-action]")
    await page.waitForFunction((n) => document.querySelector('[data-mobile-queue-view="finished"] [data-segment-count]')?.textContent === String(n), { timeout: 20_000 }, finished.length)
      .catch(() => assert.fail("Undo did not bring every finished thread back"))
    // Undo leaves the reader where the switch moved them; Finished is a tap away with its rows back.
    assert.equal((await shown()).view, "needs-you", "Undo does not pull the reader back")
    // Again, and this time it stays: the threads leave the board's Queue for the Working tab's Done list.
    await pick("finished")
    await page.tap("[data-mobile-mark-all-done]")
    await page.waitForFunction(() => document.querySelector('[data-mobile-queue-view="finished"] [data-segment-count]')?.textContent === "0", { timeout: 20_000 })
    await page.waitForSelector('[data-mobile-board-list="queue:needs-you"]', { timeout: 10_000 })
    // Finished tapped while already empty: the reader asked to see it, so it stays and says so.
    await pick("finished")
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.equal((await shown()).list, "queue:finished", "a tapped empty segment stays picked")
    assert.equal(await page.evaluate(() => document.querySelector("[data-empty-band]")?.textContent), "Nothing finished.")
    // …until the reader leaves: a reload on it lands on the first segment with rows.
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector('[data-mobile-board-list="queue:needs-you"]')
      .catch(() => assert.fail("a reload on an emptied segment did not land on Needs you"))
    await page.tap('[data-mobile-tab="working"]')
    await page.tap('[data-mobile-working-view="done"]')
    await page.waitForSelector('[data-mobile-board-list="working:done"]')
    const done = await page.evaluate(() => new Set([...document.querySelectorAll<HTMLElement>("[data-mobile-thread-row]")].map((el) => el.dataset.mobileThreadRow)).size)
    assert.ok(done >= finished.length, `the Done list holds the ${finished.length} marked threads (${done} rows)`)
    const inDone = await page.evaluate((ids) => ids.filter((id) => document.querySelector(`[data-mobile-thread-row="${CSS.escape(id)}"]`)).length, finished)
    assert.equal(inDone, finished.length, "every marked thread is in Done")

    // The picked list survives a reload.
    await page.tap('[data-mobile-tab="queue"]')
    await pick("resting")
    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector('[data-mobile-board-list="queue:resting"]')
      .catch(() => assert.fail("a reload did not keep Resting"))

    // A project row showing asks opens its board on the Queue's Needs you, where those asks are, not on the
    // Resting the reader last picked (lib/phoneTabMemory ASKS_LANDING). A project with rows in Resting, or
    // settledView would leave an empty Resting for Needs you anyway and the check would prove nothing.
    const resting = await page.evaluate(() => [...new Set([...document.querySelectorAll<HTMLElement>("[data-mobile-board-list] [data-mobile-row-project]")]
      .map((el) => el.dataset.mobileRowProject!))])
    await page.tap('[data-mobile-tab="projects"]')
    const withAsks = await page.waitForFunction((slugs) => slugs.find((slug) => document.querySelector(`[data-mobile-project-row="${CSS.escape(slug)}"] [data-mobile-project-counts]`)), {}, resting)
      .then((handle) => handle.jsonValue() as Promise<string>)
      .catch(() => assert.fail(`no project with rests also shows asks (${resting.join(", ")}); seed more`))
    await page.tap(`[data-mobile-project-row="${withAsks}"]`)
    await page.waitForFunction((slug) => location.pathname === `/project/${slug}`, {}, withAsks)
    await page.waitForSelector('[data-mobile-board-list="queue:needs-you"]')
      .catch(() => assert.fail(`${withAsks}'s row showed asks, and its board did not open on Needs you`))

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
