import assert from "node:assert/strict"
import test from "node:test"

// Run with nub run test:e2e -- packages/web/src/components/mcpSignIn.e2e.test.ts
const baseUrl = process.env.FRIZZ_MCP_SIGN_IN_E2E_URL

test("MCP sign-in navigates the original click's tab without giving the provider an opener or referrer", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ ignoreDefaultArgs: ["--disable-popup-blocking"] })
  try {
    const page = await browser.newPage()
    await page.setRequestInterception(true)
    const isStart = (req: import("puppeteer").HTTPRequest) => new URL(req.url()).pathname.endsWith("/rpc/mcpSignIn")
    page.on("request", (req) => {
      if (!isStart(req)) void req.continue()
    })
    await page.goto(`${baseUrl}/status-row-fixture.html?plugattention`, { waitUntil: "networkidle0" })
    await page.click("[data-mcp-plug]")
    const signIn = '[data-mcp-row="linear"] .mcp-btn-primary'
    await page.waitForSelector(signIn)

    // Hold the RPC until the blank tab exists. A second window.open after the await can work in
    // automation even when a user's browser blocks it, so follow that FIRST tab all the way.
    const before = new Set(browser.targets())
    const start = page.waitForRequest(isStart)
    await page.click(signIn)
    const request = await start
    const target = await browser.waitForTarget((t) => t.type() === "page" && !before.has(t))
    const tab = await target.page()
    assert.ok(tab)
    assert.equal(await tab.evaluate(() => window.opener === null), true)
    const authUrl = `${baseUrl}/favicon.svg?authorize=1`
    const navigation = tab.waitForNavigation({ timeout: 5000 })
    await request.respond({
      contentType: "application/json",
      body: JSON.stringify({ result: { attemptId: "test", authUrl, state: "waiting" } }),
    })
    await navigation
    assert.equal(tab.url(), authUrl)
    assert.deepEqual(await tab.evaluate(() => [window.opener === null, document.referrer]), [true, ""])
    await page.waitForSelector("[data-mcp-signin] a")
    assert.equal(await page.$eval("[data-mcp-signin] a", (a) => a.getAttribute("href")), authUrl)
    assert.equal(browser.targets().filter((t) => t.type() === "page" && !before.has(t)).length, 1)
  } finally {
    await browser.close()
  }
})
