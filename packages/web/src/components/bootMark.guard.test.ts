import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { PHONE_QUERY } from "../lib/breakpoints.ts"
import { BAR_PX, HEADER_PX } from "../lib/phoneHeader.ts"
import { CONSOLE_SCOPE } from "../lib/phoneScope.ts"
import { PHONE_ROWS_PREFIX } from "../lib/sidebarPresence.ts"
import { ASKS_LANDING, landsOnAsks, phoneTabMemory } from "../lib/phoneTabMemory.ts"
import { PHONE_BOARD_SKELETON_ROWS } from "./BoardSkeleton.tsx"
import { FRIZZ_MARK_PATH } from "./frizzMarkPath.ts"
import { SKELETON_TURNS } from "./ThreadSkeleton.tsx"

// THE BOOT MARK (index.html) is a copy of the phone's first placeholder, drawn before any script can import
// the real one: the phone's query, the places and the placeholders' shapes are spelled out there by hand.
// The placeholder that takes over stands in the same place, so a copy that drifts shows as the bones
// jumping on every phone load. This keeps the copy equal to the app's own.
const html = readFileSync(fileURLToPath(new URL("../../index.html", import.meta.url)), "utf8")
const mobileBoard = readFileSync(fileURLToPath(new URL("./MobileBoard.tsx", import.meta.url)), "utf8")
const routes = readFileSync(fileURLToPath(new URL("../routes.tsx", import.meta.url)), "utf8")

test("the boot mark asks the shell's own question for a phone, and draws no Frizz mark", () => {
  assert.ok(html.includes(`matchMedia("${PHONE_QUERY}")`), `index.html must ask matchMedia("${PHONE_QUERY}")`)
  // A board and a thread draw their own placeholders before the board, so the page carries no copy of the mark.
  assert.ok(!html.includes(FRIZZ_MARK_PATH), "index.html draws placeholders, not the Frizz mark")
})

// A BOARD'S ADDRESS draws the list's rows (BoardSkeleton.tsx PhoneBoardSkeleton) between the header and the
// bar, where MobileBoard's placeholder stands, and that placeholder takes over from them in place.
test("a board's boot placeholders are PhoneBoardSkeleton's rows, between MobileBoard's bars", () => {
  assert.ok(html.includes(`const rows = ${JSON.stringify(PHONE_BOARD_SKELETON_ROWS)}`), "index.html's rows are PHONE_BOARD_SKELETON_ROWS")
  // The header's and the bar's measures are read from lib/phoneHeader.ts, the board's own.
  assert.match(mobileBoard, /className="pointer-events-none fixed inset-x-0 overflow-hidden"\n\s*style=\{\{ top: inset \? `calc\(\$\{UNDER_HEADER\} \+ \$\{inset\}px\)` : UNDER_HEADER, bottom: `calc\(\$\{BAR_PX\}px \+ env\(safe-area-inset-bottom\)\)` \}\}\n\s*>\n\s*<PhoneBoardSkeleton rows=\{rows\} \/>/)
  assert.match(mobileBoard, /<BoardPlaceholder show=\{[^}]+\} rows=\{placeholderRows\} inset=\{rowsInset\} \/>/)
  assert.match(mobileBoard, /const listInset = questionsPage \? QUESTIONS_PAGE_HEADER_PX : queueSwitch \? QUEUE_SWITCH_PX : 0/)
  assert.match(mobileBoard, /const rowsInset = listInset \+ \(!questionsPage && \(tab === "queue" \|\| tab === "questions"\) \? SECTION_HEAD_PX : 0\)/)
  assert.ok(html.includes(`top: calc(" + (${HEADER_PX} + pageHeader) + "px + env(safe-area-inset-top)); bottom: calc(${BAR_PX}px + env(safe-area-inset-bottom))`))
  // What both leave room for above the rows: the head that opens the Queue, the Questions page's header with the
  // questions view switched off, and the Threads | Questions switch over the head with it on (MobileBoard
  // SECTION_HEAD_PX, QUESTIONS_PAGE_HEADER_PX, QUEUE_SWITCH_PX).
  const pageHeader = Number(mobileBoard.match(/const QUESTIONS_PAGE_HEADER_PX = (\d+)/)![1])
  const queueSwitch = Number(mobileBoard.match(/const QUEUE_SWITCH_PX = (\d+)/)![1])
  const head = Number(mobileBoard.match(/const SECTION_HEAD_PX = (\d+)/)![1])
  const on = { "frizz.prefs.v1": JSON.stringify({ questionsRow: true }) }
  const under = (px: number) => `calc(${HEADER_PX + px}px + env(safe-area-inset-top))`
  const onRunning = memoryStorage()
  onRunning.setItem("frizz.phoneTab.lastList", JSON.stringify([["last", "running"]]))
  assert.equal(bootTop("/project/acme/questions", {}), under(pageHeader), "off, the questions address draws its rows under the page's header")
  assert.equal(bootTop("/project/acme/questions", on), under(queueSwitch + head), "on, the view draws them under the switch and its head")
  assert.equal(bootTop("/project/acme", {}), under(head), "the Queue draws them under its head")
  assert.equal(bootTop("/project/acme", on), under(queueSwitch + head), "on, the Queue draws them under the switch and its head")
  assert.equal(bootTop("/project/acme", on, onRunning), under(0), "another list has no switch and no head")
  assert.equal(bootTop("/project/questions", {}), under(head), "a project named questions is a board")
  assert.equal(bootTop("/console/questions", {}), under(pageHeader))
})

// The boot script itself, run against a stub page: what it draws for the lengths the last board stored, on the
// list the board will open on.
type Entry = { key?: string; usr?: unknown } | null
function bootOn(pathname: string, stored: Record<string, string>, entry: Entry = null, session: Storage = memoryStorage()) {
  const { top: _top, ...drawn } = bootDraws(pathname, stored, entry, session)
  return drawn
}
/** Where the boot paint's rows start: `top` off its style. */
function bootTop(pathname: string, stored: Record<string, string>, session?: Storage): string | undefined {
  return bootDraws(pathname, stored, null, session).top
}
function bootDraws(pathname: string, stored: Record<string, string>, entry: Entry = null, session: Storage = memoryStorage()) {
  const start = html.indexOf("<script>", html.indexOf('<div id="frizz-boot-mark"')) + "<script>".length
  const script = html.slice(start, html.indexOf("</script>", start))
  const mark = { innerHTML: "", style: { cssText: "" }, dataset: {} as Record<string, string>, hidden: true, removed: false, remove() { this.removed = true } }
  const page = {
    document: { getElementById: () => mark, querySelector: () => ({}) },
    location: { pathname, search: "" },
    history: { state: entry },
    matchMedia: () => ({ matches: true }),
    localStorage: { getItem: (key: string) => stored[key] ?? null },
    sessionStorage: session,
    performance: { now: () => 0 },
    window: {},
  }
  new Function(...Object.keys(page), script)(...Object.values(page))
  return {
    rows: mark.innerHTML.split("padding: 11px 16px").length - 1,
    hairlines: mark.innerHTML.split("margin-left: 46px").length - 1,
    fades: mark.innerHTML.includes("mask-image"),
    kind: mark.dataset.kind,
    top: /top: (calc\([^;]*\));/.exec(mark.style.cssText)?.[1],
  }
}

function memoryStorage(): Storage {
  const items = new Map<string, string>()
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) } as Storage
}

test("a board's boot placeholders are as many as its list drew last time, read from the key the app writes", () => {
  const full = PHONE_BOARD_SKELETON_ROWS.length
  const queue = (scope: string) => `${PHONE_ROWS_PREFIX}${scope}:queue`
  assert.deepEqual(bootOn("/project/acme", {}), { rows: full, hairlines: full - 1, fades: true, kind: "board" }, "a list this browser has not drawn")
  assert.deepEqual(bootOn("/project/acme", { [queue("acme")]: "0" }), { rows: 0, hairlines: 0, fades: false, kind: "board" }, "an empty list draws no rows")
  assert.deepEqual(bootOn("/project/acme/status/x", {}).kind, undefined, "a status list draws nothing")
  assert.deepEqual(bootOn("/project/acme", { [queue("acme")]: "2" }), { rows: 2, hairlines: 1, fades: false, kind: "board" })
  assert.deepEqual(bootOn("/console", { [queue(CONSOLE_SCOPE)]: "3" }), { rows: 3, hairlines: 2, fades: false, kind: "board" }, "the Console's key is the phone's scope")
  assert.equal(bootOn("/project/acme", { [queue("other")]: "0" }).rows, full, "another board's length is not this one's")
  assert.equal(bootOn("/project/acme", { [`${PHONE_ROWS_PREFIX}acme:snoozed`]: "0" }).rows, full, "another list's length is not the Queue's")
})

// The list the boot paint reads is the one MobileBoard opens on, decided by lib/phoneTabMemory.ts itself over
// the same session storage: a copy that drifts draws one list's length over another.
test("the boot paint reads the length of the list the board opens on", () => {
  const lists = JSON.parse(mobileBoard.match(/const LISTS: readonly Tab\[\] = (\[[^\]]*\])/)![1]) as string[]
  assert.deepEqual(JSON.parse(html.match(/const lists = (\[[^\]]*\])/)![1]), lists, "index.html's lists are the tabs MobileBoard remembers")
  // Each list stores a different length, so the rows drawn name the list read.
  const stored = Object.fromEntries(lists.map((list, i) => [`${PHONE_ROWS_PREFIX}acme:${list}`, String(i + 1)]))
  const cases: [name: string, remembered: [entryKey: string, list: string][], entry: Entry][] = [
    ["nothing remembered", [], null],
    ["the entry's own list", [["k1", "running"]], { key: "k1" }],
    ["the entry's own list over an asks landing", [["k1", "running"]], { key: "k1", usr: ASKS_LANDING }],
    ["a row that showed asks lands on the Queue", [["k0", "done"]], { key: "k2", usr: ASKS_LANDING }],
    ["the last list this browser tab showed", [["k0", "snoozed"]], { key: "k3" }],
    ["the first entry of a page, keyed \"default\"", [["default", "done"], ["k0", "running"]], null],
  ]
  for (const [name, remembered, entry] of cases) {
    const session = memoryStorage()
    const writer = phoneTabMemory(lists, lists, () => session)
    for (const [key, list] of remembered) writer.remember(key, list)
    const opens = phoneTabMemory(lists, lists, () => session).initial(entry?.key ?? "default", landsOnAsks(entry?.usr) ? "queue" : null) ?? "queue"
    assert.equal(bootOn("/project/acme", stored, entry, session).rows, lists.indexOf(opens) + 1, `${name}: reads ${opens}`)
  }
  // The questions view's address opens its tab whatever was remembered (MobileBoard), and its length is its own.
  const session = memoryStorage()
  phoneTabMemory(lists, lists, () => session).remember("k1", "running")
  assert.equal(bootOn("/project/acme/questions", { ...stored, [`${PHONE_ROWS_PREFIX}acme:questions`]: "6" }, { key: "k1" }, session).rows, 6, "the questions address reads the questions list")
})

// A THREAD'S ADDRESS draws the thread's placeholders instead (ThreadSkeleton.tsx), and the first ThreadSkeleton
// to mount takes over from them in place, so a copy whose turns drift shows as the bones jumping on every load.
test("a thread's boot placeholders are ThreadSkeleton's turns, over the whole screen", () => {
  assert.ok(html.includes(`const turns = ${JSON.stringify(SKELETON_TURNS)}`), "index.html's turns are SKELETON_TURNS")
  assert.ok(html.includes(`mark.style.cssText = "position: fixed; inset: 0;`), "a thread's boot placeholders cover the screen")
  // MobileBoard's landing placeholder stands over the whole screen too, where the boot's did.
  assert.match(mobileBoard, /className=\{`fixed inset-0 \$\{Z_CHROME\} flex flex-col bg-panel pt-\[env\(safe-area-inset-top\)\]`\}>\n\s*<ThreadSkeleton phone\b/)
})

// WHAT EACH ADDRESS DRAWS. The boot script reads the address by hand, and only a placeholder's mount takes its
// bones off, so bones drawn over a page that has no placeholder hide it until the deadline: a linked page sat
// behind its thread's until 2027-01-01. A route added to the table has to say here what it draws.
test("every route draws its own surface's boot placeholder, or none", () => {
  const kinds: Record<string, "board" | "thread" | undefined> = {
    "questions": "board",
    "status/:status": undefined,
    "thread/:thread": "thread",
    "thread/:thread/full": "thread",
    "thread/:thread/page": undefined,
  }
  const table = routes.slice(routes.indexOf("const boardChildren = ["))
  const shapes = [...table.matchAll(/\bpath: ["`](?:\$\{PROJECT_PATH\})?\/?([^"`]*)["`]/g)].map((m) => m[1]!).filter((shape) => shape !== "" && shape !== "*")
  assert.deepEqual([...new Set(shapes)].sort(), Object.keys(kinds).sort(), "a route added or removed in routes.tsx is decided here")
  for (const [shape, kind] of Object.entries(kinds)) {
    const address = `/project/acme/${shape.replace(/:\w+/g, "x")}`
    assert.equal(bootOn(address, {}).kind, kind, address)
  }
  assert.equal(bootOn("/thread/x/page", {}).kind, undefined, "the launching project's linked page, unprefixed")
  assert.equal(bootOn("/project/acme/thread/page", {}).kind, "thread", "a thread named page is a thread")
})
