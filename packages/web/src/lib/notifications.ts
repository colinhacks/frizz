// DESKTOP NOTIFICATIONS: raised here, clicked here, and handed from one document of a tab to the next.
//
// A page's notification answers a click only while the document that raised it is alive. After that Chrome
// opens a new tab on the site's root instead (non_persistent_notification_handler.cc), which on Frizz is the
// projects grid rather than the thread. A tab moves itself on purpose in two places, and both would leave its
// notifications like that: a long-hidden tab parks (lib/parking.ts) and loads its page again when it is
// looked at, and every tab reloads onto a new build. So what a tab raised is kept in localStorage, and the
// document that follows raises it again under the same tag, which hands the click to the living page.
//
// Chrome replaces a notification of the same tag in place, with no banner and no sound
// (mac_notification_service_un.mm `replaceContentForRequestWithIdentifier`). Safari and Firefox show the
// second one as new, so nothing is handed over there, and a tab with a notification still up does not park
// (lib/parking.ts).
//
// NOT A SERVICE WORKER, which could answer a click with no page at all: the relay refuses to serve one, so
// that nobody who held a board's name before can leave a script behind for whoever holds it next
// (packages/relay/src/worker.ts).
//
// Kept free of the store, React and @frizz/shared: the parked page (src/parked.ts) loads this and little
// else, and `parked.guard.test.ts` holds it to that.

import { movedItselfAt } from "./navigation.ts"

/** What a notification is about. `project` is absent only on a launching project whose board never loaded. */
export interface NotificationTarget {
  project?: string
  slug: string
}

interface Raised extends NotificationTarget {
  title: string
  body?: string
  at: number
  /** The tab whose document answers its click. */
  tab: string
  /** Which showing of it is on screen: raised once, then once more by each document that takes it over. */
  showing: string
}

type Open = (target: NotificationTarget) => void

const RAISED_KEY = "frizz-raised-notifications"
const TAB_KEY = "frizz-tab"
const SWITCH_KEY = "frizz-notifications"
const MAX_RAISED = 50
/** A new document takes over from one that sent the tab here itself, this recently. A tab the browser
 *  restores after a restart did not, and its old notifications went with the old browser. */
const HANDOVER_MS = 60_000

/** localStorage or sessionStorage, or undefined where the browser refuses them. */
function storage(which: "localStorage" | "sessionStorage"): Storage | undefined {
  try {
    return (globalThis as { localStorage?: Storage; sessionStorage?: Storage })[which]
  } catch {
    return undefined
  }
}

const randomId = () => Math.random().toString(36).slice(2)

function tabId(): string {
  const kept = storage("sessionStorage")
  let id = kept?.getItem(TAB_KEY)
  if (!id) {
    id = randomId()
    try {
      kept?.setItem(TAB_KEY, id)
    } catch {
      // Storage full or refused: this tab's notifications are simply not handed over.
    }
  }
  return id
}

function readRaised(): Record<string, Raised> {
  try {
    const value: unknown = JSON.parse(storage("localStorage")?.getItem(RAISED_KEY) ?? "{}")
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, Raised>) : {}
  } catch {
    return {}
  }
}

function writeRaised(raised: Record<string, Raised>): void {
  const newest = Object.entries(raised).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_RAISED)
  try {
    storage("localStorage")?.setItem(RAISED_KEY, JSON.stringify(Object.fromEntries(newest)))
  } catch {
    // As above.
  }
}

/** `tag` is no longer on screen, unless a later showing has taken its place: Chrome closes the one it replaces. */
function forget(tag: string, shown: Raised): void {
  const raised = readRaised()
  if (raised[tag]?.showing !== shown.showing) return
  delete raised[tag]
  writeRaised(raised)
}

function show(tag: string, record: Raised, open: Open): void {
  let n: Notification
  try {
    n = new Notification(record.title, { body: record.body, tag })
  } catch {
    // Chrome for Android keeps `Notification` and its permission but throws from the constructor (a
    // notification there comes from a service worker), and a throw here was a throw out of the socket's
    // message handler.
    return
  }
  n.onclick = () => {
    forget(tag, record)
    // The target was frozen when the notification was raised: the click can come long after, in a tab that
    // has since moved to another project, and a slug is unique only within its own.
    open({ project: record.project, slug: record.slug })
    window.focus()
    n.close()
  }
  n.onclose = () => forget(tag, record)
  writeRaised({ ...readRaised(), [tag]: record })
}

/** Whether the machine's notifications switch is on, as the last page to read the setting left it. */
export function notificationsSwitchedOn(): boolean {
  return storage("localStorage")?.getItem(SWITCH_KEY) === "on"
}

/** Tell every tab of this browser what the setting says. PageFrame mirrors it here. */
export function switchNotifications(on: boolean): void {
  try {
    storage("localStorage")?.setItem(SWITCH_KEY, on ? "on" : "off")
  } catch {
    // As above.
  }
}

/** Run `changed` when another tab turns the switch. */
export function onNotificationsSwitched(changed: () => void): void {
  addEventListener("storage", (event) => {
    if (event.key === SWITCH_KEY || event.key === null) changed()
  })
}

export function notificationsPermitted(): boolean {
  return typeof Notification !== "undefined" && Notification.permission === "granted"
}

/**
 * Raise a notification for one thread. The tag is the browser's REPLACE key, across every tab of this
 * origin: two tabs that hear the same event show it once. It names the project, because a bare slug would
 * collapse two projects' identically named threads into one.
 */
export function raiseNotification(event: { title: string; body?: string }, target: NotificationTarget, open: Open): void {
  if (!notificationsPermitted()) return
  const tag = `${target.project ? `/project/${target.project}` : ""}/${target.slug}`
  show(tag, { ...target, title: event.title, body: event.body, at: Date.now(), tab: tabId(), showing: randomId() }, open)
}

/** Chromium alone replaces a notification without showing it as new, and it alone has `userAgentData`. */
function replacesInPlace(): boolean {
  return typeof navigator !== "undefined" && "userAgentData" in navigator
}

function ownRaised(): [string, Raised][] {
  const tab = tabId()
  return Object.entries(readRaised()).filter(([, record]) => record?.tab === tab && typeof record.slug === "string")
}

/** Take over the clicks of what this tab's last document raised, when that document sent the tab here itself. */
export function adoptNotifications(open: Open): void {
  if (!notificationsPermitted() || !replacesInPlace() || Date.now() - movedItselfAt() > HANDOVER_MS) return
  for (const [tag, record] of ownRaised()) show(tag, { ...record, showing: randomId() }, open)
}

/** Would moving this tab leave a notification of its own on screen that no longer answers a click? */
export function notificationsHoldTab(): boolean {
  return notificationsPermitted() && !replacesInPlace() && ownRaised().length > 0
}
