import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"

// A LINKED PAGE THAT READS ITS STORAGE BEFORE IT DRAWS, everywhere a link opens one (server page-sandbox.ts): the
// plain tab, a phone, and Frizz's own frame. Each serves it in a sandbox where a browser refuses storage by
// throwing, so until 2026-12-22 such a page was white with nothing to say why, and drew over `file://`.
//
// AND ONE THAT LOADS ITSELF AGAIN. To a browser that is another site asking (server page-key.ts), so until 2026-12-31
// a page's own "Start over" landed on "Can't open this link" in a tab, and left the frame blank.
//
//   nub scripts/adhoc-stack.mjs --port=<port> --project=<a throwaway git repo> --claude-bin=$PWD/scripts/scripted-claude.mjs
//   FRIZZ_LINKED_PAGE_E2E_URL=http://127.0.0.1:<port> nub run test <this file>
//
// AND THE PICTURE ON ITS TAB: its own, or its project's where it has none, both ways a page opens.
//
// It gives the project an icon, sets Settings.interactivePages off for the tab and on for the frame, and puts it back.
const baseUrl = process.env.FRIZZ_LINKED_PAGE_E2E_URL

type Page = import("puppeteer").Page

const pageHtml = (padding = "") => `<!doctype html>
<html lang="en"><head><title>Picks</title></head><body>${padding}<div id="root"></div><button onclick="this.remove(); location.reload()">Start over</button>
<script>
const seen = Number(localStorage.getItem("seen") ?? 0) + 1
localStorage.seen = seen
sessionStorage.setItem("tab", document.cookie || "no cookie")
document.getElementById("root").textContent = "drawn " + localStorage.getItem("seen") + ", " + sessionStorage.tab + ", " + document.compatMode + ", " + self.origin
setTimeout(() => { late() })
</script></body></html>`
const DRAWN = "drawn 1, no cookie, CSS1Compat, null"

test("a linked page that reads its storage draws in a tab, on a phone and in the comments frame", { skip: !baseUrl, timeout: 180_000 }, async () => {
  const { createRpcClient } = await import("../../../../scripts/lib/rpc-client.mjs")
  const { launchHeadless } = await import("../../../../scripts/lib/headless-browser.mjs")
  const api = createRpcClient(`${baseUrl}/`)
  await api.waitForHealth()
  type Board = { projectSlug: string; projectDir: string; threads: { id: string; runtime: string }[] }
  const { projectDir, projectSlug } = await api.query("board") as Board
  const dir = join(projectDir, `linked-page-${process.pid}`)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, "picks.html")
  writeFileSync(file, pageHtml())
  // Past what the server reads whole to compress, so it is streamed.
  const large = join(dir, "large.html")
  writeFileSync(large, pageHtml(`<!--${"x".repeat(9 * 1024 * 1024)}-->`))
  // The icon of a page that names none is its project's, and one that names its own keeps it.
  const dot = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="${fill}"/></svg>`
  const dataUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`
  const svg = dot("teal")
  const projectIcon = dataUri(svg)
  const { id } = (await api.query("projectsList") as { id: string; slug: string }[]).find((project) => project.slug === projectSlug)!
  await api.mutate("projectIconSet", { id, name: "icon.svg", data: Buffer.from(svg).toString("base64") })
  // One for each theme, the light one last, then an address the sandbox never loads. The browser here is dark.
  const [darkIcon, lightIcon] = [dataUri(dot("white")), dataUri(dot("black"))]
  const own = join(dir, "own-icon.html")
  writeFileSync(own, pageHtml().replace("</head>", `<link rel="shortcut icon" media="(prefers-color-scheme: dark)" href="${darkIcon}"><link rel="icon" media="(prefers-color-scheme: light)" href="${lightIcon}"><link rel="icon" href="/favicon.ico"></head>`))
  const icons = (page: Pick<Page, "$$eval">) => page.$$eval('link[rel~="icon"]', (links) => [...new Set(links.map((link) => (link as HTMLLinkElement).href))])
  const turns = join(dir, "turns.json")
  writeFileSync(turns, JSON.stringify({ think: 100, turns: [{ text: `The picks are ready: [the picks page](file://${file}).` }] }))
  const { slug } = await api.mutate("dispatch", { prompt: `[script file=${turns}] Mock up the picks`, backend: "claude", model: "haiku", effort: "low" }) as { slug: string }
  for (let i = 0; (await api.query("board") as Board).threads.find((t) => t.id === slug)?.runtime !== "turn-idle"; i++) {
    assert.ok(i < 160, "the scripted thread came to rest")
    await new Promise((r) => setTimeout(r, 250))
  }

  const settings = await api.query("settingsGet") as object
  const browser = await launchHeadless()
  try {
    const errors: string[] = []
    // The page's last line throws, once it has drawn, and the browser has to name that line as the file has it. Heard
    // only on a page opened here: a tab the link opened has thrown before anything can listen.
    const line = pageHtml().split("\n").findIndex((l) => l.includes("late()")) + 1
    const watch = (page: Page) => page.on("pageerror", (e) => errors.push(`${(e as Error).message} at ${/:(\d+):\d+/.exec((e as Error).stack ?? "")?.[1]}`))
    const root = (page: Pick<Page, "waitForFunction" | "$eval">) =>
      page.waitForFunction(() => document.querySelector("#root")?.textContent, { timeout: 15_000 }).then(() => page.$eval("#root", (el) => el.textContent), () => "nothing drawn")

    // THE LINK, clicked in the thread, at a desktop's width and a phone's.
    await api.mutate("settingsSet", { ...settings, interactivePages: false })
    for (const viewport of [{ width: 1400, height: 900 }, { width: 390, height: 844, isMobile: true, hasTouch: true }]) {
      const thread = await browser.newPage()
      await thread.setViewport(viewport)
      await thread.goto(`${baseUrl}/project/${projectSlug}/thread/${slug}`, { waitUntil: "networkidle2" })
      const link = await thread.waitForSelector(`a[href*="picks.html"]`, { visible: true, timeout: 30_000 })
      const opened = browser.waitForTarget((t) => t.type() === "page" && t.url().includes("/local-file"), { timeout: 15_000 })
      await link!.click()
      const tab = (await (await opened).page())!
      await tab.setViewport(viewport)
      assert.equal(await root(tab), DRAWN, `${viewport.width}px`)
      for (const [how, reload] of [["its own button", () => tab.click("button")], ["the browser's reload", () => tab.reload()]] as const) {
        await Promise.all([tab.waitForNavigation(), reload()])
        assert.equal(await root(tab), DRAWN, `reloaded by ${how} at ${viewport.width}px`)
      }
      await tab.close()
      await thread.close()
    }

    const streamed = await browser.newPage()
    watch(streamed)
    await streamed.goto(`${baseUrl}/_frizz/local-file?path=${encodeURIComponent(large)}`)
    assert.equal(await root(streamed), DRAWN, "a page too large to read whole")
    assert.deepEqual(await icons(streamed), [projectIcon], "its project's icon on its tab")
    await streamed.goto(`${baseUrl}/_frizz/local-file?path=${encodeURIComponent(own)}`)
    assert.deepEqual(await icons(streamed), [darkIcon, lightIcon, `${new URL(baseUrl!).origin}/favicon.ico`], "a page that names icons gets no other")

    // FRIZZ'S OWN FRAME, once pages are interactive.
    await api.mutate("settingsSet", { ...settings, interactivePages: true })
    const framed = await browser.newPage()
    watch(framed)
    await framed.goto(`${baseUrl}/project/${projectSlug}/thread/${slug}/page?path=${encodeURIComponent(file)}#first`, { waitUntil: "networkidle2" })
    const frame = async () => (await (await framed.waitForSelector("[data-page-feedback] iframe:not(.invisible)", { timeout: 15_000 }))!.contentFrame())!
    assert.equal(await root(await frame()), DRAWN, "in the comments frame")
    assert.deepEqual(await icons(framed), [projectIcon], "the tab around the frame")
    const framedOwn = await browser.newPage()
    await framedOwn.goto(`${baseUrl}/project/${projectSlug}/thread/${slug}/page?path=${encodeURIComponent(own)}`, { waitUntil: "networkidle2" })
    await framedOwn.waitForSelector("[data-page-feedback] iframe:not(.invisible)", { timeout: 15_000 })
    assert.deepEqual(await icons(framedOwn), [darkIcon])
    await framedOwn.close()
    await framed.bringToFront()
    // Twice, so the frame that took the first one's place can be left as well.
    for (const time of ["once", "again"]) {
      const old = await framed.$("[data-page-feedback] iframe")
      await (await frame()).evaluate((to) => { location.hash = to }, time)
      await (await frame()).click("button")
      await framed.waitForFunction((was) => !was!.isConnected, { timeout: 15_000 }, old)
      assert.equal(await root(await frame()), DRAWN, `reloaded ${time} in the comments frame`)
      assert.equal(await (await frame()).evaluate(() => location.hash), `#${time}`, "where it was in itself")
    }
    // A screen reached with no "hashchange", and then the worker rewrites the file.
    const read = await framed.$("[data-page-feedback] iframe")
    await (await frame()).evaluate(async () => {
      history.replaceState(null, "", "#edited")
      document.body.append("Another screen")
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 100)))
    })
    writeFileSync(file, `${pageHtml()}<!-- rewritten -->`)
    await framed.waitForFunction((was) => !was!.isConnected, { timeout: 30_000 }, read)
    assert.equal(await (await frame()).evaluate(() => location.hash), "#edited", "where it was, once its file is rewritten")
    assert.equal(await framed.$$eval("[data-page-feedback] iframe", (all) => all.length), 1)
    assert.deepEqual(errors, Array(6).fill(`late is not defined at ${line}`))
  } finally {
    await api.mutate("settingsSet", settings)
    await browser.close()
  }
})
