import assert from "node:assert/strict"
import { afterEach, beforeEach, test } from "node:test"
import { adoptNotifications, notificationsHoldTab, raiseNotification, type NotificationTarget } from "./notifications.ts"
import { navigate } from "./navigation.ts"

// Several documents and tabs over one browser's storage: `document()` is a new page of the tab named, with
// that tab's sessionStorage, and `screen` is what the browser has up, by tag. The stand-in replaces a
// notification the way Chrome does: the new one takes the tag and the old one is told it closed.

class MemoryStorage {
  items = new Map<string, string>()
  getItem(key: string) { return this.items.get(key) ?? null }
  setItem(key: string, value: string) { this.items.set(key, value) }
  removeItem(key: string) { this.items.delete(key) }
}
class FakeNotification {
  static permission = "granted"
  onclick: (() => void) | null = null
  onclose: (() => void) | null = null
  readonly title: string
  readonly tag: string
  constructor(title: string, options: { tag: string }) {
    this.title = title
    this.tag = options.tag
    const replaced = screen.get(this.tag)
    screen.set(this.tag, this)
    raised++
    if (replaced) closing.push(() => replaced.onclose?.())
  }
  close() { if (screen.get(this.tag) === this) screen.delete(this.tag) }
}

let screen: Map<string, FakeNotification>
let closing: (() => void)[]
let raised = 0
let tabs: Map<string, MemoryStorage>
const saved = new Map<string, PropertyDescriptor | undefined>()
const install = (key: string, value: unknown) => {
  if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
}
/** Go on as a page of `tab`. Chrome's close events for what was replaced arrive in between. */
function document(tab: string): void {
  for (const close of closing.splice(0)) close()
  if (!tabs.has(tab)) tabs.set(tab, new MemoryStorage())
  install("sessionStorage", tabs.get(tab))
}

beforeEach(() => {
  screen = new Map()
  closing = []
  raised = 0
  tabs = new Map()
  install("Notification", FakeNotification)
  install("localStorage", new MemoryStorage())
  install("window", { focus() {} })
  install("navigator", { userAgentData: {} })
  install("location", { reload() {}, replace() {}, assign() {} })
  document("one")
})
afterEach(() => {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
  saved.clear()
})

const nobody = () => assert.fail("a click went to a page that is gone")
const thread = (slug: string): NotificationTarget => ({ project: "acme", slug })

test("a click still opens its thread after the tab that raised it has parked and come back", () => {
  raiseNotification({ title: "Auth is done" }, thread("fix-auth"), nobody)
  raiseNotification({ title: "Docs are done" }, thread("docs"), nobody)
  navigate("/parked.html", { replace: true, reason: "test" })
  document("one")
  adoptNotifications(nobody)
  navigate(null, { reason: "test" })
  document("one")
  const opened: NotificationTarget[] = []
  adoptNotifications((target) => opened.push(target))
  assert.deepEqual([...screen.keys()].sort(), ["/project/acme/docs", "/project/acme/fix-auth"], "one of each on screen, however many documents took it over")

  screen.get("/project/acme/fix-auth")!.onclick!()
  assert.deepEqual(opened, [thread("fix-auth")])
  assert.deepEqual([...screen.keys()], ["/project/acme/docs"], "the clicked one is gone")

  // Clicked and gone means gone: the next document does not put it back.
  navigate(null, { reason: "test" })
  document("one")
  adoptNotifications(() => {})
  assert.deepEqual([...screen.keys()], ["/project/acme/docs"])
})

test("nothing is raised again by a tab the browser restored, or for what another tab raised since", () => {
  raiseNotification({ title: "First" }, thread("a"), nobody)
  document("one")
  adoptNotifications(nobody)
  assert.equal(raised, 1, "this tab did not send itself here: its notifications went with the old browser")

  document("two")
  raiseNotification({ title: "Second" }, thread("a"), () => {})
  document("one")
  navigate(null, { reason: "test" })
  adoptNotifications(nobody)
  assert.equal(raised, 2)
  assert.equal(screen.get("/project/acme/a")!.title, "Second", "the newer one, and the tab answering for it, stay")
})

test("a browser that shows a replacement as new gets none, and its tab waits for the click instead", () => {
  install("navigator", {})
  assert.equal(notificationsHoldTab(), false)
  raiseNotification({ title: "Done" }, thread("a"), nobody)
  assert.equal(notificationsHoldTab(), true, "moving the tab would leave a dead notification")
  navigate(null, { reason: "test" })
  document("one")
  adoptNotifications(nobody)
  assert.equal(raised, 1)
  screen.get("/project/acme/a")!.onclose!()
  assert.equal(notificationsHoldTab(), false, "and once it is dismissed, the tab may go")
})
