import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import test from "node:test"

// CLICK A THREAD, PRESS ENTER (maintainer 2026-12-04). A sidebar click puts the caret in the pane's prompt box (lib/threadPane
// openThreadFocused), and Enter in that empty box presses the button the rest draws (lib/sendScope
// RecommendedActionHandle): the done card's Mark as done files the thread, the awaiting card's Snooze parks
// it until activity. Shift+Enter stays a newline. A dismissal that brings up the next thread puts the caret
// in its prompt box too (lib/threadPane advanceFrom; maintainer 2026-12-09), so a queue of finished threads empties one Enter at a time.
// Enter presses the same button with the focus in the transcript, or nowhere, while the box is empty
// (2026-12-18, lib/sendNowKey); words waiting in the box, or a focused control, keep it from pressing.
//
// Real server, real tailer, real board; the workers are simulated by the transcripts the seeds write:
//   nub scripts/adhoc-stack.mjs --port=<port> > /tmp/stack.log 2>&1 &      # its json line names `home`
//   FRIZZ_EMPTY_ENTER_E2E_URL=http://127.0.0.1:<port> FRIZZ_EMPTY_ENTER_E2E_HOME=<home> nub run test <this file>
const baseUrl = process.env.FRIZZ_EMPTY_ENTER_E2E_URL?.replace(/\/$/, "")
const home = process.env.FRIZZ_EMPTY_ENTER_E2E_HOME

type BoardThread = { id: string; sessionId?: string; state?: string; snooze?: { kind: string }; runtime?: string; needsYou?: boolean; awaitingBackground?: boolean }

test("a clicked thread focuses its prompt box, and Enter there presses Mark as done or Snooze", { skip: !baseUrl || !home, timeout: 400_000 }, async () => {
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
  // A second finished thread in the queue, so the first Enter has a next one to bring up.
  await api.mutate("setThreadState", { slug: "done-thread", state: "open" })
  const board = async () => (await api.query("board") as { threads: BoardThread[] }).threads
  const until = async (what: string, check: (threads: BoardThread[]) => boolean) => {
    for (let i = 0; i < 80; i++) {
      if (check(await board())) return
      await new Promise((r) => setTimeout(r, 250))
    }
    assert.fail(`timed out waiting for ${what}: ${JSON.stringify((await board()).map(({ id, state, snooze, runtime }) => ({ id, state, snooze, runtime })))}`)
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

    // Brought up by the queue, not clicked: the caret is already in the box.
    const arrives = async (slug: string, what: string) => {
      await page.waitForFunction((s) => new URLSearchParams(location.search).get("thread") === s, { timeout: 10_000 }, slug)
      await page.waitForFunction(() => {
        const box = document.activeElement
        return box instanceof HTMLTextAreaElement && box.closest("[data-thread-chat-footer]") !== null
      }, { timeout: 5_000 }).catch(() => {})
      assert.ok(await promptFocused(), what)
    }

    // The done card's Mark as done, on the first of the two finished threads in the queue.
    const rows = await page.$$eval("[data-sidebar-item]", (els) => els.map((el) => el.getAttribute("data-sidebar-item")))
    const [firstDone, secondDone] = rows.filter((slug): slug is string => slug === "open-thread" || slug === "done-thread")
    assert.ok(firstDone && secondDone, `both finished threads are in the queue: ${JSON.stringify(rows)}`)
    await open(firstDone, "[data-thread-chat-footer] textarea")
    // The header's check and the card's copy: only the card's is the recommendation.
    await page.waitForFunction(() => document.querySelectorAll("button[aria-label='Mark as done']").length >= 2, { timeout: 10_000 })
    // Shift+Enter is still a newline, and files nothing.
    await page.keyboard.down("Shift")
    await page.keyboard.press("Enter")
    await page.keyboard.up("Shift")
    await new Promise((r) => setTimeout(r, 1000))
    assert.notEqual(find(await board(), firstDone)?.state, "archived", "Shift+Enter filed nothing")
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).value), "\n", "it typed a newline")
    await page.keyboard.press("Backspace")
    await page.keyboard.press("Enter")
    await until(`${firstDone} filed as done`, (threads) => find(threads, firstDone)?.state === "archived")
    // The queue moves on to the other finished thread with the caret in its box, and the next Enter files that
    // one too, with no click in between; then on to the parked thread, the caret still in the box.
    await arrives(secondDone, "Mark as done puts the caret in the next thread's prompt box")
    await page.waitForFunction(() => document.querySelectorAll("button[aria-label='Mark as done']").length >= 2, { timeout: 10_000 })
    await page.keyboard.press("Enter")
    await until(`${secondDone} filed as done by a second Enter`, (threads) => find(threads, secondDone)?.state === "archived")
    await arrives("timer-park", "a second Mark as done puts the caret in the next prompt box too")

    // The awaiting card's Snooze.
    await open("timer-park", "[data-awaiting-snooze] button")
    assert.equal(find(await board(), "timer-park")?.snooze?.kind === "activity", false, "not snoozed before Enter")
    // …BUT NOT WHILE A QUESTION IS OPEN (maintainer 2026-12-07). The worker asks with its timers still armed, so the
    // resting card keeps its Snooze under the question card, and Enter in the empty box leaves both alone.
    const asked = await api.mutate("ask", { slug: "timer-park", questions: [{ question: "Ship the timer change now?", kind: "question", options: [{ label: "Ship it" }, { label: "Hold it" }] }] }) as { registered: { id: string }[] }
    const questionId = asked.registered[0].id
    await page.waitForSelector(`[data-question-id='${questionId}']:not([data-settled-question])`, { timeout: 20_000 })
    await page.waitForSelector("[data-awaiting-snooze] button", { timeout: 5_000 })
    await page.focus("[data-thread-chat-footer] textarea")
    await page.keyboard.press("Enter")
    await new Promise((r) => setTimeout(r, 1500))
    assert.notEqual(find(await board(), "timer-park")?.snooze?.kind, "activity", "Enter over an open question snoozed nothing")
    // With nothing to send and nothing to press, Enter is the textarea's own newline, as on any rest.
    await page.keyboard.press("Backspace")
    // Withdrawn, the Snooze is the rest's recommendation again.
    await api.mutate("unask", { slug: "timer-park", id: questionId })
    await page.waitForFunction((id) => !document.querySelector(`[data-question-id='${id}']:not([data-settled-question])`), { timeout: 20_000 }, questionId)
    await page.focus("[data-thread-chat-footer] textarea")
    await page.keyboard.press("Enter")
    await until("timer-park snoozed until activity", (threads) => find(threads, "timer-park")?.snooze?.kind === "activity")

    // FROM THE TRANSCRIPT. A click on the conversation takes the focus off the box.
    const focusTag = () => page.evaluate(() => document.activeElement?.matches("[data-drawer-transcript-scroll]") ? "transcript" : document.activeElement === document.body ? "page" : document.activeElement?.tagName ?? "none")
    const clickTranscript = async () => {
      await page.click("[data-drawer-transcript-scroll]", { offset: { x: 4, y: 200 } })
      assert.equal(await focusTag(), "transcript", "a click in the transcript focuses it")
    }
    const reopen = async (slug: string) => {
      await api.mutate("setThreadState", { slug, state: "open" })
      await until(`${slug} reopened`, (threads) => find(threads, slug)?.state !== "archived")
      await open(slug, "[data-thread-chat-footer] textarea")
      await page.waitForFunction(() => document.querySelectorAll("button[aria-label='Mark as done']").length >= 2, { timeout: 10_000 })
    }
    await reopen(firstDone)
    // Words waiting in the box are not answered with a Mark as done.
    await page.keyboard.type("one more thing")
    await clickTranscript()
    await page.keyboard.press("Enter")
    await new Promise((r) => setTimeout(r, 1000))
    assert.notEqual(find(await board(), firstDone)?.state, "archived", "Enter over a draft filed nothing")
    assert.equal(await page.$eval("[data-thread-chat-footer] textarea", (el) => (el as HTMLTextAreaElement).value), "one more thing", "and the draft is still there")
    await page.click("[data-thread-chat-footer] textarea", { count: 3 })
    await page.keyboard.press("Backspace")
    // A focused control's Enter is its own.
    await page.focus("[data-thread-surface] [data-thread-chat-footer] button")
    await page.keyboard.press("Enter")
    await new Promise((r) => setTimeout(r, 1000))
    assert.notEqual(find(await board(), firstDone)?.state, "archived", "Enter on a focused button filed nothing")
    await page.keyboard.press("Escape")
    await clickTranscript()
    await page.keyboard.press("Enter")
    await until(`${firstDone} filed as done from its transcript`, (threads) => find(threads, firstDone)?.state === "archived")
    // With nothing focused at all.
    await reopen(secondDone)
    await page.evaluate(() => (document.activeElement as HTMLElement).blur())
    assert.equal(await focusTag(), "page")
    await page.keyboard.press("Enter")
    await until(`${secondDone} filed as done with nothing focused`, (threads) => find(threads, secondDone)?.state === "archived")
    // The awaiting card's Snooze.
    await api.mutate("setThreadSnooze", { slug: "timer-park", sessionId: find(await board(), "timer-park")!.sessionId!, until: null })
    await until("timer-park back in the queue", (threads) => find(threads, "timer-park")?.snooze === undefined)
    await open("timer-park", "[data-awaiting-snooze] button")
    await clickTranscript()
    await page.keyboard.press("Enter")
    await until("timer-park snoozed from its transcript", (threads) => find(threads, "timer-park")?.snooze?.kind === "activity")

    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
  }
})
