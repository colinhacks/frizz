import assert from "node:assert/strict"
import { join } from "node:path"
import { writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { once } from "node:events"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"
import { measureTextContrast, measureControlContrast, measureThreadTitleInk, measureAppearanceInk } from "./light-mode-contrast.mjs"

/** An 8x crop of one element, rendered at 8x by Chrome's own clip scale, so the page's device scale never
 *  changes. Switching it to 8 and back did the same until late in full runs, where Chrome stopped answering
 *  the switch back (Emulation.setDeviceMetricsOverride, two minutes) with a model menu open. Puppeteer's
 *  screenshot drops a clip's scale, so this goes to the protocol; clip coordinates are the page's. */
export async function crop8x(page, handle, path) {
  const box = await handle.boundingBox()
  assert.ok(box, `${path}: the target has no box`)
  const { pageLeft, pageTop } = await page.evaluate(() => ({ pageLeft: visualViewport.pageLeft, pageTop: visualViewport.pageTop }))
  const cdp = await page.createCDPSession()
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip: { x: box.x + pageLeft, y: box.y + pageTop, width: box.width, height: box.height, scale: 8 } })
    writeFileSync(path, Buffer.from(data, 'base64'))
  } finally { await cdp.detach() }
}

export async function checkSurfaceStates({ page, url, font, palette, out, check, result }) {
  const name = `${palette}-${font}`
  const settle = async () => {
    await page.mouse.move(0, 0)
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame)
      await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})))
    })
  }
  // A click target can still be moving when it first appears: a phone's thread page slides in from the
  // right and its bottom sheets slide up a frame after they mount, which `settle` can miss, and a loaded
  // Mac lays a transcript out late. Wait until the target has stopped, sits inside the window and is hittable.
  const stillAndHittable = selector => page.waitForFunction(async selector => {
    const el = document.querySelector(selector)
    if (!el) return false
    const before = el.getBoundingClientRect()
    await new Promise(requestAnimationFrame)
    const r = el.getBoundingClientRect()
    return r.top === before.top && r.left === before.left && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
      && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  }, {}, selector)
  const shot = async suffix => { await settle(); await page.screenshot({ path: join(out, `${name}-${suffix}.png`) }) }
  const contrast = async suffix => { await settle(); result[`${name}-${suffix}-contrast`] = await measureTextContrast(page) }
  const crop = async (selector, suffix) => {
    const element = await page.$(selector)
    assert.ok(element, `Missing optical target ${selector}`)
    try { await crop8x(page, element, join(out, `${name}-${suffix}-ink.png`)) } finally { await element.dispose() }
  }
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 })
  await page.goto(url, { waitUntil: "networkidle2" })
  await page.evaluate(async () => {
    const { setBandFolded } = await import("/src/lib/sidebarBands.ts")
    setBandFolded("running", false)
    setBandFolded("snoozed", false)
    setBandFolded("inactive", false)
  })
  await page.waitForSelector('[data-sidebar-item="theme-snoozed"]')
  await page.waitForSelector('[data-sidebar-item="theme-done"]')
  await contrast("expanded-bands")
  await shot("expanded-bands")
  const running = await page.evaluate(async () => (await import("/src/store.ts")).store.board.threads.find(t => t.id === "theme-running").runtime)
  assert.equal(running, "running")
  check(`${name} real Rested, Active, Snoozed and Done bands`)

  for (const width of [1440, 390]) {
    await page.setViewport({ width, height: 1000, deviceScaleFactor: 1 })
    await page.goto(url, { waitUntil: 'networkidle2' })
    await page.keyboard.down('Meta')
    await page.keyboard.press('k')
    await page.keyboard.up('Meta')
    await page.waitForSelector('[cmdk-root]')
    await contrast(`commands-${width}`)
    await shot(`commands-${width}`)
    await page.click('[cmdk-item][data-value="new thread create home"]')
    await page.waitForSelector('[role="dialog"] textarea')
    await contrast(`new-thread-dialog-${width}`)
    await shot(`new-thread-dialog-${width}`)
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="dialog"]', { hidden: true })
    // A board's `?thread=` link opens that thread over the board.
    await page.goto(`${url}?thread=theme-running`, { waitUntil: 'networkidle2' })
    await page.waitForSelector('[data-thread-header]')
    await contrast(`thread-sheet-${width}`)
    await shot(`thread-sheet-${width}`)
  }
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 })
  await page.goto(url, { waitUntil: 'networkidle2' })
  await page.evaluate(async () => { const { store, showToast } = await import('/src/store.ts'); store.view = 'status:archived'; showToast('Settings saved', { duration: 10000 }) })
  await page.waitForFunction(() => document.body.textContent.includes('Settings saved'))
  await contrast('status-list-toast')
  await shot('status-list-toast')
  await page.goto(url, { waitUntil: 'networkidle2' })
  check(`${name} command palette, new-thread modal, stacked thread reader and status list`)

  // A fresh dispatch has no AI title yet; exercise that real row without dispatching a provider. A write
  // into a thread on the board reaches no subscriber (store.ts plainThreads), so each step replaces its slot.
  const previousTitle = await page.evaluate(async () => {
    const { store, setBoard } = await import('/src/store.ts')
    const thread = store.board.threads.find(t => t.id === 'theme-running')
    const saved = { titleAuto: thread.titleAuto, aiTitle: thread.aiTitle, spawnedAt: thread.spawnedAt }
    const fresh = { titleAuto: true, aiTitle: '', spawnedAt: new Date().toISOString() }
    setBoard({ ...store.board, threads: store.board.threads.map(t => t.id === 'theme-running' ? { ...t, ...fresh } : t) })
    return saved
  })
  const provisional = '[data-sidebar-item="theme-running"]'
  await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('Spinning up'), {}, provisional)
  await contrast('provisional-title')
  assert.ok(result[`${name}-provisional-title-contrast`].some(row => row.text.includes('Spinning up')), 'The provisional title was actually sampled')
  await shot('provisional-title')
  await page.evaluate(async saved => {
    const { store, setBoard } = await import('/src/store.ts')
    setBoard({ ...store.board, threads: store.board.threads.map(t => t.id === 'theme-running' ? { ...t, ...saved } : t) })
  }, previousTitle)
  check(`${name} provisional sidebar title`)

  await page.click('[aria-label="Model and effort"]')
  await page.waitForSelector('[aria-label="Claude Code settings"]')
  await contrast('profile-grid')
  await shot('profile-grid')
  for (const [provider, backend, label] of [['Claude Code', 'claude', 'Claude Code compaction window'], ['Codex', 'codex', 'Codex context window']]) {
    await page.click(`[aria-label="${provider} settings"]`)
    await page.waitForSelector(`[data-agent-settings-menu="${backend}"]`)
    // The draft loads asynchronously and expands the collision-positioned popover. Wait until
    // the final Select exists and its center is hittable before measuring/clicking its coordinates.
    await page.waitForFunction(label => {
      const el = document.querySelector(`button[aria-label="${label}"]`)
      if (!el) return false
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }, {}, label)
    await contrast(`agent-settings-${backend}`)
    await shot(`agent-settings-${backend}`)
    await page.click(`button[aria-label="${label}"]`)
    await page.waitForSelector('[role="menu"]:not(.profile-grid-menu) [role="menuitemradio"]')
    await contrast(`context-${label.split(' ')[0].toLowerCase()}`)
    result[`${name}-context-${label.split(' ')[0].toLowerCase()}-ink`] = await measureAppearanceInk(page, `[aria-label="${label}"]`)
    await shot(`context-${label.split(' ')[0].toLowerCase()}`)
    await crop(`[aria-label="${label}"]`, `context-${label.split(' ')[0].toLowerCase()}`)
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="menu"]:not(.profile-grid-menu)', { hidden: true })
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-agent-settings-menu]', { hidden: true })
  }
  await page.keyboard.press('Escape')
  check(`${name} model-grid headers and nested context controls`)

  // A desktop header renames by clicking its title (ThreadTitle), on the board's pane and the full-screen
  // page alike; a phone's header has no editor, and renames from its ⋯ sheet (MobileThreadActionsSheet),
  // on the thread a board row opens and on a thread link alike. Keep every path, and the desktop title's
  // semantic focus treatment, covered when either header changes during palette migrations.
  const phoneTitle = '[data-mobile-thread-header] [data-mobile-thread-title]'
  const phoneRename = '[data-thread-actions-rename] input[aria-label="Thread title"]'
  const openPhoneRename = async () => {
    await stillAndHittable('[data-mobile-thread-more]')
    await page.click('[data-mobile-thread-more]')
    await stillAndHittable('[data-thread-action="rename"]')
    await page.click('[data-thread-action="rename"]')
    // The field takes focus and selects its seed in one frame, so typing replaces the seed.
    await page.waitForFunction(selector => document.querySelector(selector) === document.activeElement, {}, phoneRename)
  }
  const closedPhoneSheet = () => page.waitForSelector('[data-thread-actions-sheet]', { hidden: true })
  for (const width of [1440, 390]) {
    await page.setViewport({ width, height: 1000, deviceScaleFactor: 1 })
    for (const surface of ['queue', 'full']) {
      await page.goto(surface === 'queue' ? url : `${url}/thread/theme-question`, { waitUntil: 'networkidle2' })
      if (surface === 'queue') {
        const item = width === 390 ? '[data-mobile-thread-row="theme-question"]' : '[data-sidebar-item="theme-question"]'
        await page.waitForSelector(item)
        await page.click(item)
      }
      if (width === 390) {
        await page.waitForSelector(phoneTitle, { visible: true })
        const original = await page.$eval(phoneTitle, el => el.textContent)
        await openPhoneRename()
        assert.equal(await page.$eval(phoneRename, el => el.value), original)
        await page.keyboard.type('A cancelled theme edit')
        await contrast(`title-${surface}-${width}`)
        await shot(`title-${surface}-${width}`)
        await page.keyboard.press('Escape')
        await closedPhoneSheet()
        assert.equal(await page.$eval(phoneTitle, el => el.textContent), original)
        for (const value of ['A verified theme edit', original]) {
          await openPhoneRename()
          await page.keyboard.type(value)
          await page.keyboard.press('Enter')
          await closedPhoneSheet()
          await page.waitForFunction(({ selector, value }) => document.querySelector(selector)?.textContent === value, {}, { selector: phoneTitle, value })
        }
        continue
      }
      // The row opens the thread in the board's pane, under its header.
      const root = '[data-thread-header]'
      const title = `${root} button[title="Edit title"]`
      const editor = `${root} input[aria-label="Thread title"]`
      await page.waitForSelector(title, { visible: true })
      const original = await page.$eval(title, el => el.textContent)
      await page.click(title)
      await page.waitForFunction(selector => document.querySelector(selector) === document.activeElement, {}, editor)
      assert.equal(await page.$eval(editor, el => el.value), original)
      await page.keyboard.type('A cancelled theme edit')
      await page.keyboard.press('Escape')
      await page.waitForSelector(editor, { hidden: true })
      assert.equal(await page.$eval(title, el => el.textContent), original)
      for (const value of ['A verified theme edit', original]) {
        await page.click(title)
        await page.waitForFunction(selector => document.querySelector(selector) === document.activeElement, {}, editor)
        await page.keyboard.type(value)
        await page.keyboard.press('Enter')
        await page.waitForFunction(({ selector, value }) => {
          const el = document.querySelector(selector)
          return el?.textContent === value && !el.disabled
        }, {}, { selector: title, value })
      }
      await page.keyboard.press('Tab')
      await page.focus(title)
      assert.equal(await page.$eval(title, el => el.matches(':focus-visible') && el.classList.contains('focus-visible:ring-focus-ink-60')), true)
      await contrast(`title-${surface}-${width}`)
      result[`${name}-title-${surface}-${width}-ink`] = await measureThreadTitleInk(page, title)
      const row = (await (await page.$(title)).evaluateHandle(el => el.parentElement)).asElement()
      await crop8x(page, row, join(out, `${name}-title-${surface}-${width}.png`))
      await row.dispose()
    }
  }
  check(`${name} desktop title focus, rename and cancel on the pane and full screen, and the phone's sheet rename from a row and a link`)
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 })

  await page.goto(`${url}/thread/theme-question`, { waitUntil: "networkidle2" })
  await stillAndHittable("[data-question-option] > button")
  const firstPick = picked => page.waitForFunction(picked => document.querySelector('[data-question-option] > button')?.getAttribute('aria-pressed') === picked, {}, picked)
  await firstPick('false')
  await page.click("[data-question-option] > button")
  await firstPick('true')
  // A staged answer arms the prompt box's Send, which is what sends it: the cards draw no "Send answers"
  // of their own beside a prompt box (2026-10-11).
  await page.waitForFunction(() => {
    const send = document.querySelector("[data-send-split] [data-send]")
    return send && !send.disabled && !document.querySelector("[data-send-answers]")
  })
  await contrast("selected-question")
  const outlineContract = await page.evaluate(() => {
    const question = getComputedStyle(document.querySelector('.bg-question'))
    // The split pill paints the fill; its Send half paints only a hover tint over it.
    const fill = getComputedStyle(document.querySelector('[data-send-split]'))
    const send = getComputedStyle(document.querySelector('[data-send-split] [data-send]'))
    return { question: [question.backgroundColor, question.borderTopColor, question.borderTopWidth], send: [fill.backgroundColor, send.color] }
  })
  if (palette === 'light') assert.deepEqual(outlineContract.question, ['rgb(255, 255, 255)', 'rgb(220, 220, 220)', '1px'])
  assert.notEqual(outlineContract.send[0], outlineContract.send[1], 'The armed Send keeps its word legible on its fill')
  result[`${name}-question-outlines`] = outlineContract
  await shot("selected-question")
  await page.evaluate(() => {
    const text = document.querySelector('[data-question-option] p') ?? document.querySelector('[data-question-option] span')
    const range = document.createRange(); range.selectNodeContents(text)
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range)
  })
  assert.ok(await page.evaluate(() => getSelection().toString().length > 0))
  await shot("text-selection")
  await page.evaluate(() => getSelection().removeAllRanges())
  // A staged pick outlives a page load, so un-stage it: the next palette's pass stages it again from scratch.
  await page.click("[data-question-option] > button")
  await firstPick('false')

  await page.goto(url, { waitUntil: "networkidle2" })
  await page.evaluate(async () => { (await import("/src/store.ts")).store.showSettings = true })
  // Theme is a segmented control on its row since 2026-12-01 (SettingsParts.tsx); the dropdown and its
  // "?" tooltip went with the redesign, so their menu and help shots did too.
  const THEME = '[role="radiogroup"][aria-label="Theme"]'
  await page.waitForSelector(THEME)
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".frizz-sheet-panel")).opacity === "1")
  let serverWrites = 0
  const request = req => { if (req.url().includes("settingsSet")) serverWrites++ }
  page.on("request", request)
  for (const choice of [palette === "light" ? "Dark" : "Light", palette === "light" ? "Light" : "Dark"]) {
    await page.evaluate((selector, choice) => [...document.querySelectorAll(`${selector} [role="radio"]`)].find(el => el.textContent.trim() === choice).click(), THEME, choice)
    await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, {}, choice.toLowerCase())
  }
  page.off("request", request)
  assert.equal(serverWrites, 0, "Theme never writes server settings")
  await settle()
  const formEdges = await page.evaluate(() => {
    const groups = [...document.querySelectorAll('.frizz-sheet-panel [role="radiogroup"]')]
    return groups.map(group => ({ radios: [...group.querySelectorAll('[role="radio"]')].map(el => getComputedStyle(el).borderTopWidth) }))
  })
  assert.ok(formEdges.length >= 2)
  for (const group of formEdges) assert.ok(group.radios.every(width => width === '0px'), 'Segments do not own separate frames')
  assert.equal(await page.$$eval('.frizz-sheet-panel button', buttons => buttons.some(el => ['Mono', 'Sans'].includes(el.textContent.trim()))), false, 'There is no font setting')
  for (const choice of ['Off', 'On']) {
    const saved = page.waitForResponse(response => response.url().includes('/rpc/settingsSet') && response.ok())
    await page.evaluate(choice => {
      const sw = document.querySelector('[data-setting="project-rail"] [role="switch"]')
      if ((sw.getAttribute('aria-checked') === 'true') !== (choice === 'On')) sw.click()
      // Already there: flip it twice, so the save under test still happens.
      else { sw.click(); sw.click() }
    }, choice)
    await saved
    await page.waitForFunction(() => [...document.querySelectorAll('header span')].some(el => el.textContent === 'Saved'))
    await page.evaluate(async () => {
      await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})))
    })
    await contrast(`settings-saved-${choice.toLowerCase()}`)
    assert.ok(result[`${name}-settings-saved-${choice.toLowerCase()}-contrast`].some(row => row.text === 'Saved'), 'The actual settings save result was sampled')
    await shot(`settings-saved-${choice.toLowerCase()}`)
  }
  check(`${name} real settings save result`)
  await page.focus(`${THEME} [role="radio"][aria-checked="true"]`)
  await page.keyboard.press("Tab")
  await page.keyboard.down("Shift"); await page.keyboard.press("Tab"); await page.keyboard.up("Shift")
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame)
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
  })
  const controls = await measureControlContrast(page, [
    // The segments show focus as a ring (SettingsParts.tsx), which `focus` measures and `outlineColor` cannot.
    { label: 'Theme focus', selector: `${THEME} [role="radio"]:focus-visible`, property: 'focus' },
    { label: 'Theme choice', selector: `${THEME} [role="radio"][aria-checked="true"]`, property: 'color' },
  ])
  result[`${name}-controls`] = controls
  if (palette === 'light') assert.deepEqual(controls.filter(c => c.ratio < 3), [], 'Meaningful controls meet 3:1')
  await shot("theme-focus")
  check(`${name} Theme segments, focus and browser-only persistence`)

  const inspectDestructive = async label => {
    const selector = '[role="dialog"] button[class*="bg-danger"]'
    await page.waitForSelector(selector, { visible: true })
    const settle = () => page.evaluate(async () => {
      await new Promise(requestAnimationFrame)
      await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})))
    })
    await page.mouse.move(0, 0)
    await settle()
    assert.equal(await page.$eval(selector, el => getComputedStyle(el).opacity), '1', 'The normal sample is fully opaque')
    await contrast(`${label}-normal`)
    const input = await page.createCDPSession()
    try {
      await input.send('Emulation.setTouchEmulationEnabled', { enabled: true })
      await page.hover(selector)
      await settle()
      assert.equal(await page.$eval(selector, el => getComputedStyle(el).opacity), '1', 'Touch-only input is a negative control for the media-gated hover rule')
      if (process.env.THEME_VERIFY_HOVER_NONE === '1') {
        assert.equal(await page.evaluate(() => matchMedia('(hover: hover)').matches), false, 'The forced no-hover run must exercise the fallback')
      } else {
        await input.send('Emulation.setTouchEmulationEnabled', { enabled: false })
      }
      // Headless hosts without hover input need the equivalent media endpoint. Reuse the compiled
      // hover rules, not an inline opacity that could hide a regression in those rules.
      const media = await page.evaluateHandle(() => {
        const changed = []
        if (!matchMedia('(hover: hover)').matches) {
          const visit = rules => {
            for (const rule of rules) {
              if (rule.type === CSSRule.MEDIA_RULE && /^\(hover:\s*hover\)$/.test(rule.conditionText)) {
                changed.push({ rule, condition: rule.media.mediaText })
                rule.media.mediaText = 'all'
              }
              if (rule.cssRules) visit(rule.cssRules)
            }
          }
          for (const sheet of document.styleSheets) visit(sheet.cssRules)
          if (!changed.length) throw new Error('No compiled hover media rules were found')
        }
        return changed
      })
      try {
        result[`${name}-${label}-hover-input`] = await media.evaluate(changed => changed.length ? 'equivalent CSS media endpoint' : 'native pointer hover')
        await page.hover(selector)
        await settle()
        assert.deepEqual(await page.$eval(selector, el => ({ hovered: el.matches(':hover'), opacity: getComputedStyle(el).opacity })), { hovered: true, opacity: '0.9' }, 'The compiled CSS hover endpoint is active before sampling')
        await contrast(`${label}-hover`)
        await shot(`${label}-hover`)
      } finally {
        await media.evaluate(changed => { for (const { rule, condition } of changed) rule.media.mediaText = condition })
        await media.dispose()
      }
    } finally {
      await input.send('Emulation.setTouchEmulationEnabled', { enabled: false })
      await input.detach()
    }
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="dialog"]', { hidden: true })
  }
  await page.goto(new URL('/', url).href, { waitUntil: 'networkidle2' })
  await page.hover('[aria-label="More actions for theme-project"]')
  await page.click('[aria-label="More actions for theme-project"]')
  await page.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.includes('Project settings')).click())
  await page.click('[data-project-setting="name"]')
  await page.waitForSelector('[aria-label="Project name"]')
  await page.type('[aria-label="Project name"]', 'renamed-project')
  await contrast('rename-project')
  await shot('rename-project')
  // The launching project's directory cannot move. Exercise the real refusal without renaming it.
  await page.click('#rename-project input[type="checkbox"]')
  const refusal = page.waitForResponse(response => response.url().endsWith('/rpc/projectRename'))
  await page.click('button[form="rename-project"]')
  assert.equal((await refusal).status(), 500, 'The real server refuses moving its own launching directory')
  result.expectedConsoleErrors ??= []
  result.expectedConsoleErrors.push(`Failed to load resource: the server responded with a status of 500 (Internal Server Error) ${new URL('/_frizz/rpc/projectRename', url)}`)
  await page.waitForFunction(() => document.querySelector('#rename-project')?.textContent.includes('cannot be renamed'))
  await contrast('rename-project-error')
  await shot('rename-project-error')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[role="dialog"]', { hidden: true })
  await page.click('[aria-label="More actions for theme-project"]')
  await page.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.includes('Project settings')).click())
  await page.click('[data-project-setting="remove"]')
  await inspectDestructive('delete-project')
  await page.goto(`${url}/thread/theme-rich`, { waitUntil: 'networkidle2' })
  // The thread's own prompt box: the full-screen page's rail has a new-thread box above it. Its `/` menu asks
  // the thread's session for its skills, and the fixture's session is not running, so the server refuses
  // and the menu offers none.
  await page.type('textarea[data-surface="chatComposer"]', ' /logout')
  result.expectedConsoleErrors.push(`Failed to load resource: the server responded with a status of 500 (Internal Server Error) ${new URL(`/_frizz/${new URL(url).pathname.split('/')[2]}/rpc/threadSkills?input=${encodeURIComponent(JSON.stringify({ slug: 'theme-rich' }))}`, url)}`)
  await page.keyboard.down('Meta')
  await page.keyboard.press('Enter')
  await page.keyboard.up('Meta')
  await inspectDestructive('sign-out')
  check(`${name} destructive confirmation labels in normal and pointer-hover states, without submitting either action`)

  await page.goto(`${url}/thread/theme-rich`, { waitUntil: "networkidle2" })
  await page.evaluate(() => [...document.querySelectorAll('button[aria-expanded="false"]')].find(el => el.textContent.includes("Ran 3 tool calls"))?.click())
  await page.waitForSelector(".frizz-diff")
  await page.$eval('[data-drawer-transcript-scroll]', el => { el.scrollTop = 0 })
  await page.evaluate(() => {
    for (const button of document.querySelectorAll('.frizz-diff-header button[aria-expanded="false"],.frizz-bash-header button[aria-expanded="false"],button.frizz-bash-header[aria-expanded="false"]')) button.click()
  })
  await page.waitForSelector('.frizz-diff-body:not([hidden])')
  await page.waitForFunction(() => [...document.querySelectorAll('.frizz-bash-body')].some(el => el.textContent.includes('const palette')))
  await contrast("tool-diff")
  await shot("tool-diff")
  check(`${name} real Edit diff, Read excerpt and failed tool`)

  // The embedded Vite server serves one HTML entry. Select the existing component-gallery entry
  // for this complementary renderer check; its network fixture is not claimed as GitHub E2E.
  // A real loopback response keeps Chrome's network address-space classification intact. Fulfilling
  // the document through request interception classifies it public and blocks Vite's loopback HMR.
  const gallery = createServer(async (req, res) => {
    try {
      const integration = req.url.startsWith('/light-mode-integration-fixture.html')
      const isEntry = integration || req.url.startsWith('/github-hovercard-fixture.html')
      const upstream = await fetch(isEntry ? url : new URL(req.url, url))
      res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream' })
      res.end(isEntry ? (await upstream.text()).replace('/src/main.tsx', integration ? '/src/light-mode-integration-fixture.tsx' : '/src/github-hovercard-fixture.tsx') : Buffer.from(await upstream.arrayBuffer()))
    } catch (error) { res.writeHead(502); res.end(String(error)) }
  })
  gallery.listen(0, '127.0.0.1')
  await once(gallery, 'listening')
  try {
  await page.goto(`http://127.0.0.1:${gallery.address().port}/github-hovercard-fixture.html?font=${font}&theme=${palette}`, { waitUntil: "networkidle2" })
  await page.waitForSelector('[data-case="issue-closed"]')
  const readings = []
  for (const y of [0, 600, 1200, 1800]) {
    await page.evaluate(y => scrollTo(0, y), y)
    readings.push(...await measureTextContrast(page))
  }
  result[`${name}-github-components-contrast`] = readings
  await page.evaluate(() => scrollTo(0, 0))
  await shot("github-components")
  check(`${name} actual GitHub card components: all states and external label edge cases`)
  await page.goto(`http://127.0.0.1:${gallery.address().port}/light-mode-integration-fixture.html?font=${font}&theme=${palette}`, { waitUntil: 'networkidle2' })
  await page.waitForSelector('[data-provider-marks] [role="img"]')
  assert.equal(await page.$$eval('[data-provider-marks] [role="img"]', els => els.length), 7)
  assert.equal(await page.$$eval('[data-issue-watches] [data-wait-row]', els => els.length), 4)
  // An ACP agent's model has no pill of its own any more: it is a dropdown in the model menu (ab7c5d983).
  const ink = await promisify(execFile)('nub', [fileURLToPath(new URL('../ink-gaps.mjs', import.meta.url)), page.url(),
    '[data-wait-row="issue:acme/app#1"] > span:first-child svg,[data-wait-row="issue:acme/app#1"] > a',
    `--browser=${page.browser().wsEndpoint()}`, '--dsf=8', '--w=390', '--h=1000', '--wait=300', '--pad=0'], { encoding: 'utf8' })
  result[`${name}-issue-watch-gaps`] = JSON.parse(ink.stdout)
  await page.bringToFront()
  const marks = await measureControlContrast(page, [
    ...Array.from({ length: 7 }, (_, i) => ({ label: `ACP mark ${i}`, selector: `[data-provider-marks] > div:nth-child(${i + 1}) [role="img"]`, property: 'color' })),
    { label: 'Unknown issue mark', selector: '[data-wait-row="issue:acme/app#1"] svg', property: 'color' },
  ])
  result[`${name}-integrated-marks`] = marks
  if (palette === 'light') assert.deepEqual(marks.filter(mark => mark.ratio < 3), [], 'Integrated provider and issue marks meet 3:1')
  for (const width of [1440, 390]) {
    await page.setViewport({ width, height: 1000, deviceScaleFactor: 1 })
    const rows = await page.$$eval('[data-issue-watches] [data-wait-row]', els => els.map(el => {
      const row = el.getBoundingClientRect()
      return { height: row.height, width: row.width, scrollWidth: el.scrollWidth, children: [...el.children].map(child => {
        const rect = child.getBoundingClientRect()
        return { top: rect.top - row.top, left: rect.left - row.left, width: rect.width, height: rect.height }
      }) }
    }))
    result[`${name}-issue-rows-${width}`] = rows
    await shot(`integrated-renderers-${width}`)
    // The trailing chevron deliberately overhangs its box by 4px to align its ink. Check the
    // single-line contract and document overflow, not that intentional box-level overhang.
    assert.ok(rows.every(row => row.height < 32 && row.children.every(child => child.top >= 0 && child.top + child.height <= row.height)), 'Issue watches retain their real single-line layout')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Integrated controls do not overflow the viewport')
    await contrast(`integrated-renderers-${width}`)
    await crop('[data-issue-watches]', `issue-watches-${width}`)
  }
  check(`${name} ACP provider marks and issue watch states`)
  } finally {
    await page.goto(url, { waitUntil: "networkidle2" })
    gallery.closeAllConnections()
    await new Promise(resolve => gallery.close(resolve))
  }

  await page.goto(url, { waitUntil: "networkidle2" })
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 })
  await page.waitForSelector('[data-mobile-tab="running"]')
  for (const band of ["running", "snoozed", "done", "queue"]) {
    await page.click(`[data-mobile-tab="${band}"]`)
    await contrast(`phone-${band}`)
    await shot(`phone-${band}`)
  }
  // The Projects page the header's ‹ opens (a tab of the bar until 2026-12-02).
  await page.click('[data-mobile-projects]')
  await page.waitForSelector('[data-mobile-projects-page]')
  await contrast('phone-projects')
  await shot('phone-projects')
  await page.goto(`${url}/thread/theme-question`, { waitUntil: 'networkidle2' })
  // A phone lists a thread's questions compactly and answers them on a page its bar's Answer opens.
  await page.waitForSelector('[data-compact-questions] [data-compact-option]')
  await contrast('phone-question')
  await shot('phone-question')
  await stillAndHittable('[data-phone-answer-open]')
  await page.click('[data-phone-answer-open]')
  await stillAndHittable('[data-answer-sheet] [data-answer-step]')
  await contrast('phone-answer-sheet')
  await shot('phone-answer-sheet')
  await page.click('[data-answer-close]')
  await page.waitForSelector('[data-answer-sheet]', { hidden: true })
  await stillAndHittable('[data-phone-bar-menu]')
  await page.click('[data-phone-bar-menu]')
  await stillAndHittable('[data-phone-bar-sheet] [data-thread-action="mark-done"]')
  await contrast('phone-bar-menu')
  await shot('phone-bar-menu')
  await page.goto(url, { waitUntil: 'networkidle2' })
  // The board's ⋯ sheet went away with the 2026-09-30 phone redesign; its gear opens the Settings
  // sheet, whose Status group carries the connection and quota readings the ⋯ sheet held.
  await page.click('[data-mobile-settings]')
  await page.waitForFunction(() => {
    const sheet = document.querySelector('[data-settings-sheet]')
    return sheet && sheet.style.transform === 'translateY(0%)' && sheet.getAnimations().length === 0
  })
  await contrast('phone-settings')
  await shot('phone-settings')
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 })
  await page.goto(url, { waitUntil: "networkidle2" })
}
