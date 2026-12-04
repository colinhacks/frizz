import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import test from "node:test"

// CLICK A THREAD, PRESS ENTER (maintainer 2026-12-04: "when you click on a thread the prompt box should
// automatically focus and if you hit enter in the prompt box when there is a recommendation like a mark as
// done or a snooze button then pressing enter even with an empty prompt box … should accept that
// recommendation"). A sidebar click puts the caret in the pane's prompt box (lib/threadPane
// openThreadFocused), and Enter in that empty box presses the button the rest draws (lib/sendScope
// RecommendedActionHandle): the done card's Mark as done files the thread, the awaiting card's Snooze parks
// it until activity. Shift+Enter stays a newline.
//
// Real server, real tailer, real board; the workers are simulated by the transcripts the seeds write:
//   nub scripts/adhoc-stack.mjs --port=<port> > /tmp/stack.log 2>&1 &      # its json line names `home`
//   FRIZZ_EMPTY_ENTER_E2E_URL=http://127.0.0.1:<port> FRIZZ_EMPTY_ENTER_E2E_HOME=<home> nub run test <this file>
const baseUrl = process.env.FRIZZ_EMPTY_ENTER_E2E_URL?.replace(/\/$/, "")
const home = process.env.FRIZZ_EMPTY_ENTER_E2E_HOME

type BoardThread = { id: string; state?: string; bgSnoozed?: boolean; runtime?: string; needsYou?: boolean; awaitingBackground?: boolean }

test("a clicked thread focuses its prompt box, and Enter there presses Mark as done or Snooze", { skip: !baseUrl || !home, timeout: 180_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const first = await api.query("board") as { projectDir: string; projectSlug: string }
  const env = { ...process.env }
  delete env.NODE_COMPAT
  const seed = (script: string, args: string[]) =>
    execFileSync("nub", [fileURLToPath(new URL(`../../../../scripts/${script}`, import.meta.url)), ...args], { env, stdio: "inherit" })
  const port = new URL(baseUrl!).port
  seed("seed-done-thread.mjs", [`--home=${home}`, `--port=${port}`, `--cwd=${first.projectDir}`])
  seed("seed-timer-park.mjs", [`--home=${home}`, `--port=${port}`, `--cwd=${first.projectDir}`])
  const board = async () => (await api.query("board") as { threads: BoardThread[] }).threads
  const until = async (what: string, check: (threads: BoardThread[]) => boolean) => {
    for (let i = 0; i < 80; i++) {
      if (check(await board())) return
      await new Promise((r) => setTimeout(r, 250))
    }
    assert.fail(`timed out waiting for ${what}: ${JSON.stringify((await board()).map(({ id, state, bgSnoozed, runtime }) => ({ id, state, bgSnoozed, runtime })))}`)
  }
  const find = (threads: BoardThread[], slug: string) => threads.find((t) => t.id === slug)
  await until("the seeded rests", (threads) =>
    find(threads, "open-thread")?.runtime !== undefined && find(threads, "timer-park")?.awaitingBackground === true)

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.goto(`${baseUrl}/project/${first.projectSlug}`, { waitUntil: "networkidle2" })
    const promptFocused = () => page.evaluate(() => {
      const box = document.activeElement
      return box instanceof HTMLTextAreaElement && box.closest("[data-thread-chat-footer]") !== null
    })
    const open = async (slug: string, ready: string) => {
      const row = `[data-sidebar-item="${slug}"]`
      await page.waitForSelector(row, { timeout: 20_000 })
      await page.click(row)
      await page.waitForSelector(ready, { timeout: 20_000 })
      await page.waitForFunction(() => {
        const box = document.activeElement
        return box instanceof HTMLTextAreaElement && box.closest("[data-thread-chat-footer]") !== null
      }, { timeout: 5_000 }).catch(() => {})
      assert.ok(await promptFocused(), `clicking ${slug} puts the caret in its prompt box`)
    }

    // The done card's Mark as done.
    await open("open-thread", "[data-thread-chat-footer] textarea")
    // The header's check and the card's copy: only the card's is the recommendation.
    await page.waitForFunction(() => document.querySelectorAll("button[aria-label='Mark as done']").length >= 2, { timeout: 10_000 })
    // Shift+Enter is still a newline, and files nothing.
    await page.keyboard.down("Shift")
    await page.keyboard.press("Enter")
    await page.keyboard.up("Shift")
    await new Promise((r) => setTimeout(r, 1000))
    assert.notEqual(find(await board(), "open-thread")?.state, "archived", "Shift+Enter filed nothing")
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).value), "\n", "it typed a newline")
    await page.keyboard.press("Backspace")
    await page.keyboard.press("Enter")
    await until("open-thread filed as done", (threads) => find(threads, "open-thread")?.state === "archived")

    // The awaiting card's Snooze.
    await open("timer-park", "[data-awaiting-snooze] button")
    assert.equal(find(await board(), "timer-park")?.bgSnoozed === true, false, "not snoozed before Enter")
    await page.keyboard.press("Enter")
    await until("timer-park snoozed until activity", (threads) => find(threads, "timer-park")?.bgSnoozed === true)

    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
  }
})
