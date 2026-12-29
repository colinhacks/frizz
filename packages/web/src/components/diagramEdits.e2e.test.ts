import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

// SUGGESTED EDITS TO A DIAGRAM, END TO END (components/TranscriptDiagram.tsx, DiagramEditor.tsx): one changed
// with the mouse, one whose crossing message is clicked under the lifeline's "+", and a second copy of the
// first changed by touch on a phone; held as pending across a reload, and read back from the WORKER's own
// transcript once the next send has carried them.
//
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_DIAGRAM_EDITS_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
// FRIZZ_DIAGRAM_EDITS_E2E_SHOTS=<dir> also writes the screenshots a visual review reads.
const baseUrl = process.env.FRIZZ_DIAGRAM_EDITS_E2E_URL
const shots = process.env.FRIZZ_DIAGRAM_EDITS_E2E_SHOTS

type Page = import("puppeteer").Page

const FLOW = "flowchart LR\n    A[Cart] --> B{Approved?}\n    B -->|Yes| C[Send receipt]\n    B -->|No| D[Cancel order]"
const SEQUENCE = "sequenceDiagram\n    participant S as Shopper\n    participant A as API\n    participant W as Mail worker\n    S->>A: POST /checkout\n    A->>W: enqueue receipt\n    A-->>S: 200 OK\n    W-->>S: Receipt email"
const fenced = (source: string) => `\`\`\`mermaid\n${source}\n\`\`\``
const CANVAS = '[role="dialog"] [data-diagram-canvas]'

test("diagrams changed with a mouse and by touch wait as pending edits, and the next send carries each one's diff", { skip: !baseUrl, timeout: 240_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  if (shots) mkdirSync(shots, { recursive: true })
  const dir = mkdtempSync(join(tmpdir(), "frizz-diagram-edits-"))
  const script = join(dir, "turns.json")
  const text = ["Today a declined card cancels the order:", fenced(FLOW), "The receipt goes out later:", fenced(SEQUENCE), "The same flow, for the app:", fenced(FLOW), "Nothing is written yet."].join("\n\n")
  writeFileSync(script, JSON.stringify({ think: 100, turns: [{ text }], otherwise: { text: "Got it." } }))
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const { slug } = await api.mutate("dispatch", { prompt: `[script file=${script}] Draw the checkout`, backend: "claude", model: "haiku", effort: "low" }) as { slug: string }
  let projectSlug = ""
  for (let i = 0; i < 160 && !projectSlug; i++) {
    const board = await api.query("board") as { projectSlug: string; threads: { id: string; runtime: string }[] }
    if (board.threads.find((t) => t.id === slug)?.runtime === "turn-idle") projectSlug = board.projectSlug
    else await sleep(250)
  }
  assert.ok(projectSlug, "the scripted thread came to rest")

  const browser = await launchHeadless()
  try {
    const errors: string[] = []
    const open = async (path: string, viewport: import("puppeteer").Viewport): Promise<Page> => {
      const page = await browser.newPage()
      page.on("pageerror", (e) => errors.push(String(e)))
      await page.setViewport(viewport)
      await page.goto(`${baseUrl}/project/${projectSlug}${path}`, { waitUntil: "networkidle2" })
      await drawn(page)
      return page
    }
    const drawn = async (page: Page) => {
      await page.waitForFunction(() => document.querySelectorAll('[data-diagram] [data-mermaid-state="ready"] svg').length === 3, { timeout: 60_000 })
      await sleep(600)
    }
    const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }) }
    /** The middle of a run of words in the open editor's drawing. */
    const words = (page: Page, needle: string) => page.evaluate((canvas, find) => {
      const el = [...document.querySelectorAll(`${canvas} svg text`)].find((node) => node.textContent?.includes(find))!
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    }, CANVAS, needle)
    const editor = async (page: Page) => {
      await page.waitForSelector(`${CANVAS} svg text`, { timeout: 30_000 })
      await sleep(1000)
    }
    const diff = (page: Page) => page.$eval("[data-diagram-diff]", (el) => (el as HTMLElement).innerText.trim())
    /** The changes each diagram of the message holds, in its order. */
    const pending = (page: Page) => page.$$eval("[data-diagram]", (els) => els.map((el) => el.hasAttribute("data-diagram-comment")))
    const retype = async (page: Page, to: string) => {
      await sleep(400)
      await page.keyboard.down("Meta")
      await page.keyboard.press("a")
      await page.keyboard.up("Meta")
      await page.keyboard.type(to)
      await page.keyboard.press("Enter")
      await page.waitForSelector("[data-diagram-diff]", { timeout: 5000 })
      // Read before the next drawing lands: the words once stood 30px above their shape until it did.
      const inShape = await page.evaluate((canvas, find) => {
        const text = [...document.querySelectorAll(`${canvas} svg .node text`)].find((el) => el.textContent?.includes(find))!
        const r = text.getBoundingClientRect()
        const shape = text.closest(".node")!.querySelector("rect")!.getBoundingClientRect()
        return r.top >= shape.top && r.bottom <= shape.bottom
      }, CANVAS, to)
      assert.ok(inShape, "the new words stand in their shape")
    }

    // 1. THE MOUSE. The button is over no shape or label of the drawing it belongs to.
    const desk = await open(`?thread=${slug}`, { width: 1440, height: 900, deviceScaleFactor: 2 })
    const diagram = async (nth: number) => {
      const el = (await desk.$$("[data-diagram]"))[nth]
      await el.scrollIntoView()
      await el.hover()
      await sleep(300)
      return el
    }
    const first = await diagram(0)
    const covered = await first.$eval("[data-diagram-edit]", (button) => {
      const r = button.getBoundingClientRect()
      const shapes = [...button.closest("[data-diagram]")!.querySelectorAll("svg rect, svg polygon, svg text")].map((el) => el.getBoundingClientRect())
      return shapes.filter((q) => q.left < r.right && q.right > r.left && q.top < r.bottom && q.bottom > r.top).length
    })
    assert.equal(covered, 0, "the button stands clear of the drawing")
    await shot(desk, "1-button")
    await (await first.$("[data-diagram-edit]"))!.click()
    await editor(desk)
    const cancel = await words(desk, "Cancel order")
    await desk.mouse.click(cancel.x, cancel.y, { count: 2 })
    await retype(desk, "Ask for another card")
    assert.equal(await diff(desk), "-     B -->|No| D[Cancel order]\n+     B -->|No| D[Ask for another card]")
    await desk.click('[role="dialog"] textarea')
    await desk.keyboard.type("Then try the payment again.")
    await shot(desk, "2-editor")
    await desk.click("[data-diagram-save]")
    await desk.waitForSelector('[role="dialog"]', { hidden: true, timeout: 5000 })
    assert.deepEqual(await pending(desk), [true, false, false], "the change waits on the diagram it was made on, and not on its twin")

    // 2. A LABEL A LIFELINE CROSSES. Clicking it selects its own message, not the "+" that stood over it, which
    // left the message selected before selected still and gave Delete that one.
    await (await (await diagram(1)).$("[data-diagram-edit]"))!.click()
    await editor(desk)
    const post = await words(desk, "POST /checkout")
    await desk.mouse.click(post.x, post.y)
    await sleep(300)
    const mail = await words(desk, "Receipt email")
    await desk.mouse.move(mail.x + 60, mail.y - 40)
    await desk.mouse.move(mail.x, mail.y, { steps: 12 })
    await desk.waitForSelector(".mw-lifeline-plus", { timeout: 5000 })
    await shot(desk, "3-lifeline")
    await desk.mouse.click(mail.x, mail.y)
    await sleep(300)
    await desk.keyboard.press("Delete")
    await desk.waitForSelector("[data-diagram-diff]", { timeout: 5000 })
    assert.equal(await diff(desk), "-     W-->>S: Receipt email")
    // An edit is not lost to a stray Escape, and is saved with no note.
    await desk.keyboard.press("Escape")
    await desk.keyboard.press("Escape")
    await sleep(300)
    await desk.click("[data-diagram-save]")
    await desk.waitForSelector('[role="dialog"]', { hidden: true, timeout: 5000 })
    assert.deepEqual(await pending(desk), [true, true, false])
    await shot(desk, "4-pending")

    // 3. A PHONE, which holds the same draft: the first diagram's twin, by touch.
    const phone = await open(`/thread/${slug}`, { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
    assert.deepEqual(await pending(phone), [true, true, false], "a reload keeps what waits, on the diagrams it was made on")
    const twin = (await phone.$$("[data-diagram]"))[2]
    await twin.scrollIntoView()
    await sleep(500)
    await (await twin.$("[data-diagram-edit]"))!.tap()
    await editor(phone)
    const inside = await phone.$eval('[role="dialog"]', (el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight })
    assert.ok(inside, "the editor fits the phone")
    const receipt = await words(phone, "Send receipt")
    await phone.touchscreen.tap(receipt.x, receipt.y)
    await sleep(80)
    await phone.touchscreen.tap(receipt.x, receipt.y)
    await retype(phone, "Email receipt")
    await shot(phone, "5-phone")
    await phone.tap("[data-diagram-save]")
    await phone.waitForSelector('[role="dialog"]', { hidden: true, timeout: 5000 })
    assert.deepEqual(await pending(phone), [true, true, true])
    await phone.close()

    // 4. THE SEND carries all three, in the message's order.
    await desk.reload({ waitUntil: "networkidle2" })
    await drawn(desk)
    assert.deepEqual(await pending(desk), [true, true, true])
    await desk.click(`[data-thread-surface="${slug}"] [data-composer-box] textarea`)
    await desk.keyboard.type("Before you write it:")
    await desk.keyboard.press("Enter")
    await desk.waitForSelector('[data-sent-comments="3"]', { timeout: 15_000 })
    assert.deepEqual(await pending(desk), [false, false, false], "a sent change leaves the diagram as the agent drew it")
    await shot(desk, "6-sent")
    const { parseSentComments } = await import("../lib/transcriptComments.ts")
    const sent = parseSentComments(await workerMessage(api, slug, "Before you write it:"))
    const after = (sent?.items ?? []).map((item) => item.lines?.filter((row) => row.sign !== "-").map((row) => row.text).join("\n"))
    assert.deepEqual(after, [
      FLOW.replace("Cancel order", "Ask for another card"),
      SEQUENCE.replace("\n    W-->>S: Receipt email", ""),
      FLOW.replace("Send receipt", "Email receipt"),
    ])
    assert.equal(sent?.items[0].text, "Then try the payment again.")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The text of the user message the worker's transcript holds, once the send has reached it. */
async function workerMessage(api: { query: (name: string, input?: unknown) => Promise<unknown> }, slug: string, opening: string): Promise<string> {
  for (let i = 0; i < 80; i++) {
    const page = await api.query("threadTranscript", { slug }) as { messages: { role: string; text?: string }[] }
    const found = page.messages.find((m) => m.role === "user" && m.text?.startsWith(opening))
    if (found?.text) return found.text
    await sleep(250)
  }
  throw new Error("the send never reached the worker's transcript")
}
