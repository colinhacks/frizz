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
//
// THE HEADER'S CONTROLS TOO, where the desktop header is drawn (the pane). The snooze menu, the check that
// marks the thread done, the action strip and the title took every delta with the header until 2026-12-18:
// 8 renders each for 8 deltas, the menu with about eleven Radix components a time. They render only when what
// they draw changes now (SnoozeMenu.tsx, ThreadLifecycle.tsx StateButton, HeaderActions.tsx, ThreadTitle.tsx),
// and each is shown rendering once for a delta that changes what it draws and not for the others.
const DELTAS = 8
/** The header's controls, by the name the render scan knows each by. */
const HEADER_CONTROLS = { snooze: "SnoozeMenu", done: "StateButton", actions: "HeaderActionStrip", title: "ThreadTitle" } as const
type HeaderCounts = Record<keyof typeof HEADER_CONTROLS, number>
const SURFACES = [
  { name: "a phone's drawer", surface: "drawer", viewport: { width: 390, height: 844, isMobile: true, hasTouch: true } },
  { name: "a desktop board's pane", surface: "pane", viewport: { width: 1200, height: 900 } },
]
const TODO = { id: "todo-1", text: "Approve the deploy", done: false, staged: false }
const ASKED = { id: "qst_0002bbbb", askedAt: "2026-12-01T09:00:27.000Z", spec: { kind: "question", question: "Which store keeps the retry count?", options: [{ label: "Memory" }, { label: "Disk" }] } }
for (const { name, surface, viewport } of SURFACES) {
  test(`in ${name}, a board delta to the open thread renders its prompt box, the stacks at its tail and the header's controls only when it changes what they read`, { skip: !baseUrl, timeout: 90_000 }, async () => {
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
      const renders = await page.evaluate((controls) => {
        const records = (window as unknown as { __frizzScan: Scan }).__frizzScan.records
        const count = (component: string) => records.get(component)?.count ?? 0
        const header = Object.fromEntries(Object.entries(controls).map(([key, component]) => [key, count(component)])) as HeaderCounts
        return { surface: count("ChatView"), threadHeader: count("ThreadHeader"), box: count("LocalThreadComposerBox"), interactions: count("InteractionStack"), questions: count("RegisteredQuestionStack"), header }
      }, HEADER_CONTROLS)
      // The surface itself takes every delta: a scan that stopped seeing them must fail here, not pass the zeros.
      assert.ok(renders.surface >= DELTAS, `the surface re-renders for each delta (${renders.surface})`)
      assert.deepEqual({ box: renders.box, interactions: renders.interactions, questions: renders.questions }, { box: 0, interactions: 0, questions: 0 })
      if (surface === "pane") {
        assert.ok(renders.threadHeader >= DELTAS, `the header re-renders for each delta (${renders.threadHeader})`)
        assert.deepEqual(renders.header, { snooze: 0, done: 0, actions: 0, title: 0 }, "the header's controls render nothing")
      }

      // Each delta below changes one thing one of them reads, and stays changed for the next.
      const touch = (patch: object) => page.evaluate((p) => (window as unknown as { __tailFixture: Fixture }).__tailFixture.touch(p), patch)
      const after = async (delta: () => Promise<unknown>, times = 1) => {
        await page.evaluate(() => (window as unknown as { __frizzScan: Scan }).__frizzScan.reset())
        for (let i = 0; i < times; i++) {
          await delta()
          await new Promise((resolve) => setTimeout(resolve, 150))
        }
        await new Promise((resolve) => setTimeout(resolve, 300))
        return page.evaluate((controls) => {
          const records = (window as unknown as { __frizzScan: Scan }).__frizzScan.records
          const count = (component: string) => records.get(component)?.count ?? 0
          const header = Object.fromEntries(Object.entries(controls).map(([key, component]) => [key, count(component)])) as HeaderCounts
          return { box: count("LocalThreadComposerBox"), interactions: count("InteractionStack"), questions: count("RegisteredQuestionStack"), header }
        }, HEADER_CONTROLS)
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

      if (surface === "pane") {
        // Each of the header's controls, for a delta that changes what it draws: once, and none of the others.
        const only = (control: string) => ({ snooze: 0, done: 0, actions: 0, title: 0, [control]: 1 })
        const header = async (patch: object) => (await after(() => touch(patch))).header
        assert.deepEqual(await header({ snooze: { kind: "until", until: new Date(Date.now() + 3_600_000).toISOString() } }), only("snooze"), "a snooze set renders the snooze menu")
        await page.waitForSelector("[data-snooze-menu][data-snoozed='true']", { timeout: 5000 })
        assert.deepEqual(await header({ labels: ["deploy"] }), only("actions"), "a label put on renders the action strip")
        assert.deepEqual(await header({ title: "Retry failed chunks with backoff" }), only("title"), "a new name renders the title")
        // The park "Until activity" is drawn by the menu, and is what the check's dialog offers or not.
        const parked = await header({ snooze: { kind: "activity", since: new Date().toISOString() } })
        assert.deepEqual(parked, { ...only("snooze"), done: 1 }, "until activity renders the menu and the check")
        assert.deepEqual((await after(() => touch({}), 3)).header, { snooze: 0, done: 0, actions: 0, title: 0 }, "and the same thread again renders none of them")

        // WHAT A CONTROL WORKS OUT FROM THE CLOCK changes with no field changing: a snooze's deadline passes,
        // a new thread's startup grace runs out. Worked out inside a memo's comparison, both snapshots read the
        // same clock and agree, so the control kept what it drew before the deadline. The header works these
        // out as it renders and hands them down as props, and each is shown here following a delta that
        // changes nothing but the time it arrives at. The page's clock is moved on rather than waited out.
        const advanceClock = (ms: number) => page.evaluate((by) => {
          const w = window as unknown as { __clockOffset?: number }
          if (w.__clockOffset === undefined) {
            const real = Date.now.bind(Date)
            w.__clockOffset = 0
            Date.now = () => real() + (w.__clockOffset ?? 0)
          }
          w.__clockOffset += by
        }, ms)
        const pageNow = () => page.evaluate(() => Date.now())
        const settle = () => new Promise((resolve) => setTimeout(resolve, 300))
        // Each is collected rather than thrown, so one miss does not hide the next.
        const missed: string[] = []
        const expect = (ok: boolean, what: string) => {
          if (!ok) missed.push(what)
        }
        const armed = () => page.evaluate(() => document.querySelector("[data-snooze-menu]")?.getAttribute("data-snoozed"))
        // A bump whose time has come: the server keeps its deadline until the bump's wake has run, so the board
        // still carries it, and the clock goes back to plain on the next delta.
        await touch({ snooze: { kind: "until", until: new Date((await pageNow()) + 10_000).toISOString(), prompt: "Check whether CI went green" } })
        await settle()
        assert.equal(await armed(), "true", "a bump armed for later draws the clock armed")
        await advanceClock(20_000)
        await touch({})
        await settle()
        expect(await armed() === "false", "once its time has passed, the next delta draws the clock plain")
        // A session killed by a usage limit and snoozed offers no Retry until the snooze is over; when it
        // wakes, the server clears the deadline, and Retry is offered again.
        const retry = () => page.evaluate(() => document.querySelector("[data-thread-header] [aria-label='Retry exited session']") !== null)
        await touch({ runtime: "exited", questions: [], snooze: { kind: "until", until: new Date((await pageNow()) + 10_000).toISOString() }, limitPause: { backend: "claude", window: "session", at: new Date(await pageNow()).toISOString(), autoResume: false } })
        await settle()
        assert.equal(await retry(), false, "a snoozed session offers no Retry")
        await advanceClock(20_000)
        await page.evaluate(() => (window as unknown as { __tailFixture: Fixture }).__tailFixture.touch(() => ({ snooze: undefined })))
        await settle()
        expect(await retry(), "the session it wakes to offers Retry")
        // A Codex thread just started, named by a guess: its startup placeholder stands for a short grace and
        // gives way to a fallback name after it, on whatever delta comes next.
        const shownTitle = () => page.evaluate(() => document.querySelector("[data-thread-header] .group\\/thread-title")?.firstElementChild?.textContent ?? "")
        await page.evaluate(() => (window as unknown as { __tailFixture: Fixture }).__tailFixture.touch(() => ({ runtime: "running", limitPause: undefined, backend: "codex", titleAuto: true, aiTitle: undefined, spawnedAt: new Date(Date.now() - 1000).toISOString() })))
        await settle()
        const placeholder = await shownTitle()
        await advanceClock(20_000)
        await touch({})
        await settle()
        const named = await shownTitle()
        expect(Boolean(named) && named !== placeholder, `the startup placeholder gives way after its grace (${placeholder} → ${named})`)
        // THE MENU OPENED BETWEEN DELTAS: the clock moves on with no delta at all, and the menu, opened then,
        // reads it again from the deadline it was handed. A deadline passed while nothing arrived offers no
        // Wake now, and one that was tomorrow before midnight is today after it.
        const openMenu = async () => {
          await page.click("[data-snooze-menu]")
          await page.waitForSelector("[role=menu]", { timeout: 3000 })
          return page.evaluate(() => ({
            state: document.querySelector("[role=menu]")?.firstElementChild?.textContent ?? "",
            wakeNow: document.querySelector("[role=menu] .lucide-alarm-clock-off") !== null,
          }))
        }
        const closeMenu = async () => {
          await page.keyboard.press("Escape")
          await page.waitForFunction(() => document.querySelector("[role=menu]") === null, { timeout: 3000 })
        }
        await touch({ snooze: { kind: "until", until: new Date((await pageNow()) + 10_000).toISOString() } })
        await settle()
        const beforeDeadline = await openMenu()
        await closeMenu()
        await advanceClock(20_000)
        const afterDeadline = await openMenu()
        await closeMenu()
        expect(beforeDeadline.wakeNow && !afterDeadline.wakeNow, `a menu opened after its deadline, with no delta since, offers no Wake now (${afterDeadline.state})`)
        // A minute before midnight, a wake an hour later is tomorrow's; twenty seconds later, it is today's.
        const toMidnight = await page.evaluate(() => {
          const now = new Date(Date.now())
          const before = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 50).getTime()
          return (before > now.getTime() ? before : before + 86_400_000) - now.getTime()
        })
        await advanceClock(toMidnight)
        await touch({ snooze: { kind: "until", until: new Date((await pageNow()) + 59 * 60_000 + 10_000).toISOString() } })
        await settle()
        const beforeMidnight = await openMenu()
        await closeMenu()
        await advanceClock(20_000)
        const afterMidnight = await openMenu()
        await closeMenu()
        expect(afterMidnight.state !== beforeMidnight.state, `a menu opened past midnight, with no delta since, names the wake's new day (${beforeMidnight.state} → ${afterMidnight.state})`)
        assert.deepEqual(missed, [], "what the header works out from the clock follows it")
      }
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })
}
