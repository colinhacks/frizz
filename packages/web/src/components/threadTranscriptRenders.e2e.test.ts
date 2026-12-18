import assert from "node:assert/strict"
import test from "node:test"

// WHAT A CHANGE TO A RUNNING THREAD'S TRANSCRIPT COSTS THE PAGE. A running thread's transcript changes
// several times a second, and each change reaches the page as a `transcript-tail` frame. Until 2026-12-18
// every one re-rendered every message on screen: each message read the transcript model, which is new on
// every change, and the rows a run of tool calls draws were rebuilt as new objects on every change too. On
// a phone watching a running thread that was 639 message renders in 15s for 41 changes. Now a message
// renders when it arrives or changes, and only then (ThreadSurface.tsx MessageMeaning, ChatView.tsx
// sharedRows), and so does what stands at the tail beside it.
//
// Drives transcript-tail-fixture: the real thread view, fed as the socket feeds it. Skipped unless
// FRIZZ_TRANSCRIPT_TAIL_E2E_URL names a vite serving the fixtures (scripts/e2e-web.mjs sets it).
const baseUrl = process.env.FRIZZ_TRANSCRIPT_TAIL_E2E_URL

type Scan = { reset(): void; records: Map<string, { count: number }> }
type Fixture = { narrate(): void; stream(): void; call(): void; finish(): void; touch(patch?: object | ((thread: { questions?: unknown[] }) => object)): void; messages(): number }
const STEPS = 6

for (const viewport of [{ name: "phone", width: 390, height: 844, isMobile: true, hasTouch: true }, { name: "desktop", width: 1200, height: 900 }]) {
  test(`on a ${viewport.name}, a change to a running thread's transcript renders the message it touched and no other`, { skip: !baseUrl, timeout: 90_000 }, async () => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    try {
      const page = await browser.newPage()
      await page.setViewport({ ...viewport, deviceScaleFactor: 1 })
      const errors: string[] = []
      page.on("pageerror", (e) => errors.push(String(e)))
      await page.goto(`${baseUrl}/transcript-tail-fixture.html?scan=1`, { waitUntil: "networkidle0" })
      await page.waitForSelector("[data-transcript-source-id]")
      await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
      // The rows above the reader are measured in batches after the first paint; let that finish.
      await new Promise((resolve) => setTimeout(resolve, 1500))
      // The question the worker left standing is on screen, in place, so its stack is counted below, and so is
      // the human's answer to the fenced question before it, so the message it pairs with is counted too.
      await page.waitForSelector("[data-virtualized-transcript] [data-question-id='qst_0001aaaa']", { timeout: 5000 })
      await page.waitForSelector("[data-transcript-source-id='u1']", { timeout: 5000 })

      const fixture = (action: keyof Fixture) => page.evaluate((a) => { (window as unknown as { __tailFixture: Fixture }).__tailFixture[a]() }, action)
      const settle = () => new Promise((resolve) => setTimeout(resolve, 250))
      // A message row the list MOUNTS renders its message once, and that is no re-render: the window is full,
      // so each change drops a message off the head and the rows above the reader shift into the list's
      // overscan. Every mount is counted, and every render past them is a message drawn again.
      await page.evaluate(() => {
        const w = window as unknown as { __mounts: number }
        w.__mounts = 0
        new MutationObserver((records) => {
          for (const record of records) for (const node of record.addedNodes) if (node instanceof HTMLElement && node.dataset.transcriptSourceId) w.__mounts++
        }).observe(document.querySelector("[data-virtualized-transcript]")!, { childList: true })
      })
      const reset = () => page.evaluate(() => {
        (window as unknown as { __frizzScan: Scan }).__frizzScan.reset()
        ;(window as unknown as { __mounts: number }).__mounts = 0
      })
      const renders = () => page.evaluate(() => {
        const records = (window as unknown as { __frizzScan: Scan }).__frizzScan.records
        const count = (name: string) => records.get(name)?.count ?? 0
        return { mounts: (window as unknown as { __mounts: number }).__mounts, message: count("ThreadMessage"), body: count("MessageBody"), list: count("VirtualizedThreadTranscript"), slot: count("RuntimeStatusSlot"), stack: count("RegisteredQuestionStack"), jump: count("JumpToLatest") }
      })
      const shown = () => page.evaluate(() => [...document.querySelectorAll("[data-transcript-source-id]")].map((row) => (row as HTMLElement).dataset.transcriptSourceId))

      // New messages: each new line draws once, and nothing already on screen draws again.
      await reset()
      for (let i = 0; i < STEPS; i++) {
        await fixture("narrate")
        await settle()
      }
      await settle()
      const appended = await renders()
      // Exact, not "at most": a scan that stopped seeing renders must fail here rather than pass the zeros.
      assert.ok(appended.list >= STEPS, `the list itself reads every change (${appended.list})`)
      assert.ok(appended.mounts >= STEPS, `a row for each new message (${appended.mounts})`)
      assert.equal(appended.message, appended.mounts, "each message renders when its row mounts, and no message already drawn renders again")
      assert.equal(appended.body, appended.mounts)
      const ids = await shown()
      for (let i = 0; i < STEPS; i++) assert.ok(ids.includes(`s${14 + i}`), `the new message s${14 + i} is drawn`)
      // The question standing in place stays as it was while it is the same question. (Jump to latest is not
      // counted here: the rows sliding under the reader can take the list off its end for a frame, and then
      // the button is handed a real change. The in-place change below moves nothing.)
      assert.equal(appended.stack, 0, "the question standing in place renders nothing")

      // A message already drawn changes: it renders, alone.
      await reset()
      await fixture("stream")
      await settle()
      const streamed = await renders()
      assert.equal(streamed.message - streamed.mounts, 1, "the message that grew renders, and no other")
      assert.deepEqual({ stack: streamed.stack, jump: streamed.jump }, { stack: 0, jump: 0 }, "and nothing at the tail beside it")
      assert.ok(await page.evaluate(() => document.querySelector("[data-transcript-source-id='s19']")?.textContent?.includes("And then the next part of it.")), "with its new words")

      // A call starts and its result lands: both are the slot's, which draws the live run at the tail, and
      // no message renders for either. The next words settle the run into the transcript: the call and the
      // words are the two messages that render.
      await reset()
      await fixture("call")
      await settle()
      await fixture("finish")
      await settle()
      const calling = await renders()
      assert.equal(calling.message, calling.mounts, "the live run is the slot's, and no message renders for it")
      assert.ok(calling.slot >= 1, "the slot follows the call")
      await reset()
      await fixture("narrate")
      await settle()
      const settled = await renders()
      assert.equal(settled.message - settled.mounts, 0, "the settled call and the new words render as they mount, and nothing else renders")
      assert.ok(settled.mounts >= 2)
      const after = await shown()
      assert.ok(after.includes("c19") && after.includes("s20"), "both are drawn")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}

// WHAT A BOARD DELTA TO THE OPEN THREAD COSTS ITS PROMPT BOX. A running thread's row on the board changes
// several times a second (its last line, its activity time), and the surface showing it re-renders for each.
// Until 2026-12-18 the prompt box did too, with its model picker and sheets, and so did the stacks at the
// transcript's tail: the box rendered 58 times in 13s in a phone's drawer with nobody typing. They read only
// what they draw of the thread now (hooks.ts useThreadPick, the stacks' memo comparisons), and the surface
// hands the box props it holds still (ChatView opsLine, phoneBarOverride). Each delta here is the thread
// again as a new object, every list in it new, with its last line and activity time moved on: nothing the
// box or the stacks draw. The fixture's standing question keeps the question stack drawn throughout.
//
// And the other way: a delta that changes what one of them reads still renders it, for each way it reads the
// thread (the box's pick and its model strip's, each stack's comparison), so a field left out of a pick or a
// comparison fails here rather than leaving a stale control on screen.
const DELTAS = 8
const SURFACES = [
  { name: "a phone's drawer", surface: "drawer", viewport: { width: 390, height: 844, isMobile: true, hasTouch: true } },
  { name: "a desktop board's pane", surface: "pane", viewport: { width: 1200, height: 900 } },
]
const TODO = { id: "todo-1", text: "Approve the deploy", done: false, staged: false }
const ASKED = { id: "qst_0002bbbb", askedAt: "2026-12-01T09:00:27.000Z", spec: { kind: "question", question: "Which store keeps the retry count?", options: [{ label: "Memory" }, { label: "Disk" }] } }
for (const { name, surface, viewport } of SURFACES) {
  test(`in ${name}, a board delta to the open thread renders its prompt box and the stacks at its tail only when it changes what they read`, { skip: !baseUrl, timeout: 90_000 }, async () => {
    const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
    const browser = await launchHeadless()
    try {
      const page = await browser.newPage()
      await page.setViewport({ ...viewport, deviceScaleFactor: 1 })
      const errors: string[] = []
      page.on("pageerror", (e) => errors.push(String(e)))
      await page.goto(`${baseUrl}/transcript-tail-fixture.html?scan=1&surface=${surface}`, { waitUntil: "load" })
      await page.waitForSelector("[data-transcript-source-id]")
      await page.waitForSelector("[data-thread-composer-box] textarea")
      await page.waitForSelector("[data-question-id]")
      await page.waitForFunction(() => Boolean((window as unknown as { __frizzScan?: Scan }).__frizzScan))
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
      for (let i = 0; i < DELTAS; i++) {
        await page.evaluate(() => (window as unknown as { __tailFixture: Fixture }).__tailFixture.touch())
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
      const renders = await page.evaluate(() => {
        const records = (window as unknown as { __frizzScan: Scan }).__frizzScan.records
        const count = (component: string) => records.get(component)?.count ?? 0
        return { surface: count("ChatView"), box: count("LocalThreadComposerBox"), interactions: count("InteractionStack"), questions: count("RegisteredQuestionStack") }
      })
      // The surface itself takes every delta: a scan that stopped seeing them must fail here, not pass the zeros.
      assert.ok(renders.surface >= DELTAS, `the surface re-renders for each delta (${renders.surface})`)
      assert.deepEqual({ box: renders.box, interactions: renders.interactions, questions: renders.questions }, { box: 0, interactions: 0, questions: 0 })

      // Each delta below changes one thing one of them reads, and stays changed for the next.
      const touch = (patch: object) => page.evaluate((p) => (window as unknown as { __tailFixture: Fixture }).__tailFixture.touch(p), patch)
      const after = async (delta: () => Promise<unknown>, times = 1) => {
        await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
        for (let i = 0; i < times; i++) {
          await delta()
          await new Promise((resolve) => setTimeout(resolve, 150))
        }
        await new Promise((resolve) => setTimeout(resolve, 300))
        return page.evaluate(() => {
          const records = (window as unknown as { __frizzScan: Scan }).__frizzScan.records
          const count = (component: string) => records.get(component)?.count ?? 0
          return { box: count("LocalThreadComposerBox"), interactions: count("InteractionStack"), questions: count("RegisteredQuestionStack") }
        })
      }
      // The box's own pick, and a list in it: a step handed to the human, then the same list again as a new
      // array on each delta, then the step ticked.
      assert.ok((await after(() => touch({ humanTodos: [TODO] }))).box > 0, "a step handed to the human renders the box")
      assert.equal((await after(() => touch({}), 3)).box, 0, "the same steps again, as a new list, do not")
      assert.ok((await after(() => touch({ humanTodos: [{ ...TODO, done: true }] }))).box > 0, "a ticked step renders the box")
      // The model strip's pick.
      assert.ok((await after(() => touch({ model: "claude-tail-fixture-2" }))).box > 0, "a new model renders the box")
      // The request stack's session: the board says no request is pending.
      assert.ok((await after(() => touch({ pendingInteraction: false }))).interactions > 0, "a change to the pending requests renders the request stack")
      // The question stack's questions: a second one is asked, and its card is drawn.
      const ask = () => page.evaluate((asked) => (window as unknown as { __tailFixture: Fixture }).__tailFixture.touch((thread) => ({ questions: [...(thread.questions ?? []), asked] })), ASKED)
      assert.ok((await after(ask)).questions > 0, "a new question renders the question stack")
      await page.waitForSelector(`[data-question-id='${ASKED.id}']`, { timeout: 5000 })
      // A fork's messages are rebuilt on every delta to it (withForkDividers), so an answer on its way to the
      // worker was worked out again as a new list each time and handed to the question stack at the tail.
      assert.ok((await after(() => touch({ forkedFrom: { slug: "tail-fixture-source", at: "s1", cutAt: "2026-12-01T09:00:01.000Z" }, answersInFlight: "Answers:\n1. Back off" }))).questions > 0, "an answer on its way renders the question stack")
      assert.equal((await after(() => touch({}), 3)).questions, 0, "the same answer on its way, worked out again, does not")
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}
