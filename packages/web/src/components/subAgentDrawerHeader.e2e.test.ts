import assert from "node:assert/strict"
import test from "node:test"

// THE SUB-AGENT DRAWER'S HEADER reads like a thread header: "Last active · ◔ context" under the name,
// and at the far right how the run ended when it was stopped or failed; a clean finish leaves it empty.
// It carries no stop (2026-12-04): the reader tells the worker. Driven off subagent-steer-fixture.html, whose mocked RPC
// answers are the router's own shape.
//
//   FRIZZ_SUBAGENT_DRAWER_HEADER_E2E_URL=http://127.0.0.1:<vite port> nub run test <this file>
// or `nub run test:e2e -- <this file>`, which boots the vite itself.
const baseUrl = process.env.FRIZZ_SUBAGENT_DRAWER_HEADER_E2E_URL

test("the sub-agent drawer states its facts in the header and offers no stop", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  const errors: string[] = []
  try {
    const open = async (state: string, width = 1200) => {
      const page = await browser.newPage()
      page.on("console", (message) => {
        if (message.type() === "error" && !/404|favicon/i.test(message.text())) errors.push(message.text())
      })
      page.on("pageerror", (error) => errors.push(String(error)))
      await page.setViewport({ width, height: 800, deviceScaleFactor: 1 })
      await page.goto(`${baseUrl}/subagent-steer-fixture.html?state=${state}`, { waitUntil: "domcontentloaded" })
      await page.evaluate(() => { document.documentElement.dataset.font = "sans" })
      await (await page.waitForSelector("[data-open-drawer]"))!.click()
      await page.waitForSelector("[data-subagent-header-facts] [data-context-meter]")
      // The sheet slides in over 200ms; a click mid-slide has no stable point to land on.
      await new Promise((resolve) => setTimeout(resolve, 300))
      return page
    }
    const header = (page: Awaited<ReturnType<typeof open>>) => page.$eval("[data-subagent-header]", (element) => ({
      text: (element as HTMLElement).innerText,
      height: element.getBoundingClientRect().height,
      // Controls past the title group (close, name, facts): none, on a running child and a finished one.
      buttons: [...element.querySelectorAll("button")].filter((button) => !element.firstElementChild!.contains(button)).length,
      outcome: element.querySelector("[data-subagent-outcome]")?.getAttribute("data-subagent-outcome") ?? null,
    }))

    const running = await open("rich")
    const live = await header(running)
    assert.match(live.text, /Last active \d+s ago/)
    assert.match(live.text, /14% context/, "71,733 of 500,000 tokens")
    assert.equal(live.buttons, 0, "a running child's bar offers no stop")
    assert.equal(live.outcome, null)
    assert.equal(live.height, 48, "one pane-header row")
    assert.equal(await running.$("[data-subagent-lifecycle-footer]"), null, "no lifecycle footer under the prompt box")

    const narrow = await header(await open("rich", 760))
    assert.equal(narrow.height, 48)

    // On a phone the sheet is the whole screen and wears the phone's bar (ui/SheetHeader, since
    // 2026-11-19): the thread header's own 56px, the facts on a second line under the title.
    const phone = await header(await open("rich", 430))
    assert.equal(phone.height, 56, "the phone thread header's height")
    assert.equal(phone.buttons, 0)
    assert.match(phone.text, /Last active \d+s ago/)

    // A stop or a failure states itself at the far right; a clean finish, which the transcript's own last
    // message already says, leaves it empty.
    for (const [state, outcome] of [["stopped", "killed"], ["failed", "failed"], ["settled", null]] as const) {
      const settled = await header(await open(state))
      assert.equal(settled.outcome, outcome, `${state}: outcome readout`)
      assert.equal(settled.buttons, 0, `${state}: the outcome is a reading, not a control`)
    }

    // A running child that cannot be steered says why in its footer.
    const codex = await open("note-codex")
    assert.match(await codex.$eval("[data-subagent-steer-note]", (element) => (element as HTMLElement).innerText), /Codex runs its sub-agents/)

    assert.deepEqual(errors, [], `browser console/page errors: ${errors.join("\n")}`)
  } finally {
    await browser.close()
  }
})
