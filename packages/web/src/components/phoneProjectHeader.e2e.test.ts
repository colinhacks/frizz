import assert from "node:assert/strict"
import test from "node:test"

// THE PHONE BOARD'S HEADER NAMES THE PROJECT, AND ITS SHEET LEADS TO THE REPOSITORY (MobileBoard,
// MobileProjectActionsSheet). The header read the origin's owner/repo, so a project the Projects tab listed
// as "my-app" opened under "acme/widgets", and nothing on a phone led to the repository itself. The header now
// wears the name its Projects row does, and the sheet its title opens carries the desktop dropdown's
// "Open owner/repo on GitHub". A long-press on another project's row offers no repository: a project card
// carries no remote, only the board in view does.
//
// Real server, two projects, the launching one a repo whose origin names a different repo than its folder:
//   git init my-app && git -C my-app remote add origin https://github.com/acme/widgets.git
//   git init other-thing
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<abs my-app> --also-project=<abs other-thing>
//   FRIZZ_PHONE_PROJECT_HEADER_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
const baseUrl = process.env.FRIZZ_PHONE_PROJECT_HEADER_E2E_URL

test("the phone header names the project, and its sheet opens the project's GitHub repository", { skip: !baseUrl, timeout: 120_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const projects = (await createRpcClient(`${baseUrl}/`).query("projectsList")) as { slug: string; name: string }[]
  const app = projects.find((p) => p.name === "my-app")
  const other = projects.find((p) => p.name === "other-thing")
  assert.ok(app && other, `the stack lists my-app and other-thing: ${JSON.stringify(projects)}`)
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
    await page.waitForFunction(() => document.querySelector("[data-mobile-board-title] > .truncate")?.textContent === "my-app", { timeout: 10_000 })

    // The title opens the sheet, whose first row is the repository: a link to a new tab.
    await page.click("[data-mobile-board-title]")
    await page.waitForSelector("[data-mobile-project-sheet] [data-mobile-project-github]", { visible: true })
    const row = await page.$eval("[data-mobile-project-sheet] [data-mobile-project-github]", (a) => ({
      href: a.getAttribute("href"),
      target: a.getAttribute("target"),
      text: a.textContent,
      first: a.parentElement!.firstElementChild === a,
    }))
    assert.deepEqual(row, { href: "https://github.com/acme/widgets", target: "_blank", text: "Open acme/widgets on GitHub", first: true })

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
    assert.equal(new URL(page.url()).pathname, `/project/${app.slug}`)

    // Another project's sheet, from a long-press on its row, has no repository to offer.
    await page.click('[data-mobile-tab="projects"]')
    const otherRow = `[data-mobile-project-row="${other.slug}"]`
    await page.waitForSelector(otherRow, { visible: true })
    const box = (await (await page.$(otherRow))!.boundingBox())!
    await page.touchscreen.touchStart(box.x + box.width / 2, box.y + box.height / 2)
    await new Promise((r) => setTimeout(r, 700))
    await page.touchscreen.touchEnd()
    await page.waitForSelector("[data-mobile-project-sheet] [data-mobile-project-rename]", { visible: true })
    assert.equal(await page.$("[data-mobile-project-sheet] [data-mobile-project-github]"), null)

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
})
