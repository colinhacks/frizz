import assert from "node:assert/strict"
import test from "node:test"

// THE RECEIPT JUMPS TO THE CARD IT ANSWERED (AnswersCard answeredCardFor). A worker may ask an id again
// once it is answered, so two answered cards can carry it: the reply under the second must ring the
// second, never the first (Pullfrog on colinhacks/frizz#172). A card with that id in another thread
// surface on the page is never the target, and a reply with no card above it opens its answers in place.
// Driven on answers-receipt-fixture.html:
//   cd packages/web && nubx vite --port 5236 --strictPort &
//   FRIZZ_ANSWERS_RECEIPT_E2E_URL=http://localhost:5236 nub run test packages/web/src/components/answersReceipt.e2e.test.ts
const baseUrl = process.env.FRIZZ_ANSWERS_RECEIPT_E2E_URL

test("a receipt rings the answered card it answered, the nearest with its id in its own thread", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
    await page.goto(`${baseUrl}/answers-receipt-fixture.html`, { waitUntil: "networkidle0" })
    await page.waitForSelector("[data-answers-receipt]")

    const tap = (reply: string) => page.evaluate(async (id) => {
      // The last tap's ring is still fading; only this tap's counts.
      for (const n of document.querySelectorAll("[data-question-flash]")) n.removeAttribute("data-question-flash")
      const button = document.querySelector<HTMLElement>(`[data-frizz-msg="${id}"] [data-answers-receipt]`)!
      button.click()
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      return {
        rung: [...document.querySelectorAll("[data-question-flash]")].map((n) => n.getAttribute("data-fixture-card")),
        opened: !!document.querySelector(`[data-frizz-msg="${id}"] [data-answers-list]`),
        arrow: button.getAttribute("aria-expanded") === null,
      }
    }, reply)

    assert.deepEqual(await tap("r1"), { rung: ["first-ask"], opened: false, arrow: true }, "the first reply, its own ask")
    assert.deepEqual(await tap("r2"), { rung: ["second-ask"], opened: false, arrow: true }, "the second reply, the second ask with that id, past the nearer unrelated card")
    const last = await tap("r3")
    assert.deepEqual([last.opened, last.arrow], [true, false], "a reply with no card of its own opens its answers in place")
    assert.ok(!last.rung.includes("other-thread"), "another thread's card is never the target")
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
