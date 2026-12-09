import assert from "node:assert/strict"
import test from "node:test"

// EACH COUNT OVER A PROMPT BOX OPENS ITS OWN PANEL (maintainer 2026-10-11: "there should be a popover
// for each of the different categories … If you hover over Files, it should show the files. If you
// hover over the pull request watchers, it should show the pull request"). Until then the whole line
// was one control over one panel listing every row. Hover, the pointer's path into a panel and the
// keyboard's way in are all browser facts, so they are driven in one against the real thread view.
//
//   nub run test:e2e -- queueOpsPanels.e2e.test.ts
const baseUrl = process.env.FRIZZ_QUEUE_OPS_PANELS_E2E_URL

// The fixture's rows, by the count that must list them (queue-ops-spacing-fixture.tsx).
const ROWS = {
  agent: ["Diff the queue card against the drawer footer"],
  shell: ["Poll panes for perm-prompt false positives", "Poll panes for near-miss perm markers", "Record 5min of frizz board SSE"],
  pr: ["colinhacks/zod#6559", "nubjs/nub#874"],
  issue: ["colinhacks/frizz#61"],
  file: ["Structured restriction report", "HKS pair-merge report"],
  link: ["Dev server"],
} as const
type Kind = keyof typeof ROWS
const KINDS = Object.keys(ROWS) as Kind[]

test("each op count opens a panel of its own rows, one panel at a time", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("console", (message) => { if (message.type() === "error" && !message.text().includes("404")) errors.push(message.text()) })
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 1100, height: 800, deviceScaleFactor: 1 })
    await page.goto(`${baseUrl}/queue-ops-spacing-fixture.html?agents=1&links=1&watches=1`, { waitUntil: "networkidle0" })
    await page.evaluate(() => { document.documentElement.dataset.font = "sans" })
    await page.waitForSelector("[data-queue-ops-summary] [data-ops-count]")

    const count = (kind: Kind) => `[data-queue-ops-summary] [data-ops-count="${kind}"]`
    const panel = (kind: Kind) => `[data-queue-ops-panel="${kind}"]`
    const openPanels = () => page.$$eval("[data-queue-ops-panel]", (els) => els.map((el) => (el as HTMLElement).dataset.queueOpsPanel))
    const assertOnly = async (kind: Kind) => {
      await page.waitForSelector(panel(kind))
      // The panel a pointer just left unmounts with the same render that mounts the next one.
      await page.waitForFunction(() => document.querySelectorAll("[data-queue-ops-panel]").length === 1)
      const text = await page.$eval(panel(kind), (el) => (el as HTMLElement).innerText)
      for (const row of ROWS[kind]) assert.ok(text.includes(row), `the ${kind} panel lists "${row}", got ${JSON.stringify(text)}`)
      for (const other of KINDS.filter((k) => k !== kind)) {
        for (const row of ROWS[other]) assert.ok(!text.includes(row), `the ${kind} panel must not list the ${other} row "${row}"`)
      }
    }

    assert.deepEqual(
      await page.$$eval("[data-queue-ops-summary] [data-ops-count]", (els) => els.map((el) => (el as HTMLElement).innerText.replace(/\s+/g, " ").trim())),
      ["1 agent", "3 shells", "2 PRs", "1 issue", "2 files", "1 link"],
    )
    assert.deepEqual(await openPanels(), [], "nothing is open until a count is hovered")

    // 1. Hover: every count, left to right. Going straight from one to the next swaps the panel — and
    // every panel opens in the same place, flush with the prompt box's right edge and sitting on the rule
    // over the line (maintainer 2026-10-17: "those popovers should always show up in the same place").
    // Its triangle stands over the middle of the count that opened it, its rows are 26px and on one line
    // (lib/childOps PANEL_ROW_BOX_CLASS), and a panel of one row is that row and the panel's own 4px and border.
    const boxRight = await page.$eval("[data-queue-ops-summary] + [data-composer-box]", (el) => el.getBoundingClientRect().right)
    const placed: { kind: Kind; left: number; right: number; overLine: number; caretOff: number; caretTip: number; rows: number[]; height: number }[] = []
    for (const kind of KINDS) {
      await page.hover(count(kind))
      await assertOnly(kind)
      assert.equal(await page.$eval(count(kind), (el) => el.getAttribute("aria-expanded")), "true")
      placed.push({ kind, ...await page.evaluate((countSel, panelSel) => {
        const c = document.querySelector(countSel)!.getBoundingClientRect()
        const panel = document.querySelector(panelSel)!
        const p = panel.getBoundingClientRect()
        const line = document.querySelector("[data-queue-ops-summary]")!.getBoundingClientRect()
        const caret = panel.querySelector("[data-queue-ops-caret]")!.getBoundingClientRect()
        const rows = [...panel.querySelectorAll("[data-thread-link], [data-queue-subagents] > *, [data-background-ops] > *:not([data-thread-links])")]
        return {
          left: p.left,
          right: p.right,
          overLine: line.top - p.bottom,
          caretOff: caret.left + caret.width / 2 - (c.left + c.width / 2),
          caretTip: c.top - caret.bottom,
          rows: rows.map((row) => row.getBoundingClientRect().height),
          height: p.height,
        }
      }, count(kind), panel(kind)) })
      // The triangle slides, so it is read once it has arrived.
      await new Promise((resolve) => setTimeout(resolve, 200))
      placed[placed.length - 1]!.caretOff = await page.evaluate((countSel, panelSel) => {
        const c = document.querySelector(countSel)!.getBoundingClientRect()
        const caret = document.querySelector(`${panelSel} [data-queue-ops-caret]`)!.getBoundingClientRect()
        return caret.left + caret.width / 2 - (c.left + c.width / 2)
      }, count(kind), panel(kind))
    }
    for (const at of placed) {
      assert.ok(Math.abs(at.right - boxRight) < 0.5, `the ${at.kind} panel ends at the prompt box's right edge (${at.right} vs ${boxRight})`)
      assert.ok(Math.abs(at.left - placed[0]!.left) < 0.5, `the ${at.kind} panel starts where the ${placed[0]!.kind} panel does (${at.left} vs ${placed[0]!.left})`)
      assert.ok(Math.abs(at.overLine) < 0.5, `the ${at.kind} panel sits on the rule over the line, off by ${at.overLine}`)
      assert.ok(Math.abs(at.caretOff) < 0.5, `the ${at.kind} panel's triangle stands over its count, off by ${at.caretOff}`)
      assert.ok(at.caretTip >= 0, `the ${at.kind} panel's triangle stops short of its count, by ${at.caretTip}`)
      assert.ok(at.rows.length > 0, `the ${at.kind} panel's rows were found`)
      for (const row of at.rows) assert.equal(row, 26, `a ${at.kind} row is 26px, on one line`)
      assert.equal(at.height, at.rows.reduce((sum, row) => sum + row, 0) + 10, `the ${at.kind} panel is its rows, 4px either side, and its border`)
    }

    // 2. The pointer can cross the gap into the panel and stay there: the rows are controls.
    await page.hover(count("shell"))
    await assertOnly("shell")
    const from = (await (await page.$(count("shell")))!.boundingBox())!
    const into = (await (await page.$(panel("shell")))!.boundingBox())!
    assert.ok(into.y + into.height <= from.y, "the panel stands above its count")
    await page.mouse.move(from.x + from.width / 2, into.y + into.height - 12, { steps: 12 })
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.deepEqual(await openPanels(), ["shell"], "the panel survives the pointer moving into it")
    // …and a row in it is a real control: the stale shell still offers its ×.
    assert.ok(await page.$(`${panel("shell")} button[aria-label="Clear background shell: Poll panes for perm-prompt false positives"]`), "the shell rows keep their ×")

    // …and the whole of a row is the target, out to its reading at the far right.
    await page.evaluate(() => {
      const opened: string[] = []
      ;(window as unknown as { __opened: string[] }).__opened = opened
      window.open = (url) => { opened.push(String(url)); return null }
    })
    await page.hover(count("pr"))
    await assertOnly("pr")
    const prRow = (await (await page.$(`${panel("pr")} [data-background-ops] > *`))!.boundingBox())!
    await page.mouse.move(prRow.x + prRow.width - 16, prRow.y + prRow.height / 2, { steps: 12 })
    await page.mouse.down()
    await page.mouse.up()
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened), ["https://github.com/colinhacks/zod/pull/6559"], "a press on the row's reading opens the row")

    // 3. Leaving both closes it.
    await page.mouse.move(4, 4)
    await page.waitForFunction(() => !document.querySelector("[data-queue-ops-panel]"))

    // 4. A press on a count opens, never toggles: the hover already opened it.
    await page.click(count("pr"))
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.deepEqual(await openPanels(), ["pr"], "a click on the hovered count leaves its panel open")
    await page.mouse.move(4, 4)
    await page.waitForFunction(() => !document.querySelector("[data-queue-ops-panel]"))

    // 5. The keyboard: focus opens, Tab moves to the next count and swaps the panel, ↓ goes into the
    // panel, Escape comes back to the count and closes it. REAL Tab presses carry the focus, never
    // `element.focus()`: a focus the browser dispatches lets React commit the panel before the event
    // reaches the document, and that is the path on which a panel opened and shut in one keystroke.
    await page.focus(count("issue"))
    await page.keyboard.press("Tab")
    await assertOnly("file")
    await page.keyboard.press("Tab")
    await assertOnly("link")
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.deepEqual(await openPanels(), ["link"], "the panel a Tab opened stays open")
    await page.keyboard.press("ArrowDown")
    await page.waitForFunction(() => !!document.activeElement?.closest('[data-queue-ops-panel="link"]'))
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => !document.querySelector("[data-queue-ops-panel]"))
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.opsCount), "link", "Escape returns focus to the count")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// A WATCHED ISSUE'S OR PR'S ROW OPENS ITS GITHUB CARD, as a `#123` in the transcript does (maintainer
// 2026-11-19: "when I hover over this, I don't see any information about the issue. It's almost worse than
// just seeing a list of issues in the chat because in the chat, I actually get the GitHub popovers"). The
// card stands beside the panel, on its left, its bottom on the row's, so it covers neither the row above
// nor the prompt box. The pointer can go into the card to follow its title, and the panel waits for it.
test("a watched issue's row opens its GitHub card beside the panel", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("console", (message) => { if (message.type() === "error" && !message.text().includes("404")) errors.push(message.text()) })
    page.on("pageerror", (error) => errors.push(String(error)))
    // 1400: room on the left of a 480px panel for the 360px card.
    await page.setViewport({ width: 1400, height: 800, deviceScaleFactor: 1 })
    await page.goto(`${baseUrl}/queue-ops-spacing-fixture.html?agents=1&links=1&watches=1`, { waitUntil: "networkidle0" })
    await page.evaluate(() => { document.documentElement.dataset.font = "sans" })
    await page.waitForSelector("[data-queue-ops-summary] [data-ops-count]")
    const card = "[data-gh-hovercard]"
    const centre = async (selector: string) => {
      const box = (await (await page.$(selector))!.boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }

    for (const [kind, ref, title] of [["issue", "colinhacks/frizz#61", "Ops panel lists every row"], ["pr", "nubjs/nub#874", "Run a package script from a nested workspace"]] as const) {
      const at = await centre(`[data-queue-ops-summary] [data-ops-count="${kind}"]`)
      await page.mouse.move(at.x, at.y)
      const row = `[data-queue-ops-panel="${kind}"] [data-gh-ref="${ref}"]`
      await page.waitForSelector(row)
      // Straight up into the row's reading, at the far right, as a pointer coming off the count goes.
      const rowBox = (await (await page.$(row))!.boundingBox())!
      await page.mouse.move(rowBox.x + rowBox.width - 24, rowBox.y + rowBox.height / 2, { steps: 8 })
      await page.waitForFunction((sel, want) => (document.querySelector(sel) as HTMLElement | null)?.innerText.includes(want), { timeout: 5000 }, card, title)
      // Radix places the card on the frame after it mounts.
      await new Promise((resolve) => setTimeout(resolve, 100))
      const placed = await page.evaluate((cardSel, rowSel, panelSel) => {
        const c = document.querySelector(cardSel)!.getBoundingClientRect()
        const r = document.querySelector(rowSel)!.getBoundingClientRect()
        const p = document.querySelector(panelSel)!.getBoundingClientRect()
        return { cardRight: c.right, cardBottom: c.bottom, rowBottom: r.bottom, panelLeft: p.left, title: document.querySelector(rowSel)!.getAttribute("title") }
      }, card, row, `[data-queue-ops-panel="${kind}"]`)
      assert.ok(Math.abs(placed.panelLeft - placed.cardRight - 5) < 0.5, `the ${kind} card stands 5px left of the panel (${placed.panelLeft - placed.cardRight}px)`)
      assert.ok(Math.abs(placed.cardBottom - placed.rowBottom) < 0.5, `the ${kind} card's bottom meets its row's (${placed.cardBottom} vs ${placed.rowBottom})`)
      assert.equal(placed.title, null, "the card is the row's tooltip, so the row carries no native one")

      // Into the card: the panel stays, and so does the card.
      const into = await centre(card)
      await page.mouse.move(into.x, rowBox.y + rowBox.height / 2 - 4, { steps: 16 })
      await new Promise((resolve) => setTimeout(resolve, 600))
      assert.ok(await page.$(`[data-queue-ops-panel="${kind}"]`), `the ${kind} panel stays open while the pointer is on its row's card`)
      assert.ok(await page.$(card), "and the card stays")

      // Leaving both closes both.
      await page.mouse.move(4, 4, { steps: 4 })
      await page.waitForFunction((sel) => !document.querySelector(sel) && !document.querySelector("[data-queue-ops-panel]"), { timeout: 5000 }, card)
    }

    // A narrow window has no room beside the panel, and the card opens above the row instead.
    await page.setViewport({ width: 900, height: 800, deviceScaleFactor: 1 })
    const at = await centre('[data-queue-ops-summary] [data-ops-count="issue"]')
    await page.mouse.move(at.x, at.y)
    const row = '[data-queue-ops-panel="issue"] [data-gh-ref="colinhacks/frizz#61"]'
    await page.waitForSelector(row)
    const rowBox = (await (await page.$(row))!.boundingBox())!
    await page.mouse.move(rowBox.x + rowBox.width - 24, rowBox.y + rowBox.height / 2, { steps: 8 })
    await page.waitForSelector(card)
    const above = await page.evaluate((cardSel, rowSel) => document.querySelector(cardSel)!.getBoundingClientRect().bottom <= document.querySelector(rowSel)!.getBoundingClientRect().top, card, row)
    assert.ok(above, "with no room on the left, the card opens above its row")

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})

// THE POINTER'S WAY INTO A PANEL (maintainer 2026-11-06: "It's kind of hard to click on the things,
// especially for links, without the little popover going away"). A panel is right-aligned to the line and
// a row's label sits at its far left, so the natural line from "1 link" to its label runs far left and only
// a little up, across its neighbours. It read link → file → issue → closed before this was fixed. Every
// panel that mounts is logged from inside the page, so a swap that came and went between two reads is seen.
test("a count the pointer only crosses on its way to the panel does not take it", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1100, height: 800, deviceScaleFactor: 1 })
    await page.goto(`${baseUrl}/queue-ops-spacing-fixture.html?agents=1&links=1&watches=1`, { waitUntil: "networkidle0" })
    await page.evaluate(() => {
      document.documentElement.dataset.font = "sans"
      const log: (string | null)[] = []
      ;(window as unknown as { __panels: (string | null)[] }).__panels = log
      new MutationObserver(() => {
        const now = (document.querySelector("[data-queue-ops-panel]") as HTMLElement | null)?.dataset.queueOpsPanel ?? null
        if (log[log.length - 1] !== now) log.push(now)
      }).observe(document.body, { childList: true, subtree: true })
    })
    await page.waitForSelector("[data-queue-ops-summary] [data-ops-count]")
    const count = (kind: string) => `[data-queue-ops-summary] [data-ops-count="${kind}"]`
    const centre = async (selector: string) => {
      const box = (await (await page.$(selector))!.boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    const panelLog = async () => page.evaluate(() => {
      const log = (window as unknown as { __panels: (string | null)[] }).__panels
      return log.splice(0, log.length)
    })
    const settled = () => new Promise((resolve) => setTimeout(resolve, 500))

    // 1. From "1 link" to its label, in one shallow line over "2 files" and "1 issue".
    const from = await centre(count("link"))
    await page.mouse.move(from.x, from.y)
    await page.waitForSelector('[data-queue-ops-panel="link"]')
    const row = '[data-queue-ops-panel="link"] [data-thread-link]'
    const label = await centre(`${row} [data-link-label]`)
    const aim = { x: (await (await page.$(`${row} [data-link-label]`))!.boundingBox())!.x + 20, y: label.y }
    await panelLog()
    await page.mouse.move(aim.x, aim.y, { steps: 40 })
    await settled()
    assert.deepEqual(await panelLog(), [], "no other panel mounted on the way, and this one stayed")
    assert.ok(await page.evaluate((point, selector) => !!document.elementFromPoint(point.x, point.y)?.closest(selector), aim, row), "the pointer is on the link, with its panel still under it")

    // 2. Leaving still closes it.
    await page.mouse.move(4, 4, { steps: 4 })
    await page.waitForFunction(() => !document.querySelector("[data-queue-ops-panel]"))

    // A FLICK, whose first event lands on the neighbour. The pointer has not moved since it opened the panel,
    // so where it came in is all the trail has to read its direction from.
    await page.mouse.move(from.x, from.y)
    await page.waitForSelector('[data-queue-ops-panel="link"]')
    await new Promise((resolve) => setTimeout(resolve, 300))
    await panelLog()
    await page.mouse.move(aim.x, aim.y, { steps: 6 })
    await settled()
    assert.deepEqual(await panelLog(), [], "a flick to the same label swaps nothing either")
    await page.mouse.move(4, 4, { steps: 4 })
    await page.waitForFunction(() => !document.querySelector("[data-queue-ops-panel]"))

    // 3. SLIDING ALONG THE LINE IS CHOOSING, so it swaps on the way, the way a menu bar does: holding every
    // swap would pass step 1 and lose this.
    await page.mouse.move(from.x, from.y)
    await page.waitForSelector('[data-queue-ops-panel="link"]')
    await panelLog()
    const issue = await centre(count("issue"))
    await page.mouse.move(issue.x, issue.y, { steps: 20 })
    await page.waitForSelector('[data-queue-ops-panel="issue"]')
    assert.deepEqual((await panelLog()).filter((kind) => kind !== null), ["file", "issue"], "each count on the way took the panel in turn")

    // 4. A rising move that comes to rest on a neighbour was a choice after all: it takes over.
    await page.mouse.move(4, 4, { steps: 4 })
    await page.waitForFunction(() => !document.querySelector("[data-queue-ops-panel]"))
    await page.mouse.move(from.x, from.y)
    await page.waitForSelector('[data-queue-ops-panel="link"]')
    const file = await centre(count("file"))
    await page.mouse.move(file.x, file.y - 3, { steps: 10 })
    await page.waitForSelector('[data-queue-ops-panel="file"]', { timeout: 2_000 })
  } finally {
    await browser.close()
  }
})

// NO PANEL IS AS WIDE AS THE BOX IT OPENS OFF (maintainer 2026-11-06: "There should be no full-width
// popovers like that. There should always be some fraction of the full width of the card"). The Goal panel
// measured exactly 100% of the box here until then.
test("the Goal panel and the op panels take a share of the prompt box", { skip: !baseUrl, timeout: 180_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    // 1100: the thread's whole 760px column. 520: a box narrow enough for the panels' floor to be what holds.
    for (const [width, most] of [[1100, 0.72], [520, 0.75]] as const) {
      await page.setViewport({ width, height: 800, deviceScaleFactor: 1 })
      await page.goto(`${baseUrl}/queue-ops-spacing-fixture.html?agents=1&links=1&watches=1`, { waitUntil: "networkidle0" })
      await page.evaluate(() => { document.documentElement.dataset.font = "sans" })

      await page.click("[data-recurring-prompt]")
      await page.waitForFunction(() => !!document.querySelector("[data-radix-popper-content-wrapper] textarea"))
      const goal = await page.evaluate(() => {
        const panel = document.querySelector("[data-radix-popper-content-wrapper] textarea")!.closest("[data-radix-popper-content-wrapper]")!.firstElementChild!.getBoundingClientRect()
        const box = document.querySelector("[data-recurring-prompt]")!.closest("[data-composer-box]")!.getBoundingClientRect()
        return { share: panel.width / box.width, toBoxEnd: panel.right - box.right, left: panel.left, boxLeft: box.left }
      })
      assert.ok(goal.share <= most, `the Goal panel takes ${goal.share} of the box at ${width}px`)
      assert.ok(goal.share >= 0.6, `…and stays a writing surface, at ${goal.share}`)
      assert.ok(Math.abs(goal.toBoxEnd) < 0.5, `it ends on the box's right edge, off by ${goal.toBoxEnd}`)
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => !document.querySelector("[data-radix-popper-content-wrapper] textarea"))

      await page.hover('[data-queue-ops-summary] [data-ops-count="link"]')
      await page.waitForSelector('[data-queue-ops-panel="link"]')
      const share = await page.$eval('[data-queue-ops-panel="link"]', (el) => el.getBoundingClientRect().width / document.querySelector("[data-queue-ops-summary] + [data-composer-box]")!.getBoundingClientRect().width)
      assert.ok(share <= most, `the link panel takes ${share} of the box at ${width}px`)
      // A narrow box moves the counts, not the triangle's job.
      await new Promise((resolve) => setTimeout(resolve, 200))
      const caretOff = await page.evaluate(() => {
        const c = document.querySelector('[data-queue-ops-summary] [data-ops-count="link"]')!.getBoundingClientRect()
        const caret = document.querySelector("[data-queue-ops-caret]")!.getBoundingClientRect()
        return caret.left + caret.width / 2 - (c.left + c.width / 2)
      })
      assert.ok(Math.abs(caretOff) < 0.5, `the triangle stands over its count at ${width}px, off by ${caretOff}`)
      await page.mouse.move(4, 4)
      await page.waitForFunction(() => !document.querySelector("[data-queue-ops-panel]"))
    }
  } finally {
    await browser.close()
  }
})

// THE LINE SITS IN THE MIDDLE OF THE SPACE IT IS IN: as far under the rule above the dock as it is over
// the prompt box. It hung 4.6px low until 2026-10-11 (maintainer: "there's more space above the artifact
// chips than below"). Measured on the cap band — baseline to cap height, which is what the eye reads as
// the line of text and what the digits fill — because the counts' boxes carry leading the eye never sees.
test("the op counts stand midway between the dock's rule and the prompt box", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1100, height: 800, deviceScaleFactor: 1 })
    for (const fixture of ["queue-ops-spacing-fixture.html?agents=1&links=1&watches=1", "drawer-composer-footer-fixture.html"]) {
      await page.goto(`${baseUrl}/${fixture}`, { waitUntil: "networkidle0" })
      await page.evaluate(() => { document.documentElement.dataset.font = "sans" })
      await page.waitForSelector("[data-queue-ops-summary] [data-ops-count]")
      const bands = await page.$eval("[data-queue-ops-summary]", (summary) => {
        const bar = summary.parentElement!
        let ruled: HTMLElement = bar
        while (parseFloat(getComputedStyle(ruled).borderTopWidth) === 0) ruled = ruled.parentElement!
        const rule = ruled.getBoundingClientRect().top + parseFloat(getComputedStyle(ruled).borderTopWidth)
        const box = bar.querySelector<HTMLElement>("[data-composer-box]")!.getBoundingClientRect().top
        return [...summary.querySelectorAll<HTMLElement>("[data-ops-count]")].map((count) => {
          const label = count.lastElementChild as HTMLElement
          // A zero-size inline-block's bottom edge is the baseline of the inline context it sits in.
          const probe = document.createElement("span")
          probe.style.cssText = "display:inline-block;width:0;height:0"
          label.appendChild(probe)
          const baseline = probe.getBoundingClientRect().bottom
          probe.remove()
          const style = getComputedStyle(label)
          const canvas = document.createElement("canvas").getContext("2d")!
          canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
          const cap = canvas.measureText("H").actualBoundingBoxAscent
          return { above: baseline - cap - rule, below: box - baseline, gap: box - rule }
        })
      })
      assert.ok(bands.length > 0)
      for (const band of bands) {
        assert.equal(band.gap, 32, `${fixture}: the prompt box stands 32px under the rule`)
        assert.ok(Math.abs(band.above - band.below) < 0.5, `${fixture}: ${band.above.toFixed(2)}px above the counts against ${band.below.toFixed(2)}px below`)
      }
    }
  } finally {
    await browser.close()
  }
})

// A CLICK ON THE GOAL GLYPH GROWS THE PANEL OUT OF ITS PREVIEW (RecurringPromptControl useGrowFromPreview): the
// first frame the panel shows, its clip is the preview's own box on the screen, wherever each was placed
// (colinhacks/frizz#275 review: the clip had started 119px right of the preview, at the panel's corner).
test("the Goal panel opens from the box its preview was drawn in", { skip: !baseUrl, timeout: 60_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1100, height: 800, deviceScaleFactor: 1 })
    await page.goto(`${baseUrl}/queue-ops-spacing-fixture.html?agents=1&links=1&watches=1`, { waitUntil: "networkidle0" })
    await page.evaluate(() => { document.documentElement.dataset.font = "sans" })
    await page.hover("[data-recurring-prompt]")
    await page.waitForSelector("[data-recurring-preview]")
    await new Promise((resolve) => setTimeout(resolve, 300))
    const preview = await page.$eval("[data-recurring-preview]", (el) => el.getBoundingClientRect().toJSON() as DOMRect)
    // Every frame of the opening, from the click: where the panel is, the clip its growth STARTS from (its first
    // keyframe, so a slow frame that lands mid-growth reads the same), and how visible it is.
    const frames = page.evaluate(() => new Promise<{ start: string | null; clip: string; opacity: number; rect: DOMRect }[]>((resolve) => {
      const out: { start: string | null; clip: string; opacity: number; rect: DOMRect }[] = []
      const tick = () => {
        const panel = document.querySelector("[data-radix-popper-content-wrapper] textarea")?.closest("[data-radix-popper-content-wrapper]")?.firstElementChild
        if (panel) {
          const style = getComputedStyle(panel)
          const growth = panel.getAnimations().find((a) => a.effect instanceof KeyframeEffect && "clipPath" in (a.effect.getKeyframes()[0] ?? {}))
          const start = growth ? String((growth.effect as KeyframeEffect).getKeyframes()[0].clipPath) : null
          out.push({ start, clip: style.clipPath, opacity: Number(style.opacity), rect: panel.getBoundingClientRect().toJSON() as DOMRect })
        }
        if (out.length < 40) requestAnimationFrame(tick)
        else resolve(out)
      }
      requestAnimationFrame(tick)
    }))
    await page.click("[data-recurring-prompt]")
    const seen = (await frames).filter((f) => f.opacity > 0)
    assert.ok(seen.length, "the panel showed")
    const first = seen.find((f) => f.start !== null)
    assert.ok(first, "it opens by growing, not by fading")
    const inset = /inset\(([\d.]+)px ([\d.]+)px ([\d.]+)px ([\d.]+)px/.exec(first.start!)
    assert.ok(inset, `its growth starts clipped (${first.start})`)
    const [top, right, bottom, left] = inset.slice(1).map(Number)
    const box = { left: first.rect.left + left, top: first.rect.top + top, right: first.rect.right - right, bottom: first.rect.bottom - bottom }
    for (const side of ["left", "top", "right", "bottom"] as const) {
      assert.ok(Math.abs(box[side] - preview[side]) <= 2, `the clip's ${side} is the preview's (${box[side]} vs ${preview[side]})`)
    }
    assert.ok(seen.every((f) => Math.abs(f.rect.left - first.rect.left) < 0.5 && Math.abs(f.rect.top - first.rect.top) < 0.5), "the panel does not move while it grows")
    assert.equal(seen[seen.length - 1].clip, "none", "and it opens to the whole panel")
  } finally {
    await browser.close()
  }
})
