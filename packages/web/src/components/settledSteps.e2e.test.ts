import assert from "node:assert/strict"
import test from "node:test"

// Opt-in, like every other e2e here: start `vite` in packages/web and point this at its origin (or run
// `nub run test:e2e`, which does both).
//   cd packages/web && nubx vite --port 5234 --strictPort --host 127.0.0.1 &
//   FRIZZ_SETTLED_STEPS_E2E_URL=http://127.0.0.1:5234 nub --test src/components/settledSteps.e2e.test.ts
const baseUrl = process.env.FRIZZ_SETTLED_STEPS_E2E_URL

// A STEPS CARD OUTLIVES ITS REST (2026-10-08, maintainer: "We need to continue showing the to do
// instructions even after they are complete & the thread has moved on"). Every other settled ```awaiting
// fence draws nothing; one that handed the human `steps:` keeps its card, minus the box nobody is waiting
// on any more. Pinned in the real drawer (settled-steps-fixture.html), whose transcript also holds
// an earlier settled shell wait — the negative control, which must stay invisible in every state.
//
// …AND ITS BOXES SAY WHAT THE REPLY SAID (2026-10-15, maintainer: "we should have something to indicate
// that the awaiting human block … was, in fact, completed") — inert, as a record, from the frame the
// reply's bubble is drawn. A reply in words ticks nothing.

const CARD = "[data-awaiting-background]"
// What the send carries once both boxes are ticked (lib/stepsAnswer withStepsReport): the titles as the
// worker wrote them, each ticked.
const BOTH_DONE = "Done 2 of 2:\n- [x] Run `npm login --auth-type=web` in a terminal on this machine.\n- [x] Approve the browser prompt with the **acme-bot** account."
// The reply while it is still on its way: the to-do list's report card, dimmed (AnswersCard ReplyCard).
const GHOST = "[data-steps-report].opacity-50"
const STEPS = [
  "Run npm login --auth-type=web in a terminal on this machine.",
  "Approve the browser prompt with the acme-bot account.",
]

test("a steps card stays in the transcript after its rest, ticked as its reply said", {
  skip: !baseUrl,
  timeout: 120_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()) })
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 900, height: 1000 })

    const read = async (at: string) => {
      await page.goto(`${baseUrl}/settled-steps-fixture.html?at=${at}`, { waitUntil: "networkidle0" })
      await page.waitForSelector(`${CARD} [data-awaiting-steps] li`)
      return page.evaluate((sel) => {
        const cards = [...document.querySelectorAll(sel)] as HTMLElement[]
        return {
          cards: cards.map((el) => ({
            kind: (el.querySelector("[data-card-kind]") as HTMLElement | null)?.innerText.trim(),
            title: (el.querySelector("[data-card-title]") as HTMLElement | null)?.innerText.trim(),
            steps: [...el.querySelectorAll("[data-awaiting-steps] .frizz-todo-text")].map((li) => (li as HTMLElement).innerText.trim()),
            // A box per step, ticked as far as anyone has said. Only a step the list still owes is a control.
            ticks: [...el.querySelectorAll("[data-awaiting-steps] [role=checkbox]")].map((box) => box.getAttribute("aria-checked") === "true"),
            controls: el.querySelectorAll("[data-awaiting-steps] button[role=checkbox]").length,
            // The card's own Send, drawn only where no prompt box sends the list for it.
            send: !!el.querySelector("[data-steps-send]"),
          })),
          // The earlier settled shell wait — card AND prose — must be gone.
          shellProse: document.body.innerText.includes("The release build is running in the background."),
          // …while the steps fence's own prose rides its card, once.
          stepsProse: document.body.innerText.split("The 4.2.0 tag is cut and verified.").length - 1,
          doneBubble: [...document.querySelectorAll("[data-transcript-source-id='u2']")].length,
        }
      }, CARD)
    }

    const stepsCard = { kind: "Awaiting human", title: "Sign in to npm so the acme 4.2.0 release can publish", steps: STEPS }

    // AT REST on the steps: the tail's resting card states them, WITH the box — and the transcript does
    // not draw them a second time above it.
    const rest = await read("rest")
    assert.deepEqual(rest.cards, [{ ...stepsCard, ticks: [false, false], controls: 2, send: false }], "one card, the live one, with its boxes — and the drawer's prompt box to send it")
    assert.equal(rest.shellProse, false, "a settled shell wait still draws nothing")
    assert.equal(rest.stepsProse, 1)

    // Every reply the page sends, by its words.
    const recordSends = () => page.evaluate(() => {
      const w = window as unknown as { __sent: string[] }
      w.__sent = []
      const inner = window.fetch
      window.fetch = async (input, init) => {
        if (String(input instanceof Request ? input.url : input).includes("/_frizz/rpc/followUp")) w.__sent.push(String(JSON.parse(String(init?.body ?? "{}")).message))
        return inner(input, init)
      }
    })
    const sent = () => page.evaluate(() => (window as unknown as { __sent: string[] }).__sent)
    const tick = async () => {
      for (const box of await page.$$("[data-awaiting-steps] button[role=checkbox]")) await box.click()
      await page.waitForFunction(() => [...document.querySelectorAll("[data-awaiting-steps] button[role=checkbox]")].every((box) => box.getAttribute("aria-checked") === "true"))
    }

    // THE DRAWER'S PROMPT BOX sends the ticked box, as the queue card's does.
    await recordSends()
    await tick()
    // Every commit from the Send on: the steps cards on screen, whether one still has its box, and whether
    // the reply's ghost card is drawn.
    await page.evaluate((sel, ghost) => {
      const w = window as unknown as { __commits: { cards: number; box: boolean; completed: boolean; ghost: boolean }[] }
      w.__commits = []
      new MutationObserver(() => w.__commits.push({
        cards: document.querySelectorAll(`${sel} [data-awaiting-steps]`).length,
        box: !!document.querySelector("[data-awaiting-steps] button[role=checkbox]"),
        completed: document.querySelectorAll("[data-awaiting-steps] span[role=checkbox][aria-checked=true]").length === 2,
        ghost: !!document.querySelector(ghost),
      })).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    }, CARD, GHOST)
    await page.click("[data-send-split] [data-send]")
    await page.waitForFunction(() => (window as unknown as { __sent: string[] }).__sent.length > 0, { timeout: 10_000 })
    assert.deepEqual(await sent(), [BOTH_DONE], "one reply, the checklist of both")

    // SENT, and the board still says the thread rests on these steps — this fixture's never says otherwise.
    // The send ends the rest in the render that draws its ghost (lib/steering.ts steeredSinceRest), so the live
    // card at the tail becomes the record in its message right there: the steps stay on screen through every
    // commit, and once the ghost is drawn, nobody is waiting on their box.
    await page.waitForFunction((ghost) => document.querySelector(ghost), { timeout: 10_000 }, GHOST)
    const commits = await page.evaluate(() => (window as unknown as { __commits: { cards: number; box: boolean; completed: boolean; ghost: boolean }[] }).__commits)
    assert.ok(commits.some((c) => c.ghost), "the reply's ghost card is drawn")
    assert.deepEqual(commits.filter((c) => c.cards !== 1), [], "the steps are on screen, once, in every commit")
    assert.deepEqual(commits.filter((c) => c.ghost && c.box), [], "no commit draws the ghost beside the live box")
    assert.deepEqual(commits.filter((c) => c.ghost && !c.completed), [], "every commit that draws the ghost draws the ticked record with it")
    assert.deepEqual(commits.filter((c) => !c.box && !c.completed), [], "the box is never missing in between: live, then the record")

    // ON A PHONE the bar under the drawer sends no answers (they have their own sheet), so the card draws
    // its own Send — dark until the box is ticked, and then the same ordinary reply.
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const phone = await read("rest&drawer=1")
    assert.deepEqual(phone.cards, [{ ...stepsCard, ticks: [false, false], controls: 2, send: true }], "the card's own Send, where nothing else sends the list")
    await recordSends()
    assert.equal(await page.$eval("[data-steps-send]", (b) => (b as HTMLButtonElement).disabled), true, "nothing ticked, nothing to send")
    await tick()
    await page.click("[data-steps-send]")
    await page.waitForFunction(() => (window as unknown as { __sent: string[] }).__sent.length > 0, { timeout: 10_000 })
    assert.deepEqual(await sent(), [BOTH_DONE], "one reply, the checklist of both")

    // …AND WHAT IS IN THE BAR GOES WITH IT, whichever Send is pressed (2026-12-02: a phone ticked the step
    // that asked for a screenshot with the screenshot already attached in the bar, and the card's Send left
    // it behind). An attachment is a path line in the draft, so a typed line and one attached path stand for
    // both. The control is the first send above: an empty bar adds nothing under the report.
    const NOTE = "Here is the screenshot.\n/Users/me/Library/Application Support/Frizz/projects/p/attachments/1-ab/IMG_7647.png"
    const bar = "textarea"
    const barText = () => page.$eval(bar, (el) => (el as HTMLTextAreaElement).value)
    for (const press of ["[data-steps-send]", "[data-phone-send]"]) {
      await read("rest&drawer=1")
      await recordSends()
      await tick()
      await page.click(bar)
      await page.keyboard.type("Here is the screenshot.")
      await page.keyboard.down("Shift")
      await page.keyboard.press("Enter")
      await page.keyboard.up("Shift")
      await page.keyboard.type("/Users/me/Library/Application Support/Frizz/projects/p/attachments/1-ab/IMG_7647.png")
      await page.waitForSelector(press)
      await page.click(press)
      await page.waitForFunction(() => (window as unknown as { __sent: string[] }).__sent.length > 0, { timeout: 10_000 })
      assert.deepEqual(await sent(), [`${BOTH_DONE}\n\n${NOTE}`], `${press}: one reply, the report with the bar's words and attachment under it`)
      await page.waitForFunction((sel) => !(document.querySelector(sel) as HTMLTextAreaElement | null)?.value, { timeout: 10_000 }, bar)
      assert.equal(await barText(), "", `${press}: the bar is empty once it went`)
    }
    await page.setViewport({ width: 900, height: 1000 })

    // SENT, worker mid-turn: the card stays where it was, its box ticked and no longer a control, headed Completed.
    const record = (ticks: boolean[]) => ({ ...stepsCard, kind: "Completed", ticks, controls: 0, send: false })
    const running = await read("running")
    assert.deepEqual(running.cards, [record([true, true])], "the steps stay, with the record that they were done")
    assert.equal(running.shellProse, false)
    assert.equal(running.stepsProse, 1)

    // ANSWERED IN WORDS instead: the steps stay, no box claims they were done — and both are still owed
    // on the list, so the boxes still tick it, though the thread rests on them no longer (2026-11-11,
    // maintainer: "this 'Awaiting Human to Do' list is showing up but isn't clickable").
    const asked = await read("asked")
    assert.deepEqual(asked.cards, [{ ...stepsCard, ticks: [false, false], controls: 2, send: false }], "a reply in words ticks nothing, and leaves the steps to tick")
    // The fixture answers RPCs in the page, so the save is read off its fetch rather than the network.
    await page.evaluate(() => {
      const w = window as unknown as { __saved: { id: string; done: boolean }[] }
      w.__saved = []
      const inner = window.fetch
      window.fetch = async (input, init) => {
        if (String(input instanceof Request ? input.url : input).includes("/_frizz/rpc/setHumanTodo")) {
          const { id, done } = JSON.parse(String(init?.body ?? "{}"))
          w.__saved.push({ id, done })
        }
        return inner(input, init)
      }
    })
    await page.click("[data-awaiting-steps] button[role=checkbox]")
    await page.waitForFunction(() => document.querySelector("[data-awaiting-steps] button[role=checkbox]")?.getAttribute("aria-checked") === "true")
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __saved: unknown[] }).__saved), [{ id: "step-0", done: true }], "the tick is the list's, saved at once")
    assert.equal(await page.$$eval("[data-awaiting-steps] [data-human-todo][data-staged=true]", (rows) => rows.length), 1, "and staged for the prompt box's next send")

    // ON A PHONE, with no prompt box to send the list, the settled card draws its own Send, as the resting one does.
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    assert.deepEqual((await read("asked&drawer=1")).cards, [{ ...stepsCard, ticks: [false, false], controls: 2, send: true }])
    await page.setViewport({ width: 900, height: 1000 })

    // PART OF THE LIST reported: the record says which part, and the part still owed is still a box.
    assert.deepEqual((await read("partial")).cards, [{ ...stepsCard, ticks: [true, false], controls: 1, send: false }], "the reported step is the record, the owed one a box")

    // …AND THE REPLY ITSELF draws as the list it reported, not its wire text (2026-11-17, maintainer: "it
    // comes back looking so shitty"): the count, a box per step in the order sent, and the words typed
    // under it in a bubble of their own.
    const reply = async (at: string) => {
      await read(at)
      return page.evaluate(() => {
        const card = document.querySelector("[data-steps-report]") as HTMLElement | null
        return {
          title: card?.innerText.trim().split("\n")[0],
          steps: [...(card?.querySelectorAll(".frizz-todo-text") ?? [])].map((row) => (row as HTMLElement).innerText.trim()),
          ticks: [...(card?.querySelectorAll("[role=checkbox]") ?? [])].map((box) => box.getAttribute("aria-checked") === "true"),
          wire: document.body.innerText.includes("- [x]") || document.body.innerText.includes("Done 1 of 2:"),
          note: document.body.innerText.includes("The browser prompt never came up."),
        }
      })
    }
    const report = { title: "Done 1 of 2", steps: STEPS, ticks: [true, false], wire: false }
    assert.deepEqual(await reply("partial"), { ...report, note: false })
    assert.deepEqual(await reply("partial&note=1"), { ...report, note: true })

    // …AND SO DOES A REPORT OF EVERYTHING DONE (2026-11-23, maintainer: "when I hit Enter on them, it shows
    // up in the fucking chat as just the word 'done'"): every box it sent, ticked.
    assert.deepEqual(await reply("running"), { title: "Done 2 of 2", steps: STEPS, ticks: [true, true], wire: false, note: false })
    // The word typed alone is the human's own, and stays their bubble — while the card above still reads
    // it as every step done.
    const typed = await read("running&typed=1")
    assert.deepEqual(typed.cards, [record([true, true])], "a typed Done ticks the card it answers")
    assert.equal(await page.$("[data-steps-report]"), null, "and draws no report card")
    assert.equal(await page.$eval("[data-transcript-source-id='u2'] .bg-user-bubble", (el) => (el as HTMLElement).innerText.trim()), "Done", "the word, in the human's own bubble")

    // THE THREAD MOVED ON to a later rest: still there, still ticked, beside the new resting card.
    const moved = await read("moved")
    assert.equal(moved.cards.length, 2, "the settled steps card and the new resting card")
    assert.deepEqual(moved.cards[0], record([true, true]))
    assert.equal(moved.cards[1].steps.length, 0, "the later rest is a plain wait")
    assert.deepEqual(moved.cards[1].ticks, [], "and carries no box")
    assert.equal(moved.shellProse, false)
    assert.equal(moved.stepsProse, 1)

    // NOBODY REPLIED, AND THE WORKER PARKED AGAIN on its PR, naming no steps (2026-12-02, of a queued phone
    // thread whose newest card named only its PR: "How come this thread is in Queue yet I have no action to
    // do anything about it?"). The resting card carries the owed list as live boxes, under the human's
    // kind and over the PR it names, and the prompt box does not count the list a second time. The steps
    // card that asked becomes the record, so the list is live once and a phone has one Send (pullfrog on
    // colinhacks/frizz#163). `moved` above is the control: a list all reported done carries nothing.
    //
    // `held` is the same park as `status: watching`, with the board holding the steps rest as the handoff
    // the thread still queues on, which draws that card live just above the resting one unless it defers.
    const parkedCard = { kind: "Awaiting human", title: "acme/app#391 with the maintainer, and the npm sign-in for 4.2.0", steps: STEPS, ticks: [false, false], controls: 2 }
    const askedRecord = { ...stepsCard, kind: "Moved below", ticks: [false, false], controls: 0, send: false }
    const liveOnce = async () => page.evaluate((sel) => {
      const cards = [...document.querySelectorAll(sel)]
      const last = cards[cards.length - 1] as HTMLElement
      return {
        pr: !!last.querySelector("a[href*='acme/app/pull/391']"),
        todoCount: !!document.querySelector("[data-ops-count=todo]"),
        controls: document.querySelectorAll("[data-awaiting-steps] button[role=checkbox]").length,
        sends: document.querySelectorAll("[data-steps-send]").length,
      }
    }, CARD)
    for (const at of ["parked", "held"]) {
      const parked = await read(at)
      assert.deepEqual(parked.cards, [askedRecord, { ...parkedCard, send: false }], `${at}: the asking card is the record, and the resting card carries the owed steps`)
      assert.deepEqual(await liveOnce(), { pr: true, todoCount: false, controls: 2, sends: 0 }, `${at}: the PR stays on the card, the boxes are live once, and the to-dos are not counted over the box`)
    }

    // ON A PHONE, where that card and the bottom bar are the whole page, it draws the one Send, and a tick
    // on it is the list's.
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    for (const at of ["parked", "held"]) {
      const parkedPhone = await read(`${at}&drawer=1`)
      assert.deepEqual(parkedPhone.cards, [askedRecord, { ...parkedCard, send: true }], `${at}: one Send, on the resting card`)
      assert.deepEqual(await liveOnce(), { pr: true, todoCount: false, controls: 2, sends: 1 })
    }
    await recordSends()
    const barVerbs = () => page.evaluate(() => ({ done: !!document.querySelector("[data-phone-done]"), snooze: !!document.querySelector("[data-phone-snooze]") }))
    assert.deepEqual(await barVerbs(), { done: false, snooze: false }, "the bar stands down while the steps are owed")
    await tick()
    // …AND WHILE THE TICKS ARE STILL UNSENT (pullfrog on colinhacks/frizz#163): the card's Send is the verb,
    // not an archive or a snooze beside it.
    assert.deepEqual(await barVerbs(), { done: false, snooze: false }, "and while every box is ticked but not sent")
    await page.click("[data-steps-send]")
    await page.waitForFunction(() => (window as unknown as { __sent: string[] }).__sent.length > 0, { timeout: 10_000 })
    assert.deepEqual(await sent(), [BOTH_DONE], "one reply, the checklist of both")
    await page.setViewport({ width: 900, height: 1000 })

    // RETIRED WITHOUT TICKING (2026-12-10, maintainer: "This is not an interactive element. I think it's
    // already been dismissed. But if that's the case, then why does it look so fucking interactive?"): the
    // card dims, stops claiming "Awaiting human", and replaces the filled live checkboxes with dashed unfilled
    // marks over muted text.
    const closed = await read("closed")
    assert.deepEqual(closed.cards, [{ ...stepsCard, kind: "No longer awaiting", ticks: [false, false], controls: 0, send: false }])
    const closedStyle = await page.$eval(CARD, (el) => {
      const box = el.querySelector("[data-awaiting-steps] .frizz-todo-box") as HTMLElement
      const row = el.querySelector("[data-awaiting-steps] li[data-human-todo]") as HTMLElement
      return {
        state: el.getAttribute("data-steps-state"),
        opacity: Number(getComputedStyle(el).opacity),
        borderStyle: getComputedStyle(box).borderStyle,
        backgroundColor: getComputedStyle(box).backgroundColor,
        inert: row.getAttribute("data-inert"),
      }
    })
    assert.deepEqual(closedStyle, {
      state: "closed",
      opacity: 0.6,
      borderStyle: "dashed",
      backgroundColor: "rgba(0, 0, 0, 0)",
      inert: "true",
    }, "a retired unchecked card is dimmed, dashed, unfilled and marked inert")

    // The moved-below asking card in ?at=parked takes the same dimmed, dashed treatment while the resting card
    // below stays full-contrast and solid.
    await read("parked")
    const parkedStyles = await page.$$eval(CARD, (els) => els.map((el) => {
      const box = el.querySelector("[data-awaiting-steps] .frizz-todo-box") as HTMLElement
      return {
        state: el.getAttribute("data-steps-state"),
        opacity: Number(getComputedStyle(el).opacity),
        borderStyle: getComputedStyle(box).borderStyle,
      }
    }))
    assert.deepEqual(parkedStyles, [
      { state: "carried", opacity: 0.6, borderStyle: "dashed" },
      { state: "live", opacity: 1, borderStyle: "solid" },
    ])

    assert.deepEqual(errors, [], "no console or page errors")
  } finally {
    await browser.close()
  }
})

// A BOX CARRIED ONTO A LATER REST STAYS ON ITS CARD WHEN THE REPLY GOES (2026-11-11, maintainer: "I checked
// all three boxes … It seemed to remove the first item of three from the rendered to-do list, despite the
// fact that all of them were checked"). The resting card draws the whole list, so a box ticked at the first
// rest and never sent rides on the second rest's card. Once sent, that card is the record of what its reply
// said: all three rows, ticked, on the frame the send draws, and after the worker took the reply in
// mid-turn, under a tool call it made first. The first rest's own card keeps only its own steps.
test("a box carried onto a later rest's card stays on it, ticked, once the reply is sent", {
  skip: !baseUrl,
  timeout: 120_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  const errors: string[] = []
  type Commit = { rows: number[]; ticked: boolean; ghost: boolean }
  try {
    const page = await browser.newPage()
    page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()) })
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 900, height: 1000 })
    const cards = () => page.evaluate((sel) => [...document.querySelectorAll(sel)].map((el) => ({
      steps: [...el.querySelectorAll("[data-awaiting-steps] .frizz-todo-text")].map((li) => (li as HTMLElement).innerText.trim()),
      ticks: [...el.querySelectorAll("[data-awaiting-steps] [role=checkbox]")].map((box) => box.getAttribute("aria-checked") === "true"),
      controls: el.querySelectorAll("[data-awaiting-steps] button[role=checkbox]").length,
    })), CARD)
    const read = async (at: string) => {
      await page.goto(`${baseUrl}/settled-steps-fixture.html?at=${at}`, { waitUntil: "networkidle0" })
      await page.waitForSelector(`${CARD} [data-awaiting-steps] li`)
      return cards()
    }
    const FIRST = "Authorize the first Cloudflare sign-in."
    const SECOND = ["Authorize the second Cloudflare sign-in.", "Verify the Gmail address within 50 minutes."]
    // The first rest's card, settled: its first box is the list's (ticked, unsent), its second was dropped.
    const firstCard = (controls: number) => ({ steps: [FIRST, "Verify the Gmail address once the email arrives."], ticks: [true, false], controls })

    const rest = await read("carried-rest")
    assert.deepEqual(rest, [firstCard(1), { steps: [FIRST, ...SECOND], ticks: [true, false, false], controls: 3 }], "the resting card carries the unsent box beside its own two")

    // Tick the two open boxes on the resting card and send; watch every commit from the Send on.
    const open = await page.$$(`${CARD} [data-awaiting-steps] button[role=checkbox][aria-checked=false]`)
    assert.equal(open.length, 2)
    for (const box of open) await box.click()
    await page.waitForFunction((sel) => {
      const last = [...document.querySelectorAll(sel)].pop()
      return [...(last?.querySelectorAll("[data-awaiting-steps] [role=checkbox]") ?? [])].every((box) => box.getAttribute("aria-checked") === "true")
    }, {}, CARD)
    await page.evaluate((sel, ghost) => {
      const w = window as unknown as { __commits: Commit[]; __sent: string[] }
      w.__commits = []
      w.__sent = []
      const inner = window.fetch
      window.fetch = async (input, init) => {
        if (String(input instanceof Request ? input.url : input).includes("/_frizz/rpc/followUp")) w.__sent.push(String(JSON.parse(String(init?.body ?? "{}")).message))
        return inner(input, init)
      }
      new MutationObserver(() => {
        const all = [...document.querySelectorAll(sel)]
        const boxes = [...(all.at(-1)?.querySelectorAll("[data-awaiting-steps] [role=checkbox]") ?? [])]
        w.__commits.push({
          rows: all.map((el) => el.querySelectorAll("[data-awaiting-steps] li").length),
          ticked: boxes.length > 0 && boxes.every((box) => box.getAttribute("aria-checked") === "true"),
          ghost: !!document.querySelector(ghost),
        })
      }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    }, CARD, GHOST)
    await page.click("[data-send-split] [data-send]")
    await page.waitForFunction(() => (window as unknown as { __sent: string[] }).__sent.length > 0, { timeout: 10_000 })
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent), [`Done 3 of 3:\n${[FIRST, ...SECOND].map((step) => `- [x] ${step}`).join("\n")}`], "one reply, the checklist of all three")
    await page.waitForFunction((ghost) => document.querySelector(ghost), { timeout: 10_000 }, GHOST)
    const commits = await page.evaluate(() => (window as unknown as { __commits: Commit[] }).__commits)
    assert.ok(commits.some((c) => c.ghost), "the reply's ghost card is drawn")
    assert.deepEqual(commits.filter((c) => c.rows.join() !== "2,3").map((c) => c.rows.join()), [], "both cards keep every row in every commit: the carried box never leaves")
    assert.deepEqual(commits.filter((c) => c.ghost && !c.ticked), [], "every commit that draws the reply draws all three of its boxes ticked")
    assert.deepEqual((await cards()).at(-1), { steps: [FIRST, ...SECOND], ticks: [true, true, true], controls: 0 }, "the record of the send, from its first frame")

    // The worker took the reply in mid-turn, under a tool call it made first, and the board has stamped
    // all three with the send's instant: the same three rows, ticked, and the first card unchanged.
    const carried = await read("carried")
    assert.deepEqual(carried, [firstCard(0), { steps: [FIRST, ...SECOND], ticks: [true, true, true], controls: 0 }], "the reply drawn under a tool call still answers the card above it")
    // The wake and the call come after the stretch's last sign-off, so they fold once the reply is in.
    await page.click("[data-wake-divider=stretch-fold]")
    await page.waitForSelector("[data-transcript-source-id='a3']")
    assert.ok(await page.evaluate(() => {
      const reply = document.querySelector("[data-transcript-source-id='u2']")
      const call = document.querySelector("[data-transcript-source-id='a3']")
      return !!reply && !!call && (call.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    }), "the reply really is drawn under the worker's tool call")

    assert.deepEqual(errors, [], "no console or page errors")
  } finally {
    await browser.close()
  }
})
