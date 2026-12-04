import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { createRpcClient } from "../../../../scripts/lib/rpc-client.mjs"

// OPEN-QUESTIONS JUMP BAR, END TO END (components/OpenQuestionsCount.tsx): on a thread whose open
// questions are placed mid-message or buried many turns above the tail, the count and up/down arrows on the
// line above the prompt box stay in sight and jump directly to each question — whether already mounted in
// the DOM or virtualized out — and clear once the questions are answered.
//
// Boot a disposable stack:
//   nub scripts/adhoc-stack.mjs --port=45917 --project=/tmp/a
// Its first JSON line carries `home` and `project`. Then run:
//   FRIZZ_OPEN_QUESTIONS_NAV_E2E_URL=http://127.0.0.1:45917 \
//   FRIZZ_OPEN_QUESTIONS_NAV_E2E_HOME=<home> \
//   FRIZZ_OPEN_QUESTIONS_NAV_E2E_PROJECT=<project> \
//   nub run test packages/web/src/components/openQuestionsNav.e2e.test.ts
const baseUrl = process.env.FRIZZ_OPEN_QUESTIONS_NAV_E2E_URL
const home = process.env.FRIZZ_OPEN_QUESTIONS_NAV_E2E_HOME
const projectDir = process.env.FRIZZ_OPEN_QUESTIONS_NAV_E2E_PROJECT

test("the open-questions bar above the prompt box jumps to embedded and virtualized questions and clears on answer", {
  skip: !baseUrl || !home || !projectDir,
  timeout: 120_000,
}, async () => {
  const api = createRpcClient(baseUrl!)
  const board = await api.query("board") as { projectId: string; projectSlug: string }
  const db = join(home!, ".frizz", "ui.db")
  const jsonlDir = join(home!, ".claude", "projects", realpathSync(projectDir!).replaceAll("/", "-"))
  mkdirSync(jsonlDir, { recursive: true })

  // 1. Seed a thread with two questions embedded mid-message above long trailing prose.
  const embeddedSlug = "open-qnav-embedded"
  const embeddedSession = "42e85cbe-3333-4000-9000-000000000001"
  execFileSync("sqlite3", [db, `DELETE FROM thread_question WHERE project_id = '${board.projectId}' AND thread_slug IN ('${embeddedSlug}', 'open-qnav-virtualized');`])
  execFileSync("sqlite3", [db, `INSERT OR REPLACE INTO session
    (project_id, slug, session_id, thread_name, spawned_at, title, backend, claude_runtime, model, effort, permission_mode, rested_at)
    VALUES ('${board.projectId}', '${embeddedSlug}', '${embeddedSession}', 'frizz-${embeddedSlug}',
    '2026-12-01T20:00:00Z', 'Embedded questions', 'claude', 'broker', 'opus', 'high', 'default', '2026-12-01T20:07:09Z')`])
  const embeddedAsk = await api.mutate("ask", {
    slug: embeddedSlug,
    questions: [
      {
        handle: "first-choice",
        kind: "question",
        question: "How should directory scanning skip ignored files?",
        options: [
          { label: "Fixed directories only", description: "Consistent across git and jj", recommended: true },
          { label: "Parse .gitignore files", description: "Partial copy of git rules" },
        ],
      },
      {
        handle: "second-choice",
        kind: "question",
        question: "Should conflict checks match markers without a trailing space?",
        options: [
          { label: "Yes, match end of line", recommended: true },
          { label: "Keep trailing space required" },
        ],
      },
    ],
  }) as { registered: Array<{ id: string }> }
  const [q1Id, q2Id] = embeddedAsk.registered.map((q) => q.id)
  const trailing = Array.from({ length: 12 }, (_, i) => `### Trailing section ${i + 1}\n\nDetailed notes on non-blocking cleanup item ${i + 1} so the bottom of the thread sits well below both embedded questions.`).join("\n\n")
  writeFileSync(join(jsonlDir, `${embeddedSession}.jsonl`), [
    JSON.stringify({ type: "user", uuid: "eu-1", timestamp: "2026-12-01T20:01:00.000Z", message: { role: "user", content: "Audit git-dependent logic." } }),
    JSON.stringify({
      type: "assistant",
      uuid: "ea-1",
      timestamp: "2026-12-01T20:07:09.000Z",
      message: {
        role: "assistant",
        stop_reason: "end_turn",
        content: [{
          type: "text",
          text: `## 1. Directory scanning\n\n\`\`\`question\nid: first-choice\n\`\`\`\n\n## 2. Conflict markers\n\n\`\`\`question\nid: second-choice\n\`\`\`\n\n${trailing}`,
        }],
      },
    }),
  ].join("\n") + "\n")

  // 2. Seed a 35-message virtualized thread where the first question is unmounted at the tail.
  const virtSlug = "open-qnav-virtualized"
  const virtSession = "42e85cbe-4444-4000-9000-000000000002"
  execFileSync("sqlite3", [db, `INSERT OR REPLACE INTO session
    (project_id, slug, session_id, thread_name, spawned_at, title, backend, claude_runtime, model, effort, permission_mode, rested_at)
    VALUES ('${board.projectId}', '${virtSlug}', '${virtSession}', 'frizz-${virtSlug}',
    '2026-12-01T20:00:00Z', 'Virtualized questions', 'claude', 'broker', 'opus', 'high', 'default', '2026-12-01T20:40:00Z')`])
  const virtAsk = await api.mutate("ask", {
    slug: virtSlug,
    questions: [
      { handle: "early-q", kind: "question", question: "Early virtualized question?", options: [{ label: "Yes", recommended: true }, { label: "No" }] },
      { handle: "late-q", kind: "question", question: "Late question near the tail?", options: [{ label: "Ship", recommended: true }, { label: "Wait" }] },
    ],
  }) as { registered: Array<{ id: string }> }
  const [earlyId] = virtAsk.registered.map((q) => q.id)
  // Stamp early-q's asked_at at va-0's timestamp so it belongs to the first rest rather than the tail.
  execFileSync("sqlite3", [db, `UPDATE thread_question SET asked_at = ${Date.parse("2026-12-01T20:02:00.000Z")} WHERE id = '${earlyId}';`])
  let sec = 0
  const ts = () => new Date(Date.parse("2026-12-01T20:01:00.000Z") + (sec += 30) * 1000).toISOString()
  const virtLines = [
    JSON.stringify({ type: "user", uuid: "vu-0", timestamp: ts(), message: { role: "user", content: "Audit every module." } }),
    JSON.stringify({ type: "assistant", uuid: "va-0", timestamp: ts(), message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "First call:\n\n```question\nid: early-q\n```" }] } }),
    ...Array.from({ length: 12 }, (_, i) => [
      JSON.stringify({ type: "user", uuid: `vu-${i + 1}`, timestamp: ts(), message: { role: "user", content: `Check module ${i + 1} next.` } }),
      JSON.stringify({ type: "assistant", uuid: `va-${i + 1}`, timestamp: ts(), message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: `### Module ${i + 1}\n\nVerified module ${i + 1} across all call sites and confirmed zero remaining subprocess calls.` }] } }),
    ]).flat(),
    JSON.stringify({ type: "user", uuid: "vu-end", timestamp: ts(), message: { role: "user", content: "Wrap up." } }),
    JSON.stringify({ type: "assistant", uuid: "va-end", timestamp: ts(), message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Final call:\n\n```question\nid: late-q\n```\n\nDone auditing." }] } }),
  ]
  writeFileSync(join(jsonlDir, `${virtSession}.jsonl`), `${virtLines.join("\n")}\n`)

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 })
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])
    await page.evaluateOnNewDocument(() => localStorage.removeItem("frizz.threadPanePrototype.v1"))
    page.on("pageerror", (e) => errors.push(String(e)))
    page.on("console", (m) => {
      const url = m.location().url ?? ""
      if (m.type() === "error" && !/\/_frizz\/(control\/status|project-icon)/.test(url)) errors.push(m.text())
    })

    // 1. Embedded questions on the board's one-thread pane.
    const surface = `[data-thread-surface="${embeddedSlug}"]`
    await page.goto(`${baseUrl}/project/${board.projectSlug}?thread=${embeddedSlug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector(`${surface} [data-open-questions="2"]`, { visible: true, timeout: 30_000 })
    await new Promise((r) => setTimeout(r, 400))

    // Scroll to the tail so both embedded questions are off-screen above.
    await page.evaluate((s) => {
      const sc = document.querySelector<HTMLElement>(`${s} [data-virtualized-transcript-scroll]`)!
      sc.scrollTop = sc.scrollHeight
    }, surface)
    await new Promise((r) => setTimeout(r, 200))

    const inView = (sel: string, id: string) => page.evaluate((s, qid) => {
      const sc = document.querySelector<HTMLElement>(`${s} [data-virtualized-transcript-scroll]`)!
      const card = sc.querySelector<HTMLElement>(`[data-question-id="${qid}"]`)
      if (!card) return { mounted: false, inView: false, jump: Boolean(document.querySelector(`${s} [data-jump-to-latest]`)) }
      const sr = sc.getBoundingClientRect()
      const cr = card.getBoundingClientRect()
      return {
        mounted: true,
        inView: cr.top >= sr.top - 2 && cr.bottom <= sr.bottom + 2,
        jump: Boolean(document.querySelector(`${s} [data-jump-to-latest]`)),
      }
    }, sel, id)

    assert.equal((await inView(surface, q1Id)).inView, false, "Q1 starts scrolled off-screen above")

    await page.click(`${surface} [data-open-questions] > button`)
    await new Promise((r) => setTimeout(r, 250))
    const atQ1 = await inView(surface, q1Id)
    assert.equal(atQ1.inView, true, "clicking the count scrolls Q1 into view")
    assert.equal(atQ1.jump, true, "Jump to latest appears once scrolled up to Q1")

    await page.click(`${surface} [data-open-questions] button[aria-label="Next question"]`)
    await new Promise((r) => setTimeout(r, 250))
    assert.equal((await inView(surface, q2Id)).inView, true, "Next question scrolls Q2 into view")

    await page.click(`${surface} [data-open-questions] button[aria-label="Previous question"]`)
    await new Promise((r) => setTimeout(r, 250))
    assert.equal((await inView(surface, q1Id)).inView, true, "Previous question steps back to Q1")

    // Dismissing both questions clears the jump bar.
    await api.mutate("dismissQuestions", { slug: embeddedSlug, ids: [q1Id, q2Id] })
    await page.waitForFunction((s) => !document.querySelector(`${s} [data-open-questions]`), { timeout: 10_000 }, surface)

    // 2. Virtualized 40-row thread in the drawer (windowStart === 0): early question is unmounted at the tail and jumps into view.
    const vSurface = `.frizz-sheet-panel [data-thread-surface="${virtSlug}"]`
    await page.goto(`${baseUrl}/project/${board.projectSlug}/status/active?thread=${virtSlug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector(`${vSurface} [data-open-questions="2"]`, { visible: true, timeout: 30_000 })
    await new Promise((r) => setTimeout(r, 500))
    await page.evaluate((s) => {
      const sc = document.querySelector<HTMLElement>(`${s} [data-virtualized-transcript-scroll]`)!
      sc.scrollTop = sc.scrollHeight
    }, vSurface)
    await new Promise((r) => setTimeout(r, 300))
    assert.equal((await inView(vSurface, earlyId)).mounted, false, "early-q is virtualized out at the tail")

    await page.click(`${vSurface} [data-open-questions] > button`)
    await page.waitForFunction(
      (s, qid) => {
        const sc = document.querySelector<HTMLElement>(`${s} [data-virtualized-transcript-scroll]`)
        const card = sc?.querySelector<HTMLElement>(`[data-question-id="${qid}"]`)
        if (!sc || !card) return false
        const sr = sc.getBoundingClientRect()
        const cr = card.getBoundingClientRect()
        return cr.top >= sr.top - 2 && cr.bottom <= sr.bottom + 2
      },
      { timeout: 5_000 },
      vSurface,
      earlyId,
    )

    // 3. A pick that opens a follow-up counts it: one registration, two questions on screen.
    const fuSlug = "open-qnav-followup"
    const fuSession = "42e85cbe-5555-4000-9000-000000000003"
    execFileSync("sqlite3", [db, `DELETE FROM thread_question WHERE project_id = '${board.projectId}' AND thread_slug = '${fuSlug}';`])
    execFileSync("sqlite3", [db, `INSERT OR REPLACE INTO session
      (project_id, slug, session_id, thread_name, spawned_at, title, backend, claude_runtime, model, effort, permission_mode, rested_at)
      VALUES ('${board.projectId}', '${fuSlug}', '${fuSession}', 'frizz-${fuSlug}',
      '2026-12-01T20:00:00Z', 'Follow-up question', 'claude', 'broker', 'opus', 'high', 'default', '2026-12-01T20:05:00Z')`])
    await api.mutate("ask", {
      slug: fuSlug,
      questions: [{
        handle: "store",
        kind: "question",
        question: "Should the settings store use SQLite or a JSON file?",
        options: [
          { label: "SQLite", recommended: true, followUps: [{ handle: "store-path", kind: "question", question: "Where should the database file live?", options: [{ label: "Beside the sessions database" }, { label: "In .frizz/" }] }] },
          { label: "JSON file" },
        ],
      }],
    })
    writeFileSync(join(jsonlDir, `${fuSession}.jsonl`), [
      JSON.stringify({ type: "user", uuid: "fu-1", timestamp: "2026-12-01T20:01:00.000Z", message: { role: "user", content: "Pick a settings store." } }),
      JSON.stringify({ type: "assistant", uuid: "fa-1", timestamp: "2026-12-01T20:05:00.000Z", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "One call:\n\n```question\nid: store\n```" }] } }),
    ].join("\n") + "\n")
    const fuSurface = `[data-thread-surface="${fuSlug}"]`
    await page.goto(`${baseUrl}/project/${board.projectSlug}?thread=${fuSlug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector(`${fuSurface} [data-open-questions="1"]`, { visible: true, timeout: 30_000 })
    const pick = (label: string) => page.evaluate((s, l) => {
      const option = [...document.querySelectorAll<HTMLElement>(`${s} [data-question-option]`)].find((o) => o.textContent?.includes(l))
      option!.querySelector<HTMLButtonElement>("button")!.click()
    }, fuSurface, label)
    await pick("SQLite")
    await page.waitForSelector(`${fuSurface} [data-open-questions="2"]`, { timeout: 5_000 })
    assert.match(await page.$eval(`${fuSurface} [data-open-questions] > button`, (b) => b.textContent ?? ""), /2 questions/)
    await pick("JSON file")
    await page.waitForSelector(`${fuSurface} [data-open-questions="1"]`, { timeout: 5_000 })

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
