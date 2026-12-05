import assert from "node:assert/strict"
import test from "node:test"

const baseUrl = process.env.FRIZZ_SUBAGENT_STEER_VISIBILITY_E2E_URL
const screenshotBase = process.env.FRIZZ_SUBAGENT_STEER_VISIBILITY_SCREENSHOT

test("the sub-agent drawer shows native follow-up arrivals and exact Frizz-authored steers", {
  skip: !baseUrl,
  timeout: 60_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const page = await browser.newPage()
  const errors: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error" && !/404|favicon/i.test(message.text())) errors.push(message.text())
  })
  page.on("pageerror", (error) => errors.push(String(error)))

  try {
    await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 })
    // The running-child drawer intentionally refetches its transcript, so "networkidle0" can never
    // be the readiness signal. The fixture's own button + transcript column are the convergence points.
    await page.goto(`${baseUrl}/subagent-steer-fixture.html?state=rich`, { waitUntil: "domcontentloaded" })
    const opener = await page.waitForSelector("[data-open-drawer]")
    await opener!.click()
    await page.waitForSelector("[data-transcript-column]")

    const transcript = await page.$eval("[data-transcript-column]", (element) => (element as HTMLElement).innerText)
    assert.match(transcript, /Follow-up instructions received\. Codex encrypted the message body, so Frizz can't display it\./)
    assert.match(transcript, /Focus the second pass on the queue divider semantics\./)
    assert.match(transcript, /Check the storage deletion path too, then rerun the focused tests\./)
    assert.ok(
      transcript.indexOf("Follow-up instructions received") < transcript.indexOf("I received the follow-up"),
      "the arrival marker stays at its real point in the child's timeline",
    )
    assert.ok(
      transcript.indexOf("I received the follow-up") < transcript.indexOf("Focus the second pass"),
      "the exact Frizz-authored steer stays after the response to the native follow-up",
    )
    assert.ok(
      transcript.indexOf("Focus the second pass") < transcript.indexOf("Check the storage deletion path"),
      "the provider-recorded Claude steer keeps its own chronological position",
    )
    for (const font of ["sans", "mono"] as const) {
      await page.evaluate((value) => { document.documentElement.dataset.font = value }, font)
      for (const viewport of [
        { label: "desktop", width: 1200, height: 900, deviceScaleFactor: 1 },
        { label: "narrow", width: 430, height: 850, deviceScaleFactor: 2 },
      ]) {
        await page.setViewport(viewport)
        // A resize recomputes the responsive sheet width while its 200ms slide transform is live.
        // Inspect and capture only the settled product; otherwise an internally non-overflowing column
        // can still be photographed halfway off-screen and make a broken-looking shot pass.
        await new Promise((resolve) => setTimeout(resolve, 250))
        const panel = await page.$eval(".frizz-sheet-panel", (element) => {
          const rect = element.getBoundingClientRect()
          return { left: rect.left, right: rect.right, viewport: window.innerWidth }
        })
        assert.ok(panel.left >= -1, `${font} ${viewport.label} sheet begins ${-panel.left}px off-screen`)
        assert.ok(Math.abs(panel.right - panel.viewport) <= 1, `${font} ${viewport.label} sheet ends at ${panel.right}px in a ${panel.viewport}px viewport`)
        const overflow = await page.$eval("[data-transcript-column]", (column) => column.scrollWidth - column.clientWidth)
        assert.ok(overflow <= 1, `${font} drawer transcript overflows its ${viewport.label} column by ${overflow}px`)
        // Below the phone breakpoint the steer box is the thread's phone bar, not the desktop box: a 16px
        // field iOS does not zoom into, and the profile in the phone chip's sentence case.
        const box = await page.$eval("[data-subagent-steer]", (steer) => ({
          bar: steer.querySelector('[data-phone-composer="bar"]') !== null,
          fieldPx: parseFloat(getComputedStyle(steer.querySelector("textarea")!).fontSize),
        }))
        assert.equal(box.bar, viewport.label === "narrow", `${font} ${viewport.label}: phone bar drawn`)
        if (viewport.label === "narrow") assert.ok(box.fieldPx >= 16, `${font} narrow: steer field is ${box.fieldPx}px, which iOS zooms into`)
        if (screenshotBase) await page.screenshot({ path: `${screenshotBase}-${font}-${viewport.label}.png` })
      }
    }
    // The phone bar's Send delivers what was typed, to the child this drawer opened (the loop ends narrow).
    const typed = "Skip the storage path for now."
    // The fixture answers RPCs inside the page's own `fetch`, so nothing reaches the network: record the call there.
    await page.evaluate(() => {
      const answer = window.fetch
      window.fetch = (input, init) => {
        if (String(input instanceof Request ? input.url : input).endsWith("/rpc/subAgentSteer")) {
          (window as unknown as { __steer?: string }).__steer = String(init?.body ?? "")
        }
        return answer(input, init)
      }
    })
    await page.click("[data-subagent-steer] textarea")
    await page.keyboard.type(typed)
    await page.click("[data-subagent-steer] [data-phone-send]")
    const body = await page.waitForFunction(() => (window as unknown as { __steer?: string }).__steer, { timeout: 5000 })
    const sent = JSON.parse(String(await body.jsonValue())) as { slug?: string; id?: string; message?: string }
    assert.deepEqual({ slug: sent.slug, id: sent.id, message: sent.message }, { slug: "steer-fixture", id: "toolu_child_01", message: typed })
    assert.deepEqual(errors, [], `browser console/page errors: ${errors.join("\n")}`)
  } finally {
    await browser.close()
  }
})
