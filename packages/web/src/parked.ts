// THE PARKED PAGE'S ONE JOB: a parked tab still raises the notifications its board would have
// (lib/parking.ts has what parking is; parked.html has the way back).
//
// ONE PARKED TAB PER PROJECT LISTENS, whichever holds that project's lock. Every parked tab asks for the lock
// of each project its board was listening to, and the browser passes a lock on the moment its holder closes or
// goes back to being a board. So eighty parked tabs hold one socket per project between them, not eighty, and
// an event is raised once. A board that is hidden but not yet parked goes on raising its own under the same
// tag, which the browser shows once.
//
// The socket is the board's own `/ws`, on which a page that never names a board seq is sent notifications,
// invalidations and heartbeats and no board (server/app-socket.ts initializeConnection).
//
// This file and what it imports are all a parked tab runs, so they stay small: no React, no store, no
// @frizz/shared (`parked.guard.test.ts`).

import { adoptNotifications, notificationsPermitted, notificationsSwitchedOn, onNotificationsSwitched, raiseNotification, type NotificationTarget } from "./lib/notifications.ts"
import { fillAddress, readParkedTab, type ParkedTab } from "./lib/parkedTab.ts"

/** The server's heartbeat comes every 10s; a socket silent for this long is dead (a machine that slept). */
const SILENT_MS = 60_000

type Frame = { t?: string; event?: { type?: string; slug?: string; title?: string; body?: string } }

const tab = readParkedTab()
if (tab) startListening(tab)

function startListening(tab: ParkedTab): void {
  const listening = new Map<string, AbortController>()
  const open = ({ project, slug }: NotificationTarget) => {
    if (project) history.pushState(null, "", fillAddress(tab.thread, { project, slug }))
    // The click brings the tab forward, which is what sends it back; asked for as well in case it already was.
    setTimeout(() => (window as { frizzReturn?: () => void }).frizzReturn?.())
  }

  const listenTo = (projects: readonly string[]) => {
    for (const [project, stop] of listening) {
      if (projects.includes(project)) continue
      stop.abort()
      listening.delete(project)
    }
    for (const project of projects) {
      if (listening.has(project)) continue
      const stop = new AbortController()
      listening.set(project, stop)
      whileElected(`frizz-parked:${project}`, stop.signal, () => holdSocket(fillAddress(tab.socket, { project }), stop.signal, (event) => {
        if (event.type === "projects-changed") return void follow()
        if (event.type !== "notify" || !event.slug || !event.title || !document.hidden) return
        raiseNotification({ title: event.title, body: event.body }, { project, slug: event.slug }, open)
      }))
    }
  }

  // The projects to listen to now: none while notifications are off, and for All projects whatever the
  // machine has open, as the Console itself reads it (lib/consoleProjects.ts).
  const follow = async () => {
    if (!notificationsSwitchedOn() || !notificationsPermitted()) return listenTo([])
    if (listening.size === 0) listenTo(tab.projects)
    if (tab.everyProject) {
      const open = await openProjects(tab.everyProject)
      if (open && notificationsSwitchedOn()) listenTo(open)
    }
  }

  adoptNotifications(open)
  onNotificationsSwitched(() => void follow())
  void follow()
}

/** Run `held` for as long as this tab holds `name`, which it may wait hours for. */
function whileElected(name: string, signal: AbortSignal, held: () => void): void {
  void navigator.locks.request(name, { signal }, () => {
    held()
    return new Promise<void>((release) => signal.addEventListener("abort", () => release(), { once: true }))
  }).catch(() => {
    // Aborted while waiting: this tab no longer listens to the project.
  })
}

/** Keep one socket open until `signal`, reconnecting on a backoff, and hand on each event it carries. */
function holdSocket(path: string, signal: AbortSignal, heard: (event: NonNullable<Frame["event"]>) => void): void {
  let socket: WebSocket | null = null
  let last = 0
  let failures = 0
  const connect = () => {
    if (signal.aborted) return
    const ws = new WebSocket(location.origin.replace(/^http/, "ws") + path)
    socket = ws
    last = Date.now()
    ws.onmessage = (message) => {
      last = Date.now()
      failures = 0
      let frame: Frame
      try {
        frame = JSON.parse(message.data as string) as Frame
      } catch {
        return
      }
      if (frame.t === "event" && frame.event) heard(frame.event)
    }
    ws.onclose = () => {
      if (socket !== ws) return
      socket = null
      setTimeout(connect, Math.min(60_000, 1000 * 2 ** failures++) * (0.75 + Math.random() / 2))
    }
  }
  const watch = setInterval(() => {
    if (!socket || Date.now() - last < SILENT_MS) return
    const dead = socket
    socket = null
    dead.close()
    connect()
  }, 30_000)
  signal.addEventListener("abort", () => {
    clearInterval(watch)
    const open = socket
    socket = null
    open?.close()
  }, { once: true })
  connect()
}

async function openProjects(from: { list: string; open: string }): Promise<string[] | null> {
  try {
    const [list, open] = await Promise.all([from.list, from.open].map(async (url) => ((await (await fetch(url)).json()) as { result: unknown }).result))
    const ids = new Set(Object.keys(open as object))
    return (list as { id: string; slug: string; stale?: boolean }[]).filter((project) => !project.stale && ids.has(project.id)).map((project) => project.slug)
  } catch {
    return null
  }
}
