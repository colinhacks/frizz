import assert from "node:assert/strict"
import test from "node:test"

// Opt-in like the other *.e2e.test.ts here. Needs a REAL Frizz serving at least two projects — the
// settings drawer only mounts inside a board, and the bug is in the seam between a client-side
// project switch and the per-project query cache — which `scripts/adhoc-stack.mjs` builds in one command:
//   nub scripts/adhoc-stack.mjs --port=45782 --project=/abs/a --also-project=/abs/b > /tmp/stack.log 2>&1 &
//   FRIZZ_PROJECT_RAIL_E2E_URL=http://127.0.0.1:45782 nub run test \
//     packages/web/src/lib/projectRail.e2e.test.ts
const baseUrl = process.env.FRIZZ_PROJECT_RAIL_E2E_URL

// THE RAIL FOLLOWS THE SETTING WITHOUT A RELOAD, after a client-side project switch. `["settingsGet"]`
// hashes under the project the URL names at render time (lib/queryKeyScope.ts), and the layout that
// hosts the rail is mounted once and never re-rendered by a navigation — so the rail's query stayed
// bound to the project it was cold-loaded on (the grid's "" scope), while the drawer wrote its save
// under the board's scope. The select flipped to "Always shown" and the rail did not appear until a
// reload happened to land on a board (maintainer 2026-08-24: "it literally only shows up when I'm in
// the home page"). Every piece is fine in isolation; only a real navigation followed by a real save
// reaches the seam, so this drives exactly that sequence.
test("flipping 'Project sidebar' on a board reached from the grid shows the rail without a reload", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  // Start from HIDDEN, whatever the sandbox was left at. `projectRail` is a machine setting, so the
  // unprefixed (launching-project) write is the one every board reads.
  const rpc = `${baseUrl}/_frizz/rpc`
  const headers = { origin: baseUrl!, "content-type": "application/json" }
  const current = (await (await fetch(`${rpc}/settingsGet`, { headers })).json()) as { result: Record<string, unknown> }
  const reset = await fetch(`${rpc}/settingsSet`, { method: "POST", headers, body: JSON.stringify({ ...current.result, projectRail: false }) })
  assert.equal(reset.status, 200, `settingsSet must succeed: ${await reset.text()}`)

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    const rail = () => page.evaluate(() => document.querySelector('nav[aria-label="Projects"]') !== null)

    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle2" })
    assert.equal(await rail(), false, "the rail starts hidden on the grid")

    // Into a board CLIENT-SIDE, through the grid's own tile — a document load would rebind the cache.
    const slug = await page.evaluate(() => {
      const a = document.querySelector<HTMLAnchorElement>('a[href^="/project/"]')
      a?.click()
      return a?.getAttribute("href")?.split("/")[2]
    })
    assert.ok(slug, "the grid lists at least one project")
    await page.waitForFunction((s) => location.pathname === `/project/${s}`, {}, slug)
    await page.waitForSelector('[aria-label="Settings"]', { timeout: 15_000 })
    assert.equal(await rail(), false, "still hidden after the switch")

    await page.click('[aria-label="Settings"]')
    // The drawer eases in from the right. A real click aimed while it is still moving lands where the
    // button WAS, and under load that was often enough to lose the press entirely: no save went out, and
    // the rail rightly never came. Measure it where it lands.
    await page.waitForFunction(() => {
      const panel = document.querySelector<HTMLElement>("[data-settings-panel]")
      return panel !== null && panel.getAnimations().length === 0 && getComputedStyle(panel).opacity === "1" && Math.abs(panel.getBoundingClientRect().right - innerWidth) < 0.5
    }, { timeout: 10_000 })
    // "Project sidebar" is a select on its row (SettingsDrawer, Appearance group): Labeled, Icons or Off, live
    // once the server settings have loaded. Real clicks, so each press has to reach the drawer through whatever
    // sits on top of it. Icons, so the pick is the style as well as the switch: the rail must arrive drawn as
    // squares, the style just chosen, and not the labeled default.
    const select = await page.waitForSelector('[role="dialog"][aria-label="Settings"] [data-setting="project-rail"] button[aria-label="Project sidebar"]:not([disabled])', { timeout: 10_000 })
    await select!.click()
    const icons = await page.waitForSelector('[role="menuitemradio"]::-p-text(Icons)', { timeout: 5_000 })
    await icons!.click()

    // The save is one round trip; the rail must follow it on THIS page, not on the next load.
    await page.waitForFunction(() => document.querySelector('nav[aria-label="Projects"]') !== null, { timeout: 10_000 })
      .catch(() => assert.fail("the rail never appeared after the setting flipped — the drawer's save landed in a cache entry the rail was not reading"))
    assert.equal(await page.$eval('nav[aria-label="Projects"]', (nav) => nav.getAttribute("data-rail-style")), "icons", "the rail draws in the style picked")
    assert.equal(page.url(), `${baseUrl}/project/${slug}`, "no navigation happened along the way")
    // The gear followed the rail to its foot, and the status row let go of it (lib/projectRail.ts
    // useProjectRailShowing): one gear on the page, wherever the rail is.
    await page.waitForSelector("[data-rail-settings]", { timeout: 10_000 })
    assert.equal(await page.$('[data-status-row] button[aria-label="Settings"]'), null, "the row no longer draws a gear")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
    // The pick changed the style as well as the switch; the next test starts from what this one found.
    await fetch(`${rpc}/settingsSet`, { method: "POST", headers, body: JSON.stringify(current.result) })
  }
})

// THE RAIL IS THERE ON THE FIRST RENDER OF A RELOAD, before the server has answered. `projectRail`
// arrives in `settingsGet`, one round trip after React mounts, and the hook used to answer HIDDEN
// until then — so with the rail on, every refresh painted the page flush left and then pushed it 57px
// right when the answer came (maintainer 2026-08-25: "This is layout shift"). The hook now mirrors
// the last answer into localStorage and reads it while the query is pending. Holding the RPC response
// is what turns "a beat late" into something an assertion can see; the control writes "hidden" into the
// mirror and holds the same response, and the rail must NOT be there — otherwise the check would pass on
// a page that simply rendered the rail unconditionally. With no mirror at all the rail shows, as the
// server's default has since 2026-11-30.
//
// THE MIRROR HOLDS THE STYLE TOO since 2026-12-04 (`icons` or `labeled`, Settings.projectRailStyle): the
// squares' 57px column against the labeled 224px one is the same shift, so the first render has the width
// right as well. The mirror's old `shown` reads as the default, labeled.
test("reloading with the rail on renders it, in its style, before settingsGet answers, from the localStorage mirror", {
  skip: !baseUrl,
  timeout: 90_000,
}, async () => {
  const rpc = `${baseUrl}/_frizz/rpc`
  const headers = { origin: baseUrl!, "content-type": "application/json" }
  const current = (await (await fetch(`${rpc}/settingsGet`, { headers })).json()) as { result: Record<string, unknown> }
  const set = async (patch: Record<string, unknown>) => {
    const r = await fetch(`${rpc}/settingsSet`, { method: "POST", headers, body: JSON.stringify({ ...current.result, ...patch }) })
    assert.equal(r.status, 200, `settingsSet must succeed: ${await r.text()}`)
  }

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    const rail = () => page.evaluate(() => document.querySelector('nav[aria-label="Projects"]') !== null)
    // The rail's style as drawn, and the space the page leaves for it: the two must agree from the first
    // render. Read on a board, since the `/` grid keeps the rail hidden (routes.tsx RootLayout).
    const drawn = () => page.evaluate(() => ({
      style: document.querySelector('nav[aria-label="Projects"]')?.getAttribute("data-rail-style") ?? null,
      inset: getComputedStyle(document.querySelector("[data-page-root]")!).paddingLeft,
    }))
    const projects = (await (await fetch(`${rpc}/projectsList`, { headers })).json()) as { result: Array<{ slug: string }> }
    const board = `${baseUrl}/project/${projects.result[0]!.slug}`

    // One ordinary load per style: the server answers, the hook writes the mirror.
    for (const style of ["icons", "labeled"] as const) {
      await set({ projectRail: true, projectRailStyle: style })
      await page.goto(board, { waitUntil: "networkidle2" })
      assert.equal(await rail(), true, `${style}: the rail shows once settings have loaded`)
      assert.deepEqual(await drawn(), { style, inset: style === "icons" ? "57px" : "224px" }, `${style}: the rail and the inset agree`)
      assert.equal(await page.evaluate(() => localStorage.getItem("frizz-project-rail")), style, `${style}: the mirror recorded the answer`)
    }

    // From here every settingsGet is HELD: the page renders, mounts, and never hears from the server.
    let held: Array<{ continue: () => Promise<void> }> = []
    let holding = false
    await page.setRequestInterception(true)
    page.on("request", (req) => {
      if (holding && /\/rpc\/settingsGet/.test(req.url())) held.push(req)
      else void req.continue()
    })
    const mounted = () => page.waitForSelector("#root > *", { timeout: 15_000 })

    holding = true
    // The server now says labeled; the mirror, set by hand, is the only thing that can say icons.
    for (const mirror of ["icons", "labeled", "shown"] as const) {
      held = []
      await page.evaluate((value) => localStorage.setItem("frizz-project-rail", value), mirror)
      await page.reload({ waitUntil: "domcontentloaded" })
      await mounted()
      // Give a wrong render every chance to happen: the request is in flight, nothing will answer it.
      await new Promise((r) => setTimeout(r, 500))
      assert.ok(held.length > 0, `${mirror}: the reload asked for settings (the hold is real)`)
      assert.equal(await rail(), true, `${mirror}: the rail is on the first render, with settingsGet still unanswered`)
      const style = mirror === "icons" ? "icons" : "labeled"
      assert.deepEqual(await drawn(), { style, inset: style === "icons" ? "57px" : "224px" }, `${mirror}: the first render draws the mirror's style, at its width`)
    }

    // CONTROL: a mirror that says hidden, same hold — the rail must be absent, or the assertion above
    // proved nothing. The held requests are NOT released first: the answer would land in the old
    // document and the hook would write the mirror straight back, after this has changed it. The reload
    // cancels them.
    held = []
    await page.evaluate(() => localStorage.setItem("frizz-project-rail", "hidden"))
    await page.reload({ waitUntil: "domcontentloaded" })
    await mounted()
    await new Promise((r) => setTimeout(r, 500))
    assert.ok(held.length > 0, "the control reload asked for settings too")
    assert.equal(await rail(), false, "a mirror that says hidden keeps the rail off the first render")

    // No mirror, same hold: the server's default, shown.
    held = []
    await page.evaluate(() => localStorage.removeItem("frizz-project-rail"))
    await page.reload({ waitUntil: "domcontentloaded" })
    await mounted()
    await new Promise((r) => setTimeout(r, 500))
    assert.ok(held.length > 0, "the last reload asked for settings too")
    assert.equal(await rail(), true, "with no mirror and no answer the rail shows (the server default)")

    for (const r of held) await r.continue()
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
    await set({ projectRail: current.result.projectRail, projectRailStyle: current.result.projectRailStyle })
  }
})

// "ADD A PROJECT" ON THE RAIL, WITH NO PICKER TO OPEN, ASKS FOR THE FOLDER WHERE THE OPERATOR IS. The
// server answers `unavailable` when the machine has no folder picker, and at once when the page is on
// another machine than the picker would open on (server router `pickerOnAnotherScreen`). The rail then
// sent its operator to `/`, where nothing opened: the grid shows the add dialog for its own click only,
// and `/` is the Console for whoever keeps it as home. It opens the folder browser itself now, its field
// ready for a path (AddProjectDialog).
//
// The picker's two procedures are answered HERE, in the page, and never reach the server: a real answer
// from this machine's own tab is a native panel on the screen of whoever runs the test.
//
// In either style: the squares' dotted add button, or the labeled rail's "Add project" row.
test("the rail's Add a project, told there is no picker, opens the folder browser in place", {
  skip: !baseUrl,
  timeout: 180_000,
}, async () => {
  const rpc = `${baseUrl}/_frizz/rpc`
  const headers = { origin: baseUrl!, "content-type": "application/json" }
  const current = (await (await fetch(`${rpc}/settingsGet`, { headers })).json()) as { result: Record<string, unknown> }
  const set = async (patch: Record<string, unknown>) => {
    const r = await fetch(`${rpc}/settingsSet`, { method: "POST", headers, body: JSON.stringify({ ...current.result, ...patch }) })
    assert.equal(r.status, 200, `settingsSet must succeed: ${await r.text()}`)
  }
  const projects = (await (await fetch(`${rpc}/projectsList`, { headers })).json()) as { result: Array<{ slug: string }> }
  const slug = projects.result[0]?.slug
  assert.ok(slug, "the stack serves at least one project")
  const reason = "The folder picker opens on the computer running Frizz"

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
    const asked: string[] = []
    await page.setRequestInterception(true)
    page.on("request", (request) => {
      const procedure = /\/rpc\/(projectPick(?:Warm)?)(?:\?|$)/u.exec(request.url())?.[1]
      if (!procedure) return void request.continue()
      asked.push(procedure)
      const result = procedure === "projectPick" ? { kind: "unavailable", reason } : { warming: false }
      void request.respond({ status: 200, contentType: "application/json", body: JSON.stringify({ result }) })
    })
    for (const style of ["icons", "labeled"] as const) {
      await set({ projectRail: true, projectRailStyle: style })
      const add = style === "icons"
        ? 'nav[data-rail-style="icons"] button[aria-label="Add a project"]'
        : 'nav[data-rail-style="labeled"] button::-p-text(Add project)'

      for (const path of [`/project/${slug}`, "/console"]) {
        await page.goto(`${baseUrl}${path}`, { waitUntil: "domcontentloaded" })
        await page.waitForSelector(add, { visible: true, timeout: 30_000 })
        await page.click(add)
        await page.waitForFunction(() => document.querySelector('[role="dialog"]') !== null, { timeout: 5_000 })
          .catch(() => assert.fail(`${style} ${path}: no dialog opened, at ${page.url()}`))
        assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('[role="dialog"] input') && document.querySelector('[role="dialog"] [data-folder-list]') !== null), true, `${style} ${path}: the folder browser, its field focused`)
        assert.equal(new URL(page.url()).pathname, path, `${style} ${path}: the operator is where they were`)
        assert.equal(await page.$eval(add, (button) => (button as HTMLButtonElement).disabled), false, `${style} ${path}: the button is not left disabled`)
        await page.keyboard.press("Escape")
        await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null, { timeout: 5_000 })
      }
      // Closed and opened again, it starts afresh: what was typed is gone, and the field is focused for the next
      // search (2026-12-02).
      const reopen = async () => {
        await page.click(add)
        await page.waitForSelector('[role="dialog"] input', { visible: true, timeout: 5_000 })
      }
      await reopen()
      await page.type('[role="dialog"] input', "zzq")
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null, { timeout: 5_000 })
      await reopen()
      assert.deepEqual(await page.$eval('[role="dialog"] input', (input) => {
        const field = input as HTMLInputElement
        return { value: field.value, focused: document.activeElement === field, caret: [field.selectionStart, field.selectionEnd] }
      }), { value: "", focused: true, caret: [0, 0] }, `${style}: a close throws the search away`)
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => document.querySelector('[role="dialog"]') === null, { timeout: 5_000 })
    }
    assert.ok(asked.includes("projectPick"), "the click asked for the picker, and the page answered it")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
    await set({ projectRail: current.result.projectRail, projectRailStyle: current.result.projectRailStyle })
  }
})

// THE RAIL'S KNOB IS THE PAGE'S, AND THE ADDRESS SAYS IT (maintainer 2026-12-08: "the sidebar visibility should
// be like tracked in the URL"). It flipped the machine setting until then, so hiding the rail in one tab hid it
// in every tab. Now it writes `projects=hidden` and leaves Settings alone; the choice survives a reload, rides
// along a thread, the grid and a project switch, and Back to an entry from before the choice is the setting
// again. Showing it again, or choosing in Settings, takes the parameter off. Needs `alpha` with a thread in
// its queue and a second project `beta` (seed-console-bands.mjs, the recipe railSettings.e2e uses).
test("the rail's knob hides it on this page through its address, not the setting, and the choice rides along", {
  skip: !baseUrl,
  timeout: 180_000,
}, async () => {
  const rpc = `${baseUrl}/_frizz/rpc`
  const headers = { origin: baseUrl!, "content-type": "application/json" }
  const read = async () => ((await (await fetch(`${rpc}/settingsGet`, { headers })).json()) as { result: Record<string, unknown> }).result
  const current = await read()
  const set = async (patch: Record<string, unknown>) => {
    const r = await fetch(`${rpc}/settingsSet`, { method: "POST", headers, body: JSON.stringify({ ...current, ...patch }) })
    assert.equal(r.status, 200, `settingsSet must succeed: ${await r.text()}`)
  }
  await set({ projectRail: true, projectRailStyle: "labeled" })

  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })
    const state = () => page.evaluate(() => ({
      rail: document.querySelector('nav[aria-label="Projects"]') !== null,
      projects: new URLSearchParams(location.search).get("projects"),
      thread: new URLSearchParams(location.search).get("thread"),
      path: location.pathname,
    }))
    const railIs = (shown: boolean) => page.waitForFunction((shown) => (document.querySelector('nav[aria-label="Projects"]') !== null) === shown, { timeout: 10_000 }, shown)

    await page.goto(`${baseUrl}/project/alpha`, { waitUntil: "networkidle2" })
    await railIs(true)
    // A thread first, so the page has an entry from before the choice to go Back to.
    await page.waitForSelector("[data-sidebar-row-link]", { timeout: 15_000 })
    await page.evaluate(() => document.querySelector<HTMLElement>("[data-sidebar-row-link]")!.click())
    await page.waitForFunction(() => new URLSearchParams(location.search).get("thread") !== null, { timeout: 10_000 })
    const thread = (await state()).thread

    await page.click('[data-project-rail-toggle="shown"]')
    await railIs(false)
    await page.waitForFunction(() => new URLSearchParams(location.search).get("projects") === "hidden", { timeout: 5_000 })
    assert.deepEqual(await state(), { rail: false, projects: "hidden", thread, path: "/project/alpha" }, "hidden in the address, the thread kept")
    assert.equal((await read()).projectRail, true, "the machine setting is untouched")

    // Another tab starts from the setting.
    const other = await browser.newPage()
    await other.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })
    await other.goto(`${baseUrl}/project/alpha`, { waitUntil: "networkidle2" })
    await other.waitForSelector('nav[aria-label="Projects"]', { timeout: 10_000 })
    await other.close()

    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector("[data-sidebar-row-link]", { timeout: 15_000 })
    assert.deepEqual(await state(), { rail: false, projects: "hidden", thread, path: "/project/alpha" }, "a reload keeps it")

    await page.goBack()
    await page.waitForFunction(() => new URLSearchParams(location.search).get("thread") === null, { timeout: 10_000 })
    await railIs(true)
    assert.equal((await state()).projects, null, "Back to the entry from before the choice is the setting")
    await page.goForward()
    await railIs(false)
    assert.equal((await state()).projects, "hidden", "Forward is the choice again")

    // Through the grid (which draws no rail and says nothing) and into the other project, by links that never
    // spell the parameter.
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-status-row] a[href="/?home=projects"]')!.click())
    await page.waitForFunction(() => location.pathname === "/", { timeout: 10_000 })
    assert.equal((await state()).projects, null, "the grid's address says nothing")
    await page.waitForSelector('a[href="/project/beta"]', { timeout: 10_000 })
    await page.evaluate(() => document.querySelector<HTMLElement>('a[href="/project/beta"]')!.click())
    await page.waitForFunction(() => location.pathname === "/project/beta" && new URLSearchParams(location.search).get("projects") === "hidden", { timeout: 10_000 })
    await page.waitForSelector("[data-project-rail-toggle]", { timeout: 10_000 })
    assert.equal((await state()).rail, false, "the other project opens with the rail still hidden")

    // Shown again: the choice matches the setting, so the parameter comes off.
    await page.click('[data-project-rail-toggle="hidden"]')
    await railIs(true)
    await page.waitForFunction(() => location.search === "", { timeout: 5_000 })

    // A choice in Settings shows on the page over the knob's.
    await page.click('[data-project-rail-toggle="shown"]')
    await railIs(false)
    await page.waitForFunction(() => new URLSearchParams(location.search).get("projects") === "hidden", { timeout: 5_000 })
    // With the rail hidden, the gear is the status row's (useProjectRailShowing).
    await (await page.waitForSelector('[data-status-row] button[aria-label="Settings"]', { timeout: 10_000 }))!.click()
    await page.waitForFunction(() => {
      const panel = document.querySelector<HTMLElement>("[data-settings-panel]")
      return panel !== null && panel.getAnimations().length === 0 && getComputedStyle(panel).opacity === "1" && Math.abs(panel.getBoundingClientRect().right - innerWidth) < 0.5
    }, { timeout: 10_000 })
    const select = await page.waitForSelector('[role="dialog"][aria-label="Settings"] [data-setting="project-rail"] button[aria-label="Project sidebar"]:not([disabled])', { timeout: 10_000 })
    await select!.click()
    const icons = await page.waitForSelector('[role="menuitemradio"]::-p-text(Icons)', { timeout: 5_000 })
    await icons!.click()
    await railIs(true)
    await page.waitForFunction(() => new URLSearchParams(location.search).get("projects") === null, { timeout: 5_000 })
    assert.equal(await page.$eval('nav[aria-label="Projects"]', (nav) => nav.getAttribute("data-rail-style")), "icons", "in the style picked")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
    await set({ projectRail: current.projectRail, projectRailStyle: current.projectRailStyle })
  }
})

// THE CONSOLE'S GROUPING IS IN ITS ADDRESS TOO (maintainer 2026-12-08), always written, so a reload, Back and
// a link opened in another browser keep it; a plain `/console` opens on the last one picked in this browser.
test("the Console's grouping is in its address, and a plain /console opens on the last one picked", {
  skip: !baseUrl,
  timeout: 180_000,
}, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const browser = await launchHeadless()
  try {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })
    const group = () => page.evaluate(() => new URLSearchParams(location.search).get("group"))
    const chip = '[data-console-sidebar] [data-rail-view-chip="group"]'
    const pick = async (to: "status" | "project") => {
      await page.click(chip)
      await page.waitForSelector(`[data-rail-view-option="${to}"]`)
      await page.click(`[data-rail-view-option="${to}"]`)
      await page.waitForFunction((to) => new URLSearchParams(location.search).get("group") === to, { timeout: 5_000 }, to)
    }

    await page.goto(`${baseUrl}/console`, { waitUntil: "networkidle2" })
    await page.evaluate(() => localStorage.setItem("frizz:console-group", "project"))
    await page.goto(`${baseUrl}/console`, { waitUntil: "networkidle2" })
    await page.waitForSelector(chip, { timeout: 15_000 })
    await page.waitForFunction(() => new URLSearchParams(location.search).get("group") === "project", { timeout: 5_000 })

    // A thread first, so Back has an entry from before the pick.
    await page.waitForSelector("[data-sidebar-row-link]", { timeout: 15_000 })
    await page.evaluate(() => document.querySelector<HTMLElement>("[data-sidebar-row-link]")!.click())
    await page.waitForFunction(() => new URLSearchParams(location.search).get("thread") !== null, { timeout: 10_000 })
    await pick("status")
    const picked = await page.evaluate(() => location.pathname + location.search)
    assert.ok(picked.includes("thread="), "the thread stays open")
    await page.waitForSelector('[data-band-header="snoozed"]', { timeout: 5_000 })

    await page.reload({ waitUntil: "networkidle2" })
    await page.waitForSelector('[data-band-header="snoozed"]', { timeout: 15_000 })
    assert.equal(await group(), "status", "a reload keeps it")

    await page.goBack()
    await page.waitForFunction(() => new URLSearchParams(location.search).get("thread") === null, { timeout: 10_000 })
    await page.waitForFunction(() => document.querySelector('[data-band-header="snoozed"]') === null, { timeout: 5_000 })
    assert.equal(await group(), "project", "Back is the grouping that entry had")

    // A link opened in a browser that remembers the other grouping opens on the link's.
    const fresh = await browser.createBrowserContext()
    const other = await fresh.newPage()
    await other.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 })
    await other.goto(`${baseUrl}/console`, { waitUntil: "networkidle2" })
    await other.evaluate(() => localStorage.setItem("frizz:console-group", "project"))
    await other.goto(`${baseUrl}${picked}`, { waitUntil: "networkidle2" })
    await other.waitForSelector('[data-band-header="snoozed"]', { timeout: 15_000 })
    await fresh.close()

    // A plain /console opens on the last one picked here.
    await page.goto(`${baseUrl}/console`, { waitUntil: "networkidle2" })
    await page.waitForFunction(() => new URLSearchParams(location.search).get("group") === "status", { timeout: 10_000 })
    await pick("project")
    assert.deepEqual(errors, [], "no page errors")
  } finally {
    await browser.close()
  }
})
