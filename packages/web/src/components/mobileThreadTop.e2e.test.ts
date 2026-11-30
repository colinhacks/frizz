import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import test from "node:test"

// A TAP ON THE PHONE HEADER'S TITLE SCROLLS THE THREAD TO ITS TOP (lib/transcriptTop). iOS's tap on the
// status bar scrolls only the page's own scroll, and the phone's transcript is a panel inside the page, so
// the header stands in for it. The scroll is the reader's: the thread stays at the top after it, rather
// than being taken back to where it was.
//
// A long thread from scripts/seed-open-landing.mjs, on an isolated adhoc-stack. Never point at a live board:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> > /tmp/stack.log 2>&1 &   # its json line names `home`
//   FRIZZ_THREAD_TOP_E2E_URL=http://127.0.0.1:<port> FRIZZ_THREAD_TOP_E2E_HOME=<home> nub --test <this file>
const baseUrl = process.env.FRIZZ_THREAD_TOP_E2E_URL
const home = process.env.FRIZZ_THREAD_TOP_E2E_HOME

test("a tap on the phone header's title scrolls the thread to its top, and it stays there", { skip: !baseUrl || !home, timeout: 180_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const first = await api.query("board") as { projectDir: string; projectSlug: string }
  const env = { ...process.env }
  delete env.NODE_COMPAT
  execFileSync("nub", [new URL("../../../../scripts/seed-open-landing.mjs", import.meta.url).pathname, home!, first.projectDir], { env, encoding: "utf8" })
  for (let i = 0; i < 120; i++) {
    const board = await api.query("board") as { threads: { id: string; snoozedUntil?: string | null }[] }
    if (board.threads.some((t) => t.id === "land-snoozed" && t.snoozedUntil)) break
    await new Promise((r) => setTimeout(r, 250))
  }

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/project/${first.projectSlug}?thread=land-snoozed`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-thread-heading]", { visible: true })
    const scrollTop = () => page.$eval("[data-drawer-transcript-scroll]", (el) => el.scrollTop)
    await page.waitForFunction(() => (document.querySelector("[data-drawer-transcript-scroll]")?.scrollTop ?? 0) > 400, { timeout: 15_000 })

    await page.tap("[data-mobile-thread-heading]")
    await page.waitForFunction(() => document.querySelector("[data-drawer-transcript-scroll]")!.scrollTop === 0, { timeout: 3_000 })
    await new Promise((r) => setTimeout(r, 1_500))
    assert.equal(await scrollTop(), 0, "the thread stays at its top after the tap")

    // The ← beside the title is its own control: a tap there leaves the thread rather than scrolling it.
    await page.$eval("[data-drawer-transcript-scroll]", (el) => { el.scrollTop = 600 })
    await page.tap("[data-mobile-thread-back]")
    await page.waitForFunction(() => !document.querySelector("[data-mobile-thread-header]"), { timeout: 5_000 })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
