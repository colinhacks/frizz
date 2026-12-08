import type { ComponentProps, MouseEvent } from "react"
import { isPlainLeftClick } from "../lib/standaloneThreadRoute.ts"
import { boardThreadHref } from "../lib/router.ts"

// EVERY CONTROL THAT TAKES THE PAGE SOMEWHERE IS A REAL LINK (maintainer 2026-12-07, after ⌘-click on a
// sidebar row stopped opening a tab: "This needs to be true for every fucking clickable thing that changes
// the URL"). A `<button>` that opens a thread or a project moves the address bar exactly as a link would,
// but the browser cannot see where it goes, so ⌘/Ctrl-click, middle-click, shift-click and right-click →
// Open in new tab all do nothing. This is an `<a href>` naming the address the click lands on, and only an
// unmodified primary click is taken in place; every other gesture is the browser's, as on any link.
//
// navigationLinks.guard.test.ts fails on a click handler that opens a thread or navigates from anything
// that is not a link. React Router's `<Link>` is the same thing for a route the router owns outright.

type AnchorProps = Omit<ComponentProps<"a">, "href" | "onClick">

/** An in-app link: `href` for the browser's own gestures, `onNavigate` for a plain click. */
export function AppLink({ href, onNavigate, onClick, ...anchor }: AnchorProps & {
  href: string
  /** What a plain left click does in place: the same move the browser would make to `href`, without a load. */
  onNavigate: () => void
  /** Runs first, on every click. A handler that calls `preventDefault()` keeps the click from going anywhere. */
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  return (
    <a
      // Not draggable: a press that moves a few pixels on a row (a reorder, a text selection) would
      // otherwise pick the address up as a link drag.
      draggable={false}
      {...anchor}
      href={href}
      onClick={(event) => {
        onClick?.(event)
        followInApp(event, onNavigate)
      }}
    />
  )
}

/**
 * A link's click, taken in place when it is a plain left click and left to the browser otherwise. A
 * modified click stops here, so a row, card or drawer around the link never also opens what the new tab
 * is opening.
 */
export function followInApp(event: MouseEvent<HTMLElement>, go: () => void): void {
  if (!isPlainLeftClick(event)) {
    event.stopPropagation()
    return
  }
  event.preventDefault()
  go()
}

/**
 * The address a thread opens at from a link: this page's board with the thread open on it (`?thread=`),
 * a Console key on the Console's. A new tab lands on the same thread the click shows in place.
 */
export function threadLinkHref(slug: string): string {
  return boardThreadHref(slug)
}
