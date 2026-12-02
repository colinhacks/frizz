import assert from "node:assert/strict"
import test from "node:test"

// Runtime coverage for a REGISTERED `multi` over a LONG option list. The `ask` tool's option count
// carried `.max(8)` until 2026-09-03 (maintainer: "allow arbitrary numbers of options"), so nothing past
// eight had ever reached the card. Options are lettered, so past `Z.` they run into `AA.`. The
// fixture's `?wide=1` is thirty options; this drives the real card end
// to end — every chip toggled, the prompt box's Send, the payload the worker would receive — so the answer that
// picks the whole list is OBSERVED rather than inferred from the schema alone. Skipped unless a Vite
// URL serving the fixtures is provided (same pattern as the other *.e2e.test.ts here): start `vite` in
// packages/web and set FRIZZ_REGISTERED_QUESTION_WIDE_E2E_URL to its origin.
const baseUrl = process.env.FRIZZ_REGISTERED_QUESTION_WIDE_E2E_URL

async function launch() {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  await page.setViewport({ width: 900, height: 2400, deviceScaleFactor: 2 })
  const errors: string[] = []
  page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
  page.on("pageerror", (e) => errors.push(String(e)))
  return { browser, page, errors }
}

const CARD = "[data-question-id='qst_0006ffff']"
const OPTION = `${CARD} [data-question-option]`

test("a registered multi over thirty options letters every row past Z, toggles every chip, and sends all thirty", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { browser, page, errors } = await launch()
  try {
    await page.goto(`${baseUrl}/registered-question-fixture.html?wide=1`, { waitUntil: "networkidle0" })
    await page.waitForSelector(OPTION)

    // All thirty rows render, in order, keyed `A`…`Z` and then `AA`…`AD`.
    const rows = await page.$$eval(OPTION, (ns) => ns.map((n) => `${n.querySelector("[data-option-key]")!.textContent} ${n.querySelector("[id]")!.textContent}`.replace(/\s+/g, " ").trim()))
    assert.equal(rows.length, 30)
    assert.match(rows[0], /^A Finding 1\b/)
    assert.match(rows[8], /^I Finding 9\b/)
    assert.match(rows[25], /^Z Finding 26\b/)
    assert.match(rows[26], /^AA Finding 27\b/)
    assert.match(rows[29], /^AD Finding 30\b/)

    // The card's writes are echoed onto the window by the fixture; collect them before anything is sent.
    await page.evaluate(() => {
      ;(window as unknown as { __rpc: unknown[] }).__rpc = []
      window.addEventListener("fixture-rpc", (e) => {
        ;(window as unknown as { __rpc: unknown[] }).__rpc.push((e as CustomEvent).detail)
      })
    })

    // Toggle every chip. A chip is a row whose stretched, empty button takes the click.
    await page.$$eval(OPTION, (ns) => { for (const n of ns) (n.querySelector("button") as HTMLButtonElement).click() })
    const selected = await page.$$eval(OPTION, (ns) => ns.flatMap((n, i) => (n.classList.contains("bg-selection") ? [i] : [])))
    assert.deepEqual(selected, Array.from({ length: 30 }, (_, i) => i), "every one of the thirty rows wears the selection border")

    // The answers leave through the prompt box's own Send (the card has no "Send answers" of its own
    // since 2026-10-11): white because something is staged, although nothing is typed.
    assert.equal(await page.$("[data-send-answers]"), null, "the card draws no send of its own beside a prompt box")
    assert.equal(await page.$eval("[data-send]", (el) => (el as HTMLButtonElement).disabled), false)
    await page.click("[data-send]")
    await page.waitForFunction(() => (window as unknown as { __rpc: unknown[] }).__rpc.length === 1, { timeout: 10_000 })
    const calls = await page.evaluate(() => (window as unknown as {
      __rpc: Array<{ rpc: string; body: { message?: string; answers?: Array<{ questionId: string; question: string; chosen: string[] }> } }>
    }).__rpc)
    assert.equal(calls[0].rpc, "followUp")
    assert.equal(calls[0].body.message, "", "nothing was typed, so the answers travel alone")
    const answer = calls[0].body.answers?.[0]
    assert.equal(answer?.questionId, "qst_0006ffff")
    // The payload carries the worker's OWN labels — thirty of them, in option order — not the numbered
    // chip text. `chosen` carried the same `.max(8)` the options did and had to go with it.
    assert.deepEqual(answer?.chosen, Array.from({ length: 30 }, (_, i) => `Finding ${i + 1}`))

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
