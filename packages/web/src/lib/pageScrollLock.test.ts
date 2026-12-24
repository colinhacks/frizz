import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { documentScrollRange, isPageScrollLocked, pageHasScrollRange, pageScrollY, pinPageBody, pinPageRoot, shiftLockedPage, unpinPageRoot } from "./pageScrollLock.ts"

function withDom<T>(body: { style: { position?: string; top?: string } }, scrollY: number, fn: () => T): T {
  const globals = globalThis as typeof globalThis & { window?: Window; document?: Document }
  const previous = { window: globals.window, document: globals.document }
  try {
    globals.document = { body } as unknown as Document
    globals.window = { scrollY } as unknown as typeof window
    return fn()
  } finally {
    globals.window = previous.window
    globals.document = previous.document
  }
}

test("pageScrollY reads window.scrollY on an unlocked page", () => {
  withDom({ style: { position: "", top: "" } }, 940, () => {
    assert.equal(isPageScrollLocked(), false)
    assert.equal(pageScrollY(), 940)
  })
})

// The whole reason this module exists: App pins `body{position:fixed; top:-y}` while an overlay is
// open, and window.scrollY then reads 0 no matter how far the reader had scrolled. Measuring a landing
// off that 0 lands every scroll short by exactly y.
test("pageScrollY reads the lock's own offset while the page is pinned", () => {
  withDom({ style: { position: "fixed", top: "-1740px" } }, 0, () => {
    assert.equal(isPageScrollLocked(), true)
    assert.equal(pageScrollY(), 1740)
  })
})

// A lock applied at the very top writes `top: -0px`; -(-0) is 0, not NaN, and must not fall back.
test("pageScrollY handles a lock taken at the top of the page", () => {
  withDom({ style: { position: "fixed", top: "-0px" } }, 0, () => assert.equal(pageScrollY(), 0))
})

function withPage<T>(scrollY: number, scrollHeight: number, innerHeight: number, fn: () => T): T {
  const globals = globalThis as typeof globalThis & { window?: Window; document?: Document }
  const previous = { window: globals.window, document: globals.document }
  try {
    globals.document = { documentElement: { scrollHeight } } as unknown as Document
    globals.window = { scrollY, innerHeight } as unknown as typeof window
    return fn()
  } finally {
    globals.window = previous.window
    globals.document = previous.document
  }
}

// The one-thread pane is exactly one window tall, so a desktop board has nothing for App's lock to hold,
// and pinning its body anyway re-lays-out and re-layers the whole board under every sheet (App.tsx).
test("a page one window tall has no scroll range, so it takes no lock", () => {
  withPage(0, 900, 900, () => assert.equal(pageHasScrollRange(), false))
})

test("a page taller than the window, or already scrolled, has a range to lock", () => {
  withPage(0, 2400, 900, () => assert.equal(pageHasScrollRange(), true))
  withPage(300, 900, 900, () => assert.equal(pageHasScrollRange(), true))
})

// THE ROOT PIN (the phone's Settings sheet, lib/settingsSheetMotion): `#root` pinned to the viewport with
// its content lifted by a negative margin. While it is held it owns the page's offset, so the phone list's
// hold on its reader (lib/readerPin) and the view's kept place (lib/pageViewScroll) read and move it there.
function withRootDom<T>(opts: { scrollY: number; body?: { position?: string; top?: string }; rootStyle?: string | null }, fn: (dom: {
  root: { style: Record<string, string>; attr: string | null; scrollHeight: number }
  first: { style: { marginTop: string } }
  body: { style: { position?: string; top?: string } }
  html: { style: { minHeight: string }; scrollHeight: number; clientHeight: number }
  scrolledTo: number[]
  /** Puts the focus on an element that is a text field, or is not. */
  focus: (field: boolean) => void
}) => T): T {
  const globals = globalThis as typeof globalThis & { window?: Window; document?: Document }
  const previous = { window: globals.window, document: globals.document }
  const first = { style: { marginTop: "" } }
  const root = {
    style: {} as Record<string, string>,
    attr: opts.rootStyle ?? null,
    scrollHeight: 2400,
    querySelector: (selector: string) => (selector === ":scope > [data-page-root]" ? first : null),
    getAttribute: () => root.attr,
    setAttribute: (_: string, value: string) => { root.attr = value },
    removeAttribute: () => { root.attr = null },
  }
  const body = { style: { position: "", top: "", setProperty(name: "position" | "top", value: string) { this[name] = value }, ...opts.body } }
  // The root reads the window with Safari's toolbar full, and `innerHeight` (844, below) the one on screen.
  const html = { style: { minHeight: "" }, scrollHeight: 2400, clientHeight: 754 }
  const scrolledTo: number[] = []
  const listeners = new Set<() => void>()
  const doc = {
    body,
    documentElement: html,
    activeElement: null as { matches: () => boolean } | null,
    getElementById: (id: string) => (id === "root" ? root : null),
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }
  const focus = (field: boolean) => {
    doc.activeElement = { matches: () => field }
    for (const listener of listeners) listener()
  }
  try {
    globals.document = doc as unknown as Document
    globals.window = { scrollY: opts.scrollY, innerHeight: 844, scrollTo: (_x: number, y: number) => scrolledTo.push(y) } as unknown as typeof window
    return fn({ root, first, body, html, scrolledTo, focus })
  } finally {
    unpinPageRoot()
    globals.window = previous.window
    globals.document = previous.document
  }
}

test("pinning the root locks the page at its offset, and the lock reads and moves the root's", () => {
  withRootDom({ scrollY: 300 }, ({ root, first, scrolledTo }) => {
    assert.equal(pinPageRoot(), root)
    assert.equal(root.style.position, "fixed")
    assert.equal(first.style.marginTop, "-300px")
    // Whatever the window reads under the pin, the lock reads its own offset.
    ;(globalThis.window as { scrollY: number }).scrollY = 0
    assert.equal(isPageScrollLocked(), true)
    assert.equal(pageScrollY(), 300)
    assert.equal(pageHasScrollRange(), true, "App still takes its lock beneath the pin")
    // A row arrived above the reader: the pinned page moves with it, never past its top.
    shiftLockedPage(65)
    assert.equal(first.style.marginTop, "-365px")
    assert.equal(pageScrollY(), 365)
    shiftLockedPage(-1000)
    assert.equal(pageScrollY(), 0)
    shiftLockedPage(365)
    // Released with the reader's drift measured while still pinned: the window lands where the row went.
    unpinPageRoot(20)
    assert.deepEqual(scrolledTo, [385])
    assert.equal(root.attr, null, "the root's style attribute is put back as it was")
    assert.equal(first.style.marginTop, "")
    assert.equal(isPageScrollLocked(), false)
  })
})

// Opened over a thread drawer, the body lock already holds the page and the window reads 0. Seeding the
// pin off the window put the board behind Settings at its top.
test("a root pin over the body lock starts at the body's offset and hands its own back to it", () => {
  withRootDom({ scrollY: 0, body: { position: "fixed", top: "-300px" }, rootStyle: "color: red" }, ({ root, first, body, scrolledTo }) => {
    pinPageRoot()
    assert.equal(first.style.marginTop, "-300px")
    assert.equal(pageScrollY(), 300)
    assert.equal(pinPageRoot(), null, "one owner at a time")
    shiftLockedPage(-40)
    assert.equal(body.style.top, "-300px", "the root owns the offset while it is pinned")
    unpinPageRoot()
    assert.equal(body.style.top, "-260px", "and gives it to the lock still held beneath")
    assert.deepEqual(scrolledTo, [], "which the window cannot take while the body is pinned")
    assert.equal(root.attr, "color: red")
    assert.equal(pageScrollY(), 260)
  })
})

// A pin takes the page out of flow. Collapsed to one window with it, the document gave iOS Safari nothing to
// scroll, and its toolbar grew back and resized the window while the sheet that locked the page was rising.
test("the document keeps its height until the last pin is released", () => {
  withRootDom({ scrollY: 300 }, ({ html, body, scrolledTo }) => {
    pinPageRoot()
    assert.equal(html.style.minHeight, "2400px")
    const unpinBody = pinPageBody()
    assert.equal(body.style.top, "-300px")
    unpinPageRoot()
    assert.equal(html.style.minHeight, "2400px", "the body's pin still holds it")
    unpinBody(15)
    assert.equal(html.style.minHeight, "")
    assert.equal(body.style.position, "")
    assert.deepEqual(scrolledTo, [315])
  })
})

// With a field focused, iOS Safari scrolls a page that can scroll to center it over the keyboard, and leaves the
// fixed layer that far off the screen: search opened over a scrolled list had its field above the top.
//
// It comes down to the window ON SCREEN. Any shorter, and with the toolbar shrunken over a scrolled list Safari ends
// every fixed layer where the document ends: a phone's attach tray stood 90px above the bottom of the screen.
test("the document comes down to the window on screen once a text field has the focus, and keeps the page's place", () => {
  withRootDom({ scrollY: 300 }, ({ html, scrolledTo, focus }) => {
    const unpin = pinPageBody()
    focus(false)
    assert.equal(html.style.minHeight, "2400px", "a button's focus brings no keyboard")
    assert.equal(documentScrollRange(), 2400 - 754)
    // The keyboard and the toolbar move the window afterwards; the page keeps the one it was pinned under.
    ;(globalThis.window as { innerHeight: number }).innerHeight = 500
    focus(true)
    assert.equal(html.style.minHeight, "max(100%, 844px)")
    html.scrollHeight = 844
    assert.equal(documentScrollRange(), 0, "nothing on screen is left to scroll, whatever the root's own height reads")
    unpin(0)
    assert.equal(html.style.minHeight, "")
    assert.deepEqual(scrolledTo, [300])
    // Focused before the page is locked, as a layer that opens on its field does.
    ;(globalThis.window as { innerHeight: number }).innerHeight = 844
    const again = pinPageBody()
    assert.equal(html.style.minHeight, "max(100%, 844px)")
    again(0)
    assert.equal(html.style.minHeight, "")
    assert.equal(documentScrollRange(), 844 - 754, "and an unlocked page is read off the document again")
  })
})

test("a page that replaced the one under the lock starts at its top, not where the locked one stood", () => {
  withRootDom({ scrollY: 300 }, ({ scrolledTo }) => {
    pinPageBody()(null)
    assert.deepEqual(scrolledTo, [0])
  })
})

/** Whether this source pins the body: a direct write to its place, or a fixed position in code that takes its style. */
function pinsBody(source: string): boolean {
  if (/\bbody\.style\.(position|top)\s*=[^=]/.test(source)) return true
  return /\bbody\.style\b|\bstyle\b[^;\n]*=\s*document\.body\b/.test(source) && /(\bposition["']?\s*:|setProperty\(\s*["']position["']\s*,)\s*["']fixed["']/.test(source)
}

// Two components each carried the phone's pin by hand, so a fix to one left the other as it was.
test("the page's body is pinned here and nowhere else", () => {
  const src = fileURLToPath(new URL("../", import.meta.url))
  const pins = globSync("**/*.{ts,tsx}", { cwd: src })
    .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx$/.test(file))
    .filter((file) => pinsBody(readFileSync(`${src}/${file}`, "utf8")))
  assert.deepEqual(pins.map((file) => file.split("\\").join("/")), ["lib/pageScrollLock.ts"])
  assert.ok(pinsBody(pinPageBody.toString()), "a copy of the helper in another file is caught")
})
