import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { DRAFT_STORAGE_KEY, draftKey } from "../lib/drafts.ts"

// STARTING A NEW THREAD FROM THE PHONE'S PROJECTS PAGE (`/`, ProjectGrid MobileProjectList):
//
//   · The floating + button sits in the bottom-right corner on the Projects page (no bottom bar) and hides
//     while the inline Add-a-project folder browser is open, then returns when it closes.
//   · Tapping + opens the full-screen new-thread page with the project picker in its header listing EVERY
//     non-stale project — including an unprimed tenant whose board has never been opened yet — keeps the
//     prompt focused while switching projects, preserves typed text across switches, and renders no GitHub
//     "Issue or PR" button.
//   · Starting a thread in an unprimed tenant dispatches to that tenant (not the launching project), returns
//     immediately to the Projects page without auto-opening the thread, and tapping the "Thread started" toast
//     opens `/project/<slug>?thread=<thread>` with the dispatched prompt shown immediately; ← returns cleanly
//     to the Projects page.
//   · Starting a thread in the warm project the phone just came from also stays on the Projects page until the
//     toast is tapped, opens cleanly without flashing MissingThread, and ← returns to the Projects page.
//   · Long-pressing + opens PhoneNewThreadSheet; picking a picture uploads it to the picked project and
//     attaches it in the new-thread page.
//   · Back closes the new-thread page without leaving the Projects page.
//
// Real server, two projects (launcher + unprimed tenant) + built-in Home, scripted claude binary:
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<dirA> --also-project=<dirB> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_PHONE_PROJECTS_NEW_THREAD_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
const baseUrl = process.env.FRIZZ_PHONE_PROJECTS_NEW_THREAD_E2E_URL?.replace(/\/$/, "")
const shotPath = process.env.FRIZZ_PHONE_PROJECTS_NEW_THREAD_SHOT

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAF0lEQVR42mNk+M/wn4EIwDiqEF3hKAUAxvcH/eKt6jkAAAAASUVORK5CYII="
const PICK_KEY = draftKey.dispatchProject()
const storedDraft = (storageKey: string, key: string) => JSON.parse(localStorage.getItem(storageKey) ?? "{}").entries?.[key]?.value

test("the phone's Projects page starts a thread in any project without clicking into All projects", { skip: !baseUrl, timeout: 180_000 }, async () => {
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const projects = (await createRpcClient(`${baseUrl}/`).query("projectsList")) as { id: string; slug: string; name: string; builtin?: string; stale: boolean }[]
  const openProjects = projects.filter((p) => !p.stale)
  assert.ok(openProjects.length >= 3, `expected Home + 2 projects, got ${openProjects.map((p) => p.slug).join(", ")}`)
  const nonBuiltin = openProjects.filter((p) => !p.builtin)
  assert.ok(nonBuiltin.length >= 2, `expected 2 user projects, got ${nonBuiltin.map((p) => p.slug).join(", ")}`)

  // Identify which user project is the launching one (already opened) and which is the unprimed tenant.
  const initialCounts = (await createRpcClient(`${baseUrl}/`).query("projectsRailCounts")) as Record<string, unknown>
  const tenant = nonBuiltin.find((p) => !(p.id in initialCounts)) ?? nonBuiltin[0]!
  const launcher = nonBuiltin.find((p) => p.id !== tenant.id)!

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frizz-projects-new-thread-"))
  const png = path.join(dir, "clip.png")
  fs.writeFileSync(png, Buffer.from(PNG, "base64"))

  const browser = await launchHeadless({ protocolTimeout: 30_000 })
  const errors: string[] = []
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(20_000)
    page.on("pageerror", (error) => errors.push(String(error)))
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })

    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const tap = async (selector: string) => {
      const box = (await (await page.waitForSelector(selector))!.boundingBox())!
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    }
    const pageArrived = () => page.waitForFunction(() => {
      const prompt = document.querySelector("[data-phone-new-thread] textarea")
      const dialog = prompt?.closest("[role=dialog]")
      return document.activeElement === prompt && dialog?.getBoundingClientRect().top === 0 && dialog.getAnimations({ subtree: false }).length === 0
    })

    // Open the launching project's board first, then tap ‹ to reach the Projects page with its history state
    // (the ordinary mobile flow).
    await page.goto(`${baseUrl}/project/${launcher.slug}`, { waitUntil: "networkidle2" })
    await page.waitForSelector("[data-mobile-projects]")
    await tap("[data-mobile-projects]")
    await page.waitForSelector("[data-mobile-projects-page] [data-mobile-new-thread]")
    assert.equal(new URL(page.url()).pathname, "/")

    // The + hides while the inline folder browser is open and comes back when closed.
    await tap("[data-mobile-add-project]")
    await page.waitForSelector("[data-inline-folder-browser]")
    await page.waitForFunction(() => !document.querySelector("[data-mobile-new-thread]"))
    await tap("[data-mobile-add-project]")
    await page.waitForFunction(() => !document.querySelector("[data-inline-folder-browser]"))
    await page.waitForSelector("[data-mobile-projects-page] [data-mobile-new-thread]")

    // Tap + → full-screen new-thread page with project picker listing EVERY non-stale project (including
    // the unprimed tenant!), textarea focused, and no GitHub trigger.
    await tap("[data-mobile-new-thread]")
    await pageArrived()
    assert.equal(await page.$("[data-phone-github-trigger]"), null, "no GitHub trigger on Projects page")
    assert.equal(await page.$eval("[data-phone-new-thread-title]", (el) => el.tagName), "BUTTON")

    // Type text first, then open the project picker and pick the unprimed tenant: text and focus stay put.
    const tenantPrompt = "[script ending=done paras=1] Tenant task from Projects page"
    await page.keyboard.type(tenantPrompt)
    await tap("[data-phone-new-thread-title]")
    await page.waitForSelector("[data-phone-project-list]")
    const listedSlugs = await page.$$eval("[data-phone-project-list] [data-console-project-option]", (els) => els.map((el) => el.getAttribute("data-console-project-option")))
    assert.deepEqual(listedSlugs, openProjects.map((p) => p.slug), "lists every non-stale project including the unprimed tenant")
    if (shotPath) await page.screenshot({ path: shotPath })

    await tap(`[data-phone-project-list] [data-console-project-option="${tenant.slug}"]`)
    await page.waitForFunction(() => !document.querySelector("[data-phone-project-list]"))
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "TEXTAREA", "picking a project keeps the prompt focused")
    assert.equal(await page.$eval("[data-phone-new-thread] textarea", (el) => (el as HTMLTextAreaElement).value), tenantPrompt, "switching projects preserves the draft")
    assert.equal(await page.evaluate(storedDraft, DRAFT_STORAGE_KEY, PICK_KEY), tenant.slug, "picked project is remembered")

    // Back closes the new-thread page and stays on the Projects page (draft still kept).
    await page.evaluate(() => history.back())
    await page.waitForFunction(() => !document.querySelector("[data-phone-new-thread]"))
    assert.equal(new URL(page.url()).pathname, "/")
    assert.ok(await page.$("[data-mobile-projects-page]"))

    // Reopen +: draft and picked project are both still there. Tap Start to dispatch to the unprimed tenant.
    await tap("[data-mobile-new-thread]")
    await pageArrived()
    assert.equal(await page.$eval("[data-phone-new-thread-title] .truncate", (el) => el.textContent), tenant.name)
    assert.equal(await page.$eval("[data-phone-new-thread] textarea", (el) => (el as HTMLTextAreaElement).value), tenantPrompt)
    await page.waitForSelector("[data-phone-start]:not(:disabled)")
    await tap("[data-phone-start]")

    // Returns immediately to the Projects page without auto-opening the thread; the toast opens it on tap.
    await page.waitForFunction(() => !document.querySelector("[data-phone-new-thread]"))
    await page.waitForSelector("[data-toast-link]", { timeout: 30_000 })
    assert.equal(new URL(page.url()).pathname, "/", "stayed on the Projects page instead of auto-opening the thread")
    assert.ok(await page.$("[data-mobile-projects-page]"))
    // Tap the toast pill to jump straight to `/project/<tenant>?thread=<slug>` with the prompt visible.
    const toastBox1 = await page.$eval("[data-toast]", (el) => { const r = el.getBoundingClientRect(); return { x: r.x + 24, y: r.y + r.height / 2 } })
    await page.touchscreen.tap(toastBox1.x, toastBox1.y)
    await page.waitForFunction((slug) => location.pathname === `/project/${slug}` && Boolean(new URLSearchParams(location.search).get("thread")), { timeout: 15_000 }, tenant.slug)
    await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
    await page.waitForFunction(() => document.body.textContent?.includes("Tenant task from Projects page"), { timeout: 15_000 })
    // Verify the thread landed on the tenant and NOT on the launcher.
    const tenantBoard = (await createRpcClient(`${baseUrl}/`, tenant.id).query("board")) as { threads: { id: string }[] }
    const launcherBoard = (await createRpcClient(`${baseUrl}/`, launcher.id).query("board")) as { threads: { id: string }[] }
    assert.equal(tenantBoard.threads.length, 1, "thread landed on the picked tenant")
    assert.equal(launcherBoard.threads.length, 0, "launching project stayed empty")

    // Tapping ← on the thread returns cleanly to the Projects page (skipping the stale new-thread layer entry).
    await page.waitForFunction(() => !document.querySelector("[data-mobile-thread-back]")?.closest("[role='dialog']")?.getAnimations().some((a) => a.playState === "running"))
    await tap("[data-mobile-thread-back]")
    await page.waitForSelector("[data-mobile-projects-page] [data-mobile-new-thread]")
    assert.equal(new URL(page.url()).pathname, "/")

    // Now start a thread in the warm project (`tenant`, whose board is still held in store.board):
    // returns to `/`, and tapping the toast opens `/project/<tenant>?thread=<slug>` with no MissingThread flash.
    await tap("[data-mobile-new-thread]")
    await pageArrived()
    await page.keyboard.type("[script ending=done paras=1] Second warm-board task")
    await page.waitForSelector("[data-phone-start]:not(:disabled)")
    await tap("[data-phone-start]")
    await page.waitForFunction(() => !document.querySelector("[data-phone-new-thread]"))
    await page.waitForSelector("[data-toast-link]", { timeout: 30_000 })
    assert.equal(new URL(page.url()).pathname, "/", "stayed on the Projects page for warm project too")
    const toastBox2 = await page.$eval("[data-toast]", (el) => { const r = el.getBoundingClientRect(); return { x: r.x + 24, y: r.y + r.height / 2 } })
    await page.touchscreen.tap(toastBox2.x, toastBox2.y)
    await page.waitForFunction((slug) => location.pathname === `/project/${slug}` && Boolean(new URLSearchParams(location.search).get("thread")), { timeout: 15_000 }, tenant.slug)
    await page.waitForSelector("[data-mobile-thread-back]", { visible: true })
    await page.waitForFunction(() => document.body.textContent?.includes("Second warm-board task"), { timeout: 15_000 })
    await page.waitForFunction(() => !document.querySelector("[data-mobile-thread-back]")?.closest("[role='dialog']")?.getAnimations().some((a) => a.playState === "running"))
    await tap("[data-mobile-thread-back]")
    await page.waitForSelector("[data-mobile-projects-page] [data-mobile-new-thread]")
    assert.equal(new URL(page.url()).pathname, "/")

    // Long-press + opens PhoneNewThreadSheet and uploads the picked picture to the selected project.
    const plus = await page.$eval("[data-mobile-new-thread]", (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
    await page.touchscreen.touchStart(plus.x, plus.y)
    await wait(600)
    await page.touchscreen.touchEnd()
    await page.waitForSelector("[data-new-thread-sheet]")
    await wait(400)
    const uploadUrls: string[] = []
    page.on("request", (req) => { if (req.url().includes("/attach")) uploadUrls.push(new URL(req.url()).pathname) })
    {
      const [chooser] = await Promise.all([page.waitForFileChooser(), tap("[data-new-thread-sheet-row=files]")])
      await chooser.accept([png])
    }
    await pageArrived()
    await page.waitForFunction(() => !document.querySelector("[data-new-thread-sheet]"))
    await page.waitForSelector("[data-phone-new-thread] [title] img", { timeout: 15_000 })
    assert.deepEqual(uploadUrls, [`/_frizz/${tenant.slug}/attach`], "attachment uploaded to the picked project, not the launching one")
    // Clear the uploaded attachment out of the shared @console draft so the stack is left clean.
    await page.$$eval("[data-phone-new-thread] button[aria-label^='Remove ']", (buttons) => buttons.forEach((b) => (b as HTMLButtonElement).click()))
    await page.waitForFunction(() => !document.querySelector("[data-phone-new-thread] [title] img"))
    await tap("[data-phone-new-thread-close]")
    await page.waitForFunction(() => !document.querySelector("[data-phone-new-thread]"))

    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
