import assert from "node:assert/strict"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"

// FEEDBACK ON AN AGENT'S HTML PAGE, END TO END (components/PageFeedbackPage.tsx, server page-bridge.ts): a
// linked page opens in a tab of its own, takes a comment on a passage and one on an element, and its feedback
// boxes are filled in; the worker rewrites the file and all of it is still there; the thread's prompt box
// counts it; and Send on the page carries the lot, read back from the WORKER's own transcript. All of it is
// opt-in (Settings.interactivePages): off, the same link is the plain file, and a report takes no comments. On,
// a page takes comments only where it asked for them.
//
// Real server, real broker, real delivery; the worker is the scripted one, so nothing signs in:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_PAGE_FEEDBACK_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
// FRIZZ_PAGE_FEEDBACK_E2E_SHOTS=<dir> also writes the screenshots a visual review reads.
const baseUrl = process.env.FRIZZ_PAGE_FEEDBACK_E2E_URL
const shots = process.env.FRIZZ_PAGE_FEEDBACK_E2E_SHOTS

type Page = import("puppeteer").Page
type Frame = import("puppeteer").Frame

const pageHtml = (above = "") => `<!doctype html><html><head><meta charset="utf-8"><title>Three options</title>
<style>body { font: 16px/1.5 system-ui; margin: 0; padding: 40px 32px 1200px; max-width: 760px } section { margin: 28px 0 } button { font: inherit; padding: 10px 16px } [data-feedback] { display: block } input[data-feedback] { display: inline }</style></head>
<body><h1>Three options</h1>${above}
<section><h2>Option A</h2><p id="a">The total stays inside the button, so it reads as one thing.</p><button>Pay $42.00</button></section>
<section><h2>Option B</h2><p>Quiet beside the order summary.</p><button class="b">Pay $42.00</button></section>
<section><h2>Your call</h2>
<label><input type="radio" name="pick" value="Option A" data-feedback="pick" checked>A</label>
<label><input type="radio" name="pick" value="Option B" data-feedback="pick">B</label>
<p data-feedback="copy">Pay $42.00</p>
<textarea data-feedback="notes" aria-label="Notes"></textarea></section>
<a class="jump" href="#a">Option A again</a>
<a class="out" href="https://example.com/">out</a>
<script>document.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { b.textContent = "Paid" }))</script></body></html>`

test("comments and feedback boxes on a linked page survive its rewrite and reach the worker in one send", { skip: !baseUrl, timeout: 240_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  type Board = { projectSlug: string; projectDir: string; threads: { id: string; runtime: string }[] }
  const { projectDir } = await api.query("board") as Board
  const dir = join(projectDir, `page-feedback-${process.pid}`)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, "options.html")
  writeFileSync(file, pageHtml())
  const report = join(dir, "report.md")
  writeFileSync(report, "# Checkout report\n\nWhat was measured, and what to do about it.\n\n## Findings\n\nThe promo field takes the focus before the button does.\n")
  const turns = join(dir, "turns.json")
  writeFileSync(turns, JSON.stringify({ think: 100, turns: [{ text: `Three options are ready: [the options page](${file}). The numbers are in [the report](${report}).` }], otherwise: { text: "On it." } }))
  if (shots) mkdirSync(shots, { recursive: true })

  const { slug } = await api.mutate("dispatch", { prompt: `[script file=${turns}] Mock up the button`, backend: "claude", model: "haiku", effort: "low" }) as { slug: string }
  const idle = async () => {
    for (let i = 0; i < 160; i++) {
      const board = await api.query("board") as Board
      if (board.threads.find((t) => t.id === slug)?.runtime === "turn-idle") return board.projectSlug
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error("the scripted thread never came to rest")
  }
  const projectSlug = await idle()
  const threadUrl = `${baseUrl}/project/${projectSlug}?thread=${slug}`

  const setInteractivePages = async (interactivePages: boolean) => api.mutate("settingsSet", { ...await api.query("settingsGet") as object, interactivePages })
  assert.notEqual((await api.query("settingsGet") as { interactivePages?: boolean }).interactivePages, true, "off until someone turns it on")

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const errors: string[] = []
    const watch = async (page: Page) => {
      page.on("pageerror", (e) => errors.push(String(e)))
      page.on("console", (m) => { if (m.type() === "error" && !/404|favicon/i.test(m.text())) errors.push(m.text()) })
    }
    const thread: Page = await browser.newPage()
    await thread.setViewport({ width: 1600, height: 900, deviceScaleFactor: 2 })
    await watch(thread)

    // 0. OFF: the link is the file itself, and the report's reader draws nothing over a selection.
    await thread.goto(threadUrl, { waitUntil: "networkidle2" })
    const bare = await thread.waitForSelector(`[data-thread-surface="${slug}"] a[href*="options.html"]`, { visible: true, timeout: 30_000 })
    assert.match((await bare!.evaluate((a) => a.getAttribute("href")))!, /\/local-file\?/)
    await setInteractivePages(true)

    // 1. THE LINK in the agent's message opens the page in a tab of its own, under the thread's address.
    await thread.goto(threadUrl, { waitUntil: "networkidle2" })
    const link = await thread.waitForSelector(`[data-thread-surface="${slug}"] a[href*="/page?path="]`, { visible: true, timeout: 30_000 })
    const opened = browser.waitForTarget((t) => t.url().includes("/page?path="), { timeout: 15_000 })
    await link!.click()
    const tab = (await (await opened).page())!
    await tab.setViewport({ width: 1280, height: 800, deviceScaleFactor: 2 })
    await watch(tab)
    assert.equal(new URL(tab.url()).pathname, `/project/${projectSlug}/thread/${slug}/page`)

    // The framed page: a sandbox the board cannot read, so everything below goes through the page's own script.
    const framed = async (): Promise<Frame> => {
      const el = await tab.waitForSelector("[data-page-feedback] iframe:not(.invisible)", { timeout: 15_000 })
      const frame = (await el!.contentFrame())!
      await frame.waitForSelector("frizz-page-comments", { timeout: 15_000 }).catch(() => { throw new Error("the page's script never started") })
      return frame
    }
    let frame = await framed()
    assert.equal(await frame.evaluate(() => window.origin), "null", "the page has no origin of Frizz's")
    assert.equal(await tab.evaluate(() => document.title), "Three options")
    const count = (n: number) => tab.waitForSelector(`[data-page-comments="${n}"]`, { timeout: 5000 })
    const lit = () => frame.evaluate(() => [...CSS.highlights.get("frizz-page-comment") ?? []].map((r) => (r as Range).toString()))
    const shot = async (name: string) => { if (shots) await tab.screenshot({ path: `${shots}/${name}.png` }) }
    const save = async (words: string) => {
      await tab.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
      await tab.keyboard.type(words)
      await shot(`card-${words.split(" ")[0].toLowerCase()}`)
      await tab.keyboard.down("Meta")
      await tab.keyboard.press("Enter")
      await tab.keyboard.up("Meta")
      await tab.waitForSelector("[data-comment-editor]", { hidden: true, timeout: 5000 })
    }

    // 2. A PASSAGE, selected with a real drag and commented on through the button over it.
    const passage = await frame.evaluate(() => {
      const node = document.querySelector("#a")!.firstChild as Text
      const range = document.createRange()
      range.setStart(node, 4)
      range.setEnd(node, 33)
      const r = range.getBoundingClientRect()
      return { text: range.toString(), left: r.left, right: r.right, y: r.top + r.height / 2 }
    })
    await tab.mouse.move(passage.left + 1, passage.y)
    await tab.mouse.down()
    await tab.mouse.move(passage.right - 1, passage.y, { steps: 6 })
    await tab.mouse.up()
    const button = await tab.waitForSelector("[data-comment-button] button", { visible: true, timeout: 5000 })
    await shot("selection")
    await button!.click()
    // The passage being written on is lit, a frame after the card opens.
    await frame.waitForFunction(() => CSS.highlights.get("frizz-page-comment-active")?.size === 1, { timeout: 5000 })
    await save("Say why this matters.")
    await count(1)
    await frame.waitForFunction(() => CSS.highlights.get("frizz-page-comment")?.size === 1, { timeout: 5000 })
    assert.deepEqual(await lit(), [passage.text])

    // 3. AN ELEMENT, pointed at. The page's own click handler never hears it.
    await tab.click("[data-page-pick]")
    const target = await frame.$eval("button.b", (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
    await tab.mouse.move(target.x, target.y)
    await shot("pointing")
    await tab.mouse.click(target.x, target.y)
    await save("Too quiet here.")
    await count(2)
    assert.equal(await frame.$eval("button.b", (el) => el.textContent), "Pay $42.00", "pointing at a button does not press it")
    await tab.click("[data-page-pick]")

    // 4. FEEDBACK BOXES: a choice, a line of copy edited in place, and a note.
    await (await frame.$('input[value="Option B"]'))!.click()
    await count(3)
    await (await frame.$('[data-feedback="copy"]'))!.click({ count: 3 })
    await tab.keyboard.type("Pay now")
    await count(4)
    await (await frame.$('[data-feedback="notes"]'))!.click()
    await tab.keyboard.type("Keep the total")
    await count(5)
    await shot("filled")
    // Put back to what the page was written with, a box says nothing.
    await (await frame.$('input[value="Option A"]'))!.click()
    await count(4)
    await (await frame.$('input[value="Option B"]'))!.click()
    await count(5)

    // Another device (a profile of its own, which nobody touches) opens the page with the boxes as they are
    // here, takes a change made here while it is open, and loses none of it to having been opened.
    const other = await (await browser.createBrowserContext()).newPage()
    await other.goto(tab.url(), { waitUntil: "networkidle2" })
    await other.waitForSelector('[data-page-comments="5"]', { timeout: 10_000 })
    const theirs = (await (await other.waitForSelector("[data-page-feedback] iframe"))!.contentFrame())!
    const holds = (pick: string, notes: string) => theirs.waitForFunction((pick, notes) =>
      document.querySelector<HTMLInputElement>('[data-feedback="pick"]:checked')?.value === pick && document.querySelector<HTMLTextAreaElement>('[data-feedback="notes"]')?.value === notes, { timeout: 10_000 }, pick, notes)
    await holds("Option B", "Keep the total")
    await tab.bringToFront()
    await (await frame.$('[data-feedback="notes"]'))!.focus()
    await tab.keyboard.type("!")
    await holds("Option B", "Keep the total!")
    await tab.keyboard.press("Backspace")
    await holds("Option B", "Keep the total")
    await new Promise((r) => setTimeout(r, 500))
    await count(5)
    await other.browserContext().close()

    // 5. THE WORKER REWRITES THE PAGE while the caret is in one of its boxes. The new one waits until the caret
    // leaves, then stands where the old one did: each comment is found again by its words, and what was typed
    // into the boxes is put back.
    await (await frame.$('[data-feedback="notes"]'))!.focus()
    writeFileSync(file, pageHtml("<p>A paragraph the worker added above all of them, which moves every offset and every line down the page.</p>"))
    await tab.waitForFunction(() => document.querySelectorAll("[data-page-feedback] iframe").length === 2, { timeout: 15_000 })
    await tab.keyboard.type(", always")
    await new Promise((r) => setTimeout(r, 1000))
    assert.equal(await tab.$$eval("[data-page-feedback] iframe", (els) => els.length), 2, "the page being typed in is not taken away")
    assert.equal(await frame.$eval('[data-feedback="notes"]', (el) => (el as HTMLTextAreaElement).value), "Keep the total, always")
    await tab.click("[data-page-note]")
    await tab.waitForFunction(() => document.querySelectorAll("[data-page-feedback] iframe").length === 1, { timeout: 15_000 })
    frame = await framed()
    await frame.waitForFunction(() => document.body.textContent!.includes("the worker added above") && (CSS.highlights.get("frizz-page-comment")?.size ?? 0) === 1, { timeout: 15_000 })
    assert.deepEqual(await lit(), [passage.text], "the comment is on the same words, further down")
    assert.deepEqual(await frame.evaluate(() => ({
      pick: document.querySelector<HTMLInputElement>('[data-feedback="pick"]:checked')!.value,
      copy: document.querySelector<HTMLElement>('[data-feedback="copy"]')!.innerText,
      notes: document.querySelector<HTMLTextAreaElement>('[data-feedback="notes"]')!.value,
    })), { pick: "Option B", copy: "Pay now", notes: "Keep the total, always" })
    await count(5)

    // 6. THE THREAD counts them with its own, and links to the page they are on. A Markdown report beside it
    // takes comments through the transcript's own layer, into the same list.
    await thread.bringToFront()
    await thread.waitForSelector(`[data-thread-surface="${slug}"] [data-pending-comments="5"] a[data-page-comments-link]`, { timeout: 5000 })
    await (await thread.$(`::-p-xpath(//*[@data-thread-surface="${slug}"]//*[contains(@class, "md-body")]//*[text()="the report"])`))!.click()
    await thread.waitForSelector("[data-file-viewer-panel] .md-body p", { visible: true, timeout: 10_000 })
    await new Promise((r) => setTimeout(r, 500))
    const finding = await thread.$eval("[data-file-viewer-panel] .md-body h2 + p", (el) => { const range = document.createRange(); range.selectNodeContents(el); const r = range.getClientRects()[0]; return { left: r.left, right: r.right, y: r.top + r.height / 2 } })
    await thread.mouse.move(finding.left + 1, finding.y)
    await thread.mouse.down()
    await thread.mouse.move(finding.right - 1, finding.y, { steps: 6 })
    await thread.mouse.up()
    await (await thread.waitForSelector("[data-comment-button] button", { visible: true, timeout: 5000 }))!.click()
    await thread.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    await thread.keyboard.type("Fix this one first.")
    if (shots) await thread.screenshot({ path: `${shots}/report-card.png` })
    await thread.keyboard.down("Meta")
    await thread.keyboard.press("Enter")
    await thread.keyboard.up("Meta")
    await thread.waitForSelector(`[data-thread-surface="${slug}"] [data-pending-comments="6"] button[data-page-comments-link]`, { timeout: 5000 })
    if (shots) await thread.screenshot({ path: `${shots}/thread-pending.png` })

    // 7. SEND, from the page, with a note.
    await tab.bringToFront()
    await tab.click("[data-page-note]")
    await tab.keyboard.type("Go with B")
    await shot("before-send")
    await tab.keyboard.press("Enter")
    await count(0)
    const name = `${dir.slice(projectDir.length + 1)}/options.html`
    assert.equal(await deliveredMessage(api, slug, "Go with B"), [
      "Go with B",
      "",
      "Comments on your page (5), each under the passage it is about:",
      "",
      `> Your page ${name}, under “Option A”:`,
      `> ${passage.text}`,
      "",
      "Say why this matters.",
      "",
      `> Your page ${name}, at \`body > section:nth-of-type(2) > button\` under “Option B”:`,
      "> Pay $42.00",
      "",
      "Too quiet here.",
      "",
      `> Your page ${name}, feedback box “pick”:`,
      "",
      "Option B",
      "",
      `> Your page ${name}, feedback box “copy”:`,
      "",
      "Pay now",
      "",
      `> Your page ${name}, feedback box “notes”:`,
      "",
      "Keep the total, always",
    ].join("\n"))

    // 8. THE SENT BUBBLE quotes each one, as a link back to the page. The report's comment was not the page's
    // to send, and goes with the thread's own.
    await thread.bringToFront()
    await thread.waitForFunction((sel) => document.querySelectorAll(sel).length === 5, { timeout: 10_000 }, `[data-thread-surface="${slug}"] [data-sent-comments] a[data-sent-page]`)
    await thread.waitForSelector(`[data-thread-surface="${slug}"] [data-pending-comments="1"]`, { timeout: 5000 })
    if (shots) await thread.screenshot({ path: `${shots}/thread-sent.png` })

    await thread.click(`[data-thread-surface="${slug}"] [data-composer-box] textarea`)
    await thread.keyboard.type("And the report")
    await thread.keyboard.press("Enter")
    const sentReport = await deliveredMessage(api, slug, "And the report")
    assert.match(sentReport, new RegExp(`Comments on your page \\(1\\).*\n\n> Your page ${dir.slice(projectDir.length + 1)}/report\\.md, under “Findings”:\n> The promo field.*\n\nFix this one first\\.$`, "s"))

    // 9. WHAT WAS SENT IS THE NEW BASELINE: back to the page's own default is a change of mind, and goes out.
    await tab.bringToFront()
    await (await frame.$('input[value="Option A"]'))!.click()
    await count(1)
    await tab.click("[data-page-comments]")
    await tab.waitForSelector("[data-page-comment-list] [data-page-comment]", { visible: true, timeout: 5000 })
    await shot("list")
    await tab.click('[data-page-comment-list] button[aria-label="Delete comment"]')
    await count(0)
    assert.equal(await frame.$eval('input[value="Option B"]', (el) => (el as HTMLInputElement).checked), true, "deleting it puts the box back")
    assert.deepEqual(errors, [])

    // 10. A PHONE opens it in place, and Back is the thread, whatever sections of the page were visited.
    const phone: Page = await browser.newPage()
    await phone.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    await watch(phone)
    await phone.goto(threadUrl, { waitUntil: "networkidle2" })
    const openOnPhone = async () => {
      const row = await phone.waitForSelector(`a[href*="/page?path="]`, { visible: true, timeout: 30_000 })
      await row!.tap()
      const inner = (await (await phone.waitForSelector("[data-page-feedback] iframe", { timeout: 15_000 }))!.contentFrame())!
      await inner.waitForSelector("frizz-page-comments")
      return inner
    }
    const tabs = (await browser.pages()).length
    let small = await openOnPhone()
    assert.equal((await browser.pages()).length, tabs, "no second tab on a phone")
    await small.evaluate(() => (document.querySelector("a.jump") as HTMLElement).click())
    await small.waitForFunction(() => location.hash === "#a")
    await phone.tap("[data-page-bar] a")
    await phone.waitForFunction((url) => location.href === url, { timeout: 5000 }, threadUrl)
    small = await openOnPhone()

    // A passage at the foot of the screen, held as a long press leaves it: the thread's own pair comes up for it, and
    // the sheet the comment is written in leaves it in sight.
    await small.evaluate(() => {
      const last = document.querySelector("a.out")!
      scrollBy({ top: last.getBoundingClientRect().bottom - innerHeight + 90, behavior: "instant" })
      const range = document.createRange()
      range.selectNodeContents(last)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(range)
    })
    await phone.waitForSelector("[data-comment-selection-bar][data-presence]", { visible: true, timeout: 5000 })
    await new Promise((r) => setTimeout(r, 400))
    if (shots) await phone.screenshot({ path: `${shots}/phone-selection.png` })
    await phone.tap("[data-comment-selection]")
    await phone.waitForSelector("[role=dialog] textarea", { visible: true, timeout: 5000 })
    await new Promise((r) => setTimeout(r, 700))
    const sheetTop = await phone.$eval("[data-comment-sheet]", (el) => el.getBoundingClientRect().top)
    assert.ok(await small.$eval("a.out", (el) => el.getBoundingClientRect().bottom) <= sheetTop, "what is being commented on stands above the sheet")
    await phone.keyboard.type("Shorter on a phone")
    await new Promise((r) => setTimeout(r, 400))
    if (shots) await phone.screenshot({ path: `${shots}/phone-sheet.png` })
    await phone.keyboard.down("Meta")
    await phone.keyboard.press("Enter")
    await phone.keyboard.up("Meta")
    await phone.waitForSelector('[data-page-comments="1"]', { timeout: 5000 })
    await new Promise((r) => setTimeout(r, 500))
    if (shots) await phone.screenshot({ path: `${shots}/phone-pending.png` })
    await phone.tap("[data-page-comments]")
    await phone.waitForSelector("[data-page-comments-sheet] [data-page-comment]", { visible: true, timeout: 5000 })
    await new Promise((r) => setTimeout(r, 500))
    if (shots) await phone.screenshot({ path: `${shots}/phone-list.png` })
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390, "nothing runs off the phone's edge")

    // 11. A PAGE THAT ASKED FOR NOTHING takes no comment and has nothing around it, on a phone nothing but the way
    // back. The tag in its head asks, and so does a box its own script draws once it has loaded.
    const addressOf = (name: string, head = "", script = "") => {
      const other = join(dir, name)
      writeFileSync(other, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">${head}<title>${name}</title></head><body><p id="a">Nothing to say about this one.</p><script>${script}</script></body></html>`)
      return tab.url().replace(/path=[^&#]*.*$/, `path=${encodeURIComponent(other)}`)
    }
    const openHere = async (url: string) => {
      await tab.goto(url, { waitUntil: "networkidle2" })
      const inner = await framed()
      await tab.waitForFunction((name) => document.title === name, { timeout: 5000 }, decodeURIComponent(url).split("/").at(-1)!)
      return inner
    }
    // Selected, then ⌘I: a comment where the page takes one, the page's own key where it does not.
    const askToComment = async (inner: Frame) => {
      await inner.evaluate(() => {
        addEventListener("keydown", (e) => { if (e.key === "i") document.body.dataset.key = String(e.defaultPrevented) })
        focus()
        getSelection()!.selectAllChildren(document.querySelector("#a")!)
      })
      await tab.keyboard.down("Meta")
      await tab.keyboard.press("i")
      await tab.keyboard.up("Meta")
      await inner.waitForFunction(() => document.body.dataset.key !== undefined, { timeout: 5000 })
      return inner.evaluate(() => document.body.dataset.key === "true")
    }
    await tab.bringToFront()
    const quiet = addressOf("demo.html")
    const still = await openHere(quiet)
    assert.equal(await tab.$("[data-page-bar]"), null, "no bar under a page that asked for nothing")
    assert.equal(await askToComment(still), false, "its keys are its own")
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(await tab.$("[data-comment-editor], [data-comment-selection]"), null, "and a passage selected on it offers no comment")
    await shot("asked-nothing")
    for (const url of [
      addressOf("tag.html", '<meta name="frizz-comments" content="on">'),
      addressOf("late.html", "", "setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<textarea data-feedback=\"notes\"></textarea>'), 400)"),
    ]) {
      const inner = await openHere(url)
      await tab.waitForSelector("[data-page-bar] [data-page-send]", { visible: true, timeout: 5000 })
      assert.equal(await askToComment(inner), true)
      await tab.waitForSelector("[data-comment-editor] textarea", { visible: true, timeout: 5000 })
    }

    await phone.bringToFront()
    await phone.goto(quiet, { waitUntil: "networkidle2" })
    await phone.waitForFunction(() => document.title === "demo.html", { timeout: 5000 })
    await phone.waitForSelector("[data-page-bar] a span", { visible: true, timeout: 5000 })
    assert.equal(await phone.$("[data-page-bar] button, [data-page-bar] textarea"), null, "a phone keeps the way back, and only that")
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390)
    if (shots) await phone.screenshot({ path: `${shots}/phone-asked-nothing.png` })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

/** The text of the user message the worker's transcript holds, once the send has reached it. */
async function deliveredMessage(api: { query: (name: string, input?: unknown) => Promise<unknown> }, slug: string, opening: string): Promise<string> {
  for (let i = 0; i < 80; i++) {
    const page = await api.query("threadTranscript", { slug }) as { messages: { role: string; text?: string }[] }
    const found = page.messages.find((m) => m.role === "user" && m.text?.startsWith(opening))
    if (found?.text) return found.text
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error("the send never reached the worker's transcript")
}
