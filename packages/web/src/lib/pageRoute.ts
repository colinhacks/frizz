import { useEffect, useSyncExternalStore } from "react"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { rpc } from "../api/rpc.ts"
import { innerPath } from "./base-path.ts"
import { createListeners } from "./listeners.ts"
import { isMobileViewport } from "./mobile.ts"
import { spaNavigate } from "./navigation.ts"
import { standaloneThreadHref } from "./standaloneThreadRoute.ts"

// THE ADDRESS OF AN AGENT'S HTML PAGE, opened from its thread: `/project/<p>/thread/<slug>/page?path=<file>`,
// a tab of its own (components/PageFeedbackPage.tsx). It sits under the thread because that is where what is
// said on it goes, and the file is in the query, whole, as `/local-file` takes it. A page opened from outside
// any thread has nowhere to send a comment, and keeps the plain `/local-file` tab (markdownTargets localFileHref).

// OPT-IN (Settings.interactivePages): off, a page an agent links opens as the plain `/local-file` tab, a Markdown
// file in a reader takes no comments, and no worker is told of either. Held here, outside React, because a link is minted in lib/markdown.ts and
// a saved file opened from a click; what renders by it subscribes. The address itself always answers, so a tab
// open when the setting is turned off keeps what was written on it.
let switchedOn = false
const listeners = createListeners()

export function setInteractivePages(on: boolean): void {
  if (on === switchedOn) return
  switchedOn = on
  listeners.notify()
}

export const interactivePagesOn = (): boolean => switchedOn

export function useInteractivePages(): boolean {
  return useSyncExternalStore(listeners.subscribe, interactivePagesOn, interactivePagesOn)
}

/** Keeps the above on the server's answer: mounted once a page (components/PageHosts.tsx). */
export function useInteractivePagesSetting(): void {
  const settings = useQuery({ queryKey: ["settingsGet"], queryFn: () => rpc.settingsGet(), placeholderData: keepPreviousData })
  const on = settings.data?.interactivePages
  useEffect(() => {
    if (settings.data) setInteractivePages(on === true)
  }, [settings.data, on])
}

/** `page` opened from `slug`'s thread. An anchor on the page rides as the address's own. */
export function threadPageHref(slug: string, path: string): string {
  return `${standaloneThreadHref(slug)}/page?path=${encodeURIComponent(path)}`
}

/**
 * A tap on a phone's link to one of these, taken in place: true once it is. A desktop's page is a tab of its own.
 * A phone's is the next page of the app, as a thread is, so Back is the thread as it was left: opened in a tab, its
 * own way back was a second copy of the thread, and the app on a home screen has no tabs.
 */
export function openPageInPlace(href: string): boolean {
  if (!isMobileViewport()) return false
  spaNavigate(href)
  return true
}

/** Is this document one of those tabs? It shows no board, so nothing writes a board's address over it (lib/router.ts). */
export function isThreadPageAddress(pathname: string): boolean {
  return /^\/thread\/[^/]+\/page\/?$/.test(innerPath(pathname))
}
