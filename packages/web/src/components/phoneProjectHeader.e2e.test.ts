import assert from "node:assert/strict"
import test from "node:test"

// THE PHONE BOARD'S HEADER NAMES THE PROJECT, AND ITS SHEET LEADS TO THE REPOSITORY (MobileBoard,
// MobileProjectActionsSheet). The header read the origin's owner/repo, so a project the Projects page listed
// as "my-app" opened under "acme/widgets", and nothing on a phone led to the repository itself. The header now
// wears the name its Projects row does, opens the Projects page, and every project's sheet (a long-press on
// its row there) leads with "Open on GitHub", the repository on a line of its own under it.
//
// Real server, three projects: one whose origin names a different repo than its folder, one with a repo
// name too long for the row, and one with no remote at all:
//   git init my-app && git -C my-app remote add origin https://github.com/acme/widgets.git
//   git init other-thing && git -C other-thing remote add origin https://github.com/a-rather-long-organization-name/a-repository-name-that-will-not-fit.git
//   git init plain
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs my-app> --also-project=<abs other-thing> --also-project=<abs plain>
//   FRIZZ_PHONE_PROJECT_HEADER_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
const baseUrl = process.env.FRIZZ_PHONE_PROJECT_HEADER_E2E_URL

test("the phone header names the project and opens the Projects page, whose sheets open each project's GitHub repository", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const projects = (await createRpcClient(`${baseUrl}/`).query("projectsList")) as { id: string; slug: string; name: string }[]
  const app = projects.find((p) => p.name === "my-app")
  const other = projects.find((p) => p.name === "other-thing")
  const plain = projects.find((p) => p.name === "plain")
  assert.ok(app && other && plain, `the stack lists my-app, other-thing and plain: ${JSON.stringify(projects)}`)
  const browser = await launchHeadless()
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.on("pageerror", (e) => errors.push(String(e)))
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await page.goto(`${baseUrl}/project/${app.slug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-board-title]")

    // The project's name, not its repository's, once the registry answers. (The title's square draws a
    // monogram, so the name is read off its own span.)
    await page.waitForFunction(() => document.querySelector("[data-mobile-board-title] .truncate")?.textContent === "my-app", { timeout: 10_000 })

    // A card names its repo once the server has opened the project. A real server opens every one a few
    // seconds after boot (tenant-prime.ts), and the adhoc stack leaves it to the first read, so a page can
    // hold a list read before they opened: opening them now, after this page read its list, is that case,
    // and the server has to say so (projects-changed.ts) for the other projects' sheets below to name theirs.
    await Promise.all(projects.filter((p) => p.id !== app.id).map((project) => createRpcClient(`${baseUrl}/`, project.id).query("board")))

    // The title opens the Projects page, where a long-press on a row opens that project's sheet.
    const longPress = async (slug: string, on = page) => {
      const row = `[data-mobile-project-row="${slug}"]`
      await on.waitForSelector(row, { visible: true })
      const box = (await (await on.$(row))!.boundingBox())!
      await on.touchscreen.touchStart(box.x + box.width / 2, box.y + box.height / 2)
      await new Promise((r) => setTimeout(r, 700))
      await on.touchscreen.touchEnd()
      await on.waitForSelector("[data-mobile-project-sheet] [data-mobile-project-rename]", { visible: true })
    }
    const closeSheet = async () => {
      await page.keyboard.press("Escape")
      await page.waitForFunction(() => !document.querySelector("[data-mobile-project-sheet]"), { timeout: 5_000 })
    }
    await page.click("[data-mobile-board-title]")
    await page.waitForSelector("[data-mobile-projects-page]")
    assert.equal(new URL(page.url()).pathname, "/")

    // The sheet's first row is the repository: a link to a new tab, the act on one line and the repo on the
    // next.
    const GITHUB = "[data-mobile-project-sheet] [data-mobile-project-github]"
    const readRow = () => page.$eval(GITHUB, (a) => {
      const repo = a.querySelector("[data-mobile-project-github-repo]")!
      return {
        href: a.getAttribute("href"),
        target: a.getAttribute("target"),
        lines: [a.textContent!.slice(0, a.textContent!.length - repo.textContent!.length), repo.textContent],
        first: a.parentElement!.firstElementChild === a,
        repoClipped: repo.scrollWidth > repo.clientWidth,
      }
    })
    await longPress(app.slug)
    await page.waitForSelector(GITHUB, { visible: true })
    assert.deepEqual(await readRow(), { href: "https://github.com/acme/widgets", target: "_blank", lines: ["Open on GitHub", "acme/widgets"], first: true, repoClipped: false })

    // Tapping it opens the repository in a tab of its own and closes the sheet behind it. The sheet slides
    // up, so the tap waits for the row to be what its own center hits.
    await page.waitForFunction((sel) => {
      const row = document.querySelector(sel)
      const r = row?.getBoundingClientRect()
      return !!r && r.height > 0 && !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(sel)
    }, { timeout: 5_000 }, "[data-mobile-project-sheet] [data-mobile-project-github]")
    const opened = new Promise<string>((resolve) => browser.once("targetcreated", (t) => resolve(t.url())))
    await page.click("[data-mobile-project-sheet] [data-mobile-project-github]")
    assert.match(await opened, /^https:\/\/github\.com\/acme\/widgets\/?$/u)
    await page.waitForFunction(() => !document.querySelector("[data-mobile-project-sheet]"), { timeout: 5_000 })
    assert.equal(new URL(page.url()).pathname, "/")

    // Another project's sheet offers ITS repository, and one too long for the row is cut on the repo's line,
    // never on "Open on GitHub".
    await longPress(other.slug)
    await page.waitForSelector(GITHUB, { visible: true, timeout: 5_000 })
    const longRepo = "a-rather-long-organization-name/a-repository-name-that-will-not-fit"
    assert.deepEqual(await readRow(), { href: `https://github.com/${longRepo}`, target: "_blank", lines: ["Open on GitHub", longRepo], first: true, repoClipped: true })
    await closeSheet()

    // A project with no github.com origin has no row. Its sheet is reached here from the keyboard: the
    // row's ⋯ is the door that is not a gesture (MobileProjectRows ProjectRow).
    const ACTIONS = `[data-mobile-project-actions="${plain.slug}"]`
    await page.focus(ACTIONS)
    await page.keyboard.press("Enter")
    await page.waitForSelector("[data-mobile-project-sheet] [data-mobile-project-rename]", { visible: true })
    assert.equal(await page.$(GITHUB), null)

    // THE BOARD JUST LEFT, ON A LIST OLDER THAN ITS OPENING. The announcement above goes to the streams open
    // when it is sent, and a tab switching to a project can attach to that project's stream after it went
    // out. Its sheet reads the board's own repo then: every list this page reads arrives without repos.
    const stale = await browser.newPage()
    stale.on("pageerror", (e) => errors.push(String(e)))
    await stale.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await stale.evaluateOnNewDocument(() => {
      const real = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        const response = await real(input, init)
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input)
        if (!/\/rpc\/projectsList\b/.test(url)) return response
        const body = (await response.clone().json()) as { result?: { githubRepo?: string }[] }
        for (const card of body.result ?? []) delete card.githubRepo
        return new Response(JSON.stringify(body), { status: response.status, headers: response.headers })
      }
    })
    await stale.goto(`${baseUrl}/project/${other.slug}`, { waitUntil: "networkidle2" })
    await stale.waitForFunction(() => document.querySelector("[data-mobile-board-title] .truncate")?.textContent === "other-thing", { timeout: 10_000 })
    await stale.click("[data-mobile-board-title]")
    await longPress(other.slug, stale)
    await stale.waitForSelector(GITHUB, { visible: true })
    assert.equal(await stale.$eval(GITHUB, (a) => a.getAttribute("href")), `https://github.com/${longRepo}`)
    await stale.close()

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
