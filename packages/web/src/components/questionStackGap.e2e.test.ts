import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

// A question stack drawn at the HEAD of the transcript keeps the transcript's step above the row under it.
// The board's one-thread pane opens a queued thread at the human's last message (ChatView windowStart), so
// a question the worker asked above that cut, still open, is drawn at the head over that message. The first
// row under it opened at 0, so the human's Answers card sat flush on the question card's border
// (maintainer 2026-11-29: "overlapping card error"). ChatView rowGapUnder.
//
// Real server, real broker; the worker is the scripted one, so nothing signs in:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_QUESTION_STACK_GAP_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
const baseUrl = process.env.FRIZZ_QUESTION_STACK_GAP_E2E_URL

const fence = (id: string, question: string, a: string, b: string) =>
  ["```question", `id: ${id}`, "kind: choice", `question: ${question}`, "options:", `  - label: ${a}`, "    recommended: true", `  - label: ${b}`, "```"].join("\n")

test("an open question at the head of the pane's window keeps a step above the Answers card under it", { skip: !baseUrl, timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "question-stack-gap-"))
  writeFileSync(join(dir, "turns.json"), JSON.stringify({
    think: 200,
    turns: [
      { name: "asks", text: ["Two decisions on the refusal.", fence("refusal-text", "Offer a way through, or only state the limit?", "Offer the way through", "Only state the limit"), "And the Rust docs.", fence("rust-frontend", "Say the turso crate is unsupported in the Rust docs?", "Say it now", "Decide at the Rust launch")].join("\n\n") },
      { name: "builds", on: "Answers", text: "Building the refusal fix now. The Rust docs wait on the other card." },
    ],
  }))
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  const { slug } = await api.mutate("dispatch", { prompt: `[script file=${join(dir, "turns.json")}] Ask two`, backend: "claude", model: "haiku", effort: "low" }) as { slug: string }
  type Board = { projectSlug: string; threads: { id: string; runtime: string; questions?: { id: string; spec: { handle?: string; question: string } }[] }[] }
  const until = async <T>(what: string, read: (board: Board) => T | undefined): Promise<T> => {
    for (let i = 0; i < 240; i++) {
      const hit = read(await api.query("board") as Board)
      if (hit !== undefined) return hit
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error(`timed out waiting for ${what}`)
  }
  const asked = await until("the worker to rest on its two questions", (board) => {
    const t = board.threads.find((x) => x.id === slug)
    return t?.runtime === "turn-idle" && t.questions?.length === 2 ? { projectSlug: board.projectSlug } : undefined
  })

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1 })
    const errors: string[] = []
    page.on("pageerror", (e) => errors.push(String(e)))

    // The human answers the FIRST question from its card and sends; the second stays open.
    await page.goto(`${baseUrl}/project/${asked.projectSlug}/thread/${slug}`, { waitUntil: "networkidle2" })
    const option = await page.waitForFunction(() => [...document.querySelectorAll("[data-question-option]")].find((e) => e.textContent?.includes("Only state the limit")) ?? null, { timeout: 30_000 })
    const at = await option.asElement()!.boundingBox()
    await page.mouse.click(at!.x + 30, at!.y + at!.height / 2)
    const send = await page.waitForFunction(() => [...document.querySelectorAll("[data-composer-box] button[aria-label^=Send]")].find((b) => !(b as HTMLButtonElement).disabled) ?? null, { timeout: 10_000 })
    const sendAt = await send.asElement()!.boundingBox()
    await page.mouse.click(sendAt!.x + sendAt!.width / 2, sendAt!.y + sendAt!.height / 2)
    await until("the worker's reply to the answer to land and rest", (board) => {
      const t = board.threads.find((x) => x.id === slug)
      return t?.runtime === "turn-idle" && t.questions?.length === 1 ? true : undefined
    })

    // A fresh pane cuts its window at that answer, so the open question is drawn at the head, over it.
    const pane = await browser.newPage()
    await pane.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1 })
    pane.on("pageerror", (e) => errors.push(String(e)))
    await pane.goto(`${baseUrl}/project/${asked.projectSlug}?thread=${slug}`, { waitUntil: "networkidle2" })
    await pane.waitForSelector('[data-transcript-row-key="questions:head"] article[data-question-id]', { timeout: 30_000 })
    await pane.waitForSelector("[data-answers-card]", { timeout: 30_000 })
    const seam = await pane.evaluate(() => {
      const head = document.querySelector('[data-transcript-row-key="questions:head"]')!
      const card = head.querySelector("article[data-question-id]")!.getBoundingClientRect()
      const answers = document.querySelector("[data-answers-card]")!
      const next = answers.closest("[data-transcript-row-key]") as HTMLElement
      const rows = [...document.querySelectorAll<HTMLElement>("[data-transcript-row-key]")]
      return {
        question: head.textContent?.includes("Rust docs") ?? false,
        rowAfterHead: rows[rows.indexOf(head as HTMLElement) + 1] === next,
        gap: answers.getBoundingClientRect().top - card.bottom,
        headBottom: head.getBoundingClientRect().bottom,
        nextTop: next.getBoundingClientRect().top,
      }
    })
    assert.ok(seam.question, "the open question is the one drawn at the head")
    assert.ok(seam.rowAfterHead, "the Answers card's row is the first under the head stack")
    assert.ok(seam.nextTop >= seam.headBottom - 0.5, `the Answers row starts below the stack, not over it (${seam.nextTop} vs ${seam.headBottom})`)
    assert.equal(Math.round(seam.gap), 14, `STEP between the question card and the Answers card, got ${seam.gap}px`)
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
