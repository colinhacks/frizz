import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

// A THREAD THAT KEEPS ONE SIGN-OFF (plans/sign-off-file.md), from the operator's setting to the page: the thread is
// stamped when it starts, its worker runs the real `frizzctl signoff`, the turn ends there, and every surface draws
// the file as it reads now behind one line that opens the chat. And what the design may never break: a question the
// human has started answering keeps its card, its place and their words while the worker rewrites the file under it.
//
// Real server, real broker, real command; the worker is the scripted one, so nothing signs in:
//   nub scripts/adhoc-stack.mjs --port=<port> --wakers --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_SIGN_OFF_FILE_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
// `--wakers`: the change under the reader is a turn a timer starts, as it would be on a real thread.
const baseUrl = process.env.FRIZZ_SIGN_OFF_FILE_E2E_URL

const signoff = (body: object) => `frizzctl signoff <<'EOF'\n${JSON.stringify(body)}\nEOF`
const question = (ask: string) => `\`\`\`question\nid: old-importer\nkind: choice\nquestion: ${ask}\noptions:\n  - label: Turn it off\n    recommended: true\n  - label: Keep both\n\`\`\``
const FILE = `The importer reads both exports.\n\nThe old importer still runs beside it.\n\n${question("Turn the old importer off?")}\n\n- [ ] Add the key to [the settings](https://example.com/settings)`

test("one living sign-off, on every surface, and under a reader who is answering it", { skip: !baseUrl, timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "sign-off-file-e2e-"))
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  type Thread = { id: string; sessionId: string; runtime: string; signOffFile?: number; questions?: { id: string }[]; humanTodos?: unknown[] }
  type Board = { projectSlug: string; threads: Thread[] }
  const board = () => api.query("board") as Promise<Board>
  const until = async <T>(what: string, read: () => Promise<T | undefined | false>): Promise<T> => {
    const end = Date.now() + 60_000
    for (;;) {
      const value = await read()
      if (value) return value
      assert.ok(Date.now() < end, `never came: ${what}`)
      await new Promise((r) => setTimeout(r, 150))
    }
  }
  const rested = (slug: string, version?: number) => until(`${slug} at rest${version === undefined ? "" : ` on version ${version}`}`, async () => {
    const t = (await board()).threads.find((x) => x.id === slug)
    return t?.runtime === "turn-idle" && t.signOffFile === version ? t : undefined
  })
  const start = async (name: string, turns: object[]) => {
    const file = join(dir, `${name}.json`)
    writeFileSync(file, JSON.stringify({ think: 100, turns, otherwise: { tools: [signoff({})], text: "Never written." } }))
    return ((await api.mutate("dispatch", { prompt: `[script file=${file}] Import the orders`, backend: "claude", title: `Sign-off ${name}` })) as { slug: string }).slug
  }

  const settings = (await api.query("settingsGet")) as Record<string, unknown>
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  let browser: Awaited<ReturnType<typeof launchHeadless>> | undefined
  try {
    // Off, the default: an ordinary thread, which stays one after the setting is turned on.
    await api.mutate("settingsSet", { ...settings, signOffFile: false })
    const plain = await start("plain", [{ on: "[script", tools: ["echo one"], text: "The importer reads both exports.\n\n```awaiting\nstatus: needs_input\ntitle: Both exports are read\n```" }, { on: "And now", tools: ["echo two"], text: "Still both.\n\n```awaiting\nstatus: needs_input\ntitle: Still both\n```" }])
    const before = await rested(plain)
    await api.mutate("settingsSet", { ...settings, signOffFile: true })
    await api.mutate("followUp", { slug: plain, sessionId: before.sessionId, message: "And now?" })

    const slug = await start("surfaces", [
      { on: "[script", tools: ["echo one", "echo two", signoff({ note: "Wrote up the importer", reply: "", edits: [{ text: FILE }] })] },
      { on: "How long", tools: ["echo three", signoff({ note: "Timed a full import", reply: "Nine seconds.", edits: [{ at: "The importer reads", text: "The importer reads both exports in 9 seconds." }] })] },
    ])
    const first = await rested(slug, 1)
    assert.equal(first.questions?.length, 1, "the file's question is the thread's")
    assert.equal(first.humanTodos?.length, 1, "and its step is on the human's list")
    await api.mutate("followUp", { slug, sessionId: first.sessionId, message: "How long does it take?" })
    await rested(slug, 2)
    const project = `${baseUrl}/project/${(await board()).projectSlug}`

    browser = await launchHeadless()
    const errors: string[] = []
    const open = async (url: string, width: number, height: number) => {
      const page = await browser!.newPage()
      page.on("pageerror", (e) => errors.push(String(e)))
      const phone = width < 600
      await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: phone, hasTouch: phone })
      await page.goto(url, { waitUntil: "domcontentloaded" })
      return page
    }

    // ── Every surface ──
    for (const [surface, url, width] of [
      ["the pane", `${project}?thread=${slug}`, 1600],
      ["the drawer", `${project}/status/active?thread=${slug}`, 1400],
      ["full screen", `${project}/thread/${slug}`, 1400],
      ["a phone", `${project}/thread/${slug}`, 390],
    ] as const) {
      const page = await open(url, width, 900)
      const at = `[data-thread-surface="${slug}"]`
      await page.waitForSelector(`${at} [data-transcript-row-key="sign-off-file"]`, { timeout: 30_000 })
      const drawn = () => page.$eval(at, (el) => ({
        file: el.querySelectorAll('[data-transcript-row-key="sign-off-file"]').length,
        words: el.querySelector('[data-transcript-row-key="sign-off-file"]')!.textContent!.includes("in 9 seconds"),
        cards: el.querySelectorAll('[data-transcript-row-key="sign-off-file"] [data-question-id]').length,
        steps: el.querySelectorAll("[data-sign-off-steps]").length,
        line: el.querySelectorAll('[data-wake-divider="chat-fold"]').length,
        saves: el.querySelectorAll('[data-wake-divider="sign-off-save"]').length,
        said: [...el.querySelectorAll("[data-transcript-row-key]")].map((r) => r.textContent!).filter((t) => t.includes("Nine seconds.") || t.includes("How long does it take?")).length,
        command: el.textContent!.includes("frizzctl signoff"),
      }))
      const closed = { file: 1, words: true, cards: 1, steps: 1, line: 1, saves: 0, said: 2, command: false }
      assert.deepEqual(await drawn(), closed, `${surface}: the last thing said and the sign-off, behind one line`)
      await page.click(`${at} [data-wake-divider="chat-fold"]`)
      await page.waitForSelector(`${at} [data-wake-divider="sign-off-save"]`)
      assert.deepEqual(await drawn(), { ...closed, line: 0, saves: 2 }, `${surface}: opened, each save is one line and the sign-off is still drawn once`)
      await page.close()
    }

    // ── A thread that started without one ──
    const ordinary = await rested(plain)
    assert.equal(ordinary.signOffFile, undefined, "a later turn does not move a thread over")
    const beside = await open(`${project}/thread/${plain}`, 1400, 900)
    await beside.waitForFunction(() => document.body.textContent?.includes("Still both."), { timeout: 30_000 })
    assert.equal(await beside.$('[data-transcript-row-key="sign-off-file"], [data-wake-divider="chat-fold"], [data-wake-divider="sign-off"]'), null)
    await beside.close()

    // ── The worker rewrites the question, then takes it out, while the human is typing in its card ──
    for (const [name, edits, asks] of [
      ["reworded", [{ at: "```question", to: "```", text: question("Turn the old importer off tonight?") }], 1],
      ["removed", [{ at: "```question", to: "```", text: "" }, { at: "The old importer still", text: "The old importer is off." }], 0],
    ] as const) {
      const changing = await start(name, [
        { on: "[script", tools: ["frizzctl timer set --in-seconds 12 --description 'Check the run' --prompt 'The run is due'", signoff({ note: "Wrote up the importer", reply: "", edits: [{ text: FILE }] })] },
        { on: "The run is due", tools: ["echo look", signoff({ note: "The run changed things", edits })] },
        { on: "Keep it until Friday", tools: [signoff({ reply: "Friday it is." })] },
      ])
      await rested(changing, 1)
      const page = await open(`${project}/thread/${changing}`, 1400, 900)
      const at = `[data-thread-surface="${changing}"] [data-transcript-row-key="sign-off-file"]`
      await page.waitForSelector(`${at} [data-question-id] textarea`, { timeout: 30_000 })
      await page.click(`${at} [data-question-id] textarea`)
      await page.keyboard.type("Keep it ")
      const card = () => page.$eval(`${at} [data-question-id]`, (el) => {
        const box = el.querySelector("textarea")!
        el.setAttribute("data-e2e-same", el.getAttribute("data-e2e-same") ?? String(Math.random()))
        return { id: el.getAttribute("data-e2e-same"), top: Math.round(el.getBoundingClientRect().top), typed: box.value, focused: document.activeElement === box, asks: el.textContent!.includes("Turn the old importer off?") }
      })
      const held = await card()
      assert.deepEqual([held.typed, held.focused, held.asks], ["Keep it ", true, true], name)
      const changed = await rested(changing, 2)
      assert.equal(changed.questions?.length ?? 0, asks, `${name}: the thread's own list follows the file at once`)
      await page.waitForSelector(`${at} [data-question-superseded]`, { timeout: 15_000 })
      await new Promise((r) => setTimeout(r, 600))
      assert.deepEqual(await card(), held, `${name}: the same card, in the same place, asking what it asked, with their words and the cursor in it`)
      await page.keyboard.type("until Friday")
      await page.keyboard.press("Enter")
      await until(`${name}: the worker has the answer`, async () => (await page.$eval(`[data-thread-surface="${changing}"]`, (el) => el.textContent!.includes("Friday it is."))) || undefined)
      await page.close()
    }
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser?.close()
    await api.mutate("settingsSet", settings)
    rmSync(dir, { recursive: true, force: true })
  }
})
