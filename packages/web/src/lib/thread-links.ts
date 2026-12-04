import { openThread, store, topThreadSlug } from "../store.ts"
import { innerPath, isConsolePath, projectSlug } from "./base-path.ts"
import { keyProject, threadKey } from "./threadKey.ts"
import { requestThread, threadLookupState } from "./doneHistory.ts"
import { navigate } from "./navigation.ts"

// A worker can emit a markdown link to another frizz thread — `[label](/thread/<slug>)` — e.g. after
// spawning one via the frizzctl spawn-thread command. `/thread/<slug>` is a RESERVED SPA route
// (markdownTargets.ts isFrizzRoute), so markdown.ts leaves it a normal anchor rather than a local-file
// button. This one delegated listener intercepts a plain left-click on any such anchor and opens the
// thread IN THE DRAWER (openThread — dedupes/raises if already open) instead of letting the browser
// navigate a new tab. A modified click (⌘/ctrl/shift/alt) is left alone so the same href still works
// as a real deep-link opened in a new tab. Covers every sanitized markdown surface (chat, the doc
// drawer, drawers) since it delegates from document.
//
// Matched against the INNER path, because markdown.ts now stamps this page's project prefix onto an
// unprefixed in-app link (see prefixedAppRoute — the raw href had to become navigable in its own
// right, for the modified clicks this handler deliberately does not take). Opening in the drawer is
// only right for a thread of the project already on screen, so a link naming a DIFFERENT project is
// left to the browser. On the Console the stamped link names the thread's own project
// (`/project/<project>/thread/<slug>`, prefixedAppRoute), and is opened here as that project's thread; an
// old Console link names its KEY (`/console/thread/<project>~<slug>`), so the optional `<project>~` is
// part of the match.
//
// A thread link's href is the thread's FULL-SCREEN page (lib/standaloneThreadRoute.ts), so a new tab
// opens the thread alone; the in-place click opens the drawer, which is the board's `?thread=<slug>`.
const THREAD_HREF = /^\/thread\/((?:[^/~]+~)?[a-z0-9][a-z0-9-]*)\/?$/

// Where a key's thread is, as far as the Console knows: on its merged board (`held`); possibly an older
// Done thread its project's board left out (`ask`, lib/doneHistory.ts); or not this project's at all
// (`elsewhere`), which the server has said, or which the Console has no board to ask.
//
// An `ask` is asked BEFORE anything opens. Asked of the board alone, a link to an older Done thread left
// the Console for that project's page; opened in a drawer at once, a link a worker wrote to a thread that
// lives in ANOTHER project dead-ended at the drawer's "Thread unavailable" when the answer came back
// empty, and the link's own recovery (its project's full page, whose MissingThread asks which project has
// the slug) never ran (Pullfrog on #224, both). So the click waits on the answer: a hit opens in place,
// and a miss follows the link as the browser would have.
function placeOnConsole(key: string): "held" | "ask" | "elsewhere" {
  if (store.board?.threads.some((t) => t.id === key)) return "held"
  return threadLookupState(key) === "pending" ? "ask" : "elsewhere"
}

// The answer is the CURRENT board's. A keyframe while the read is out outdates it, and requestThread drops
// what an outdated read says, even a hit, so the place is asked again of the board now on screen until it is
// settled. Following the link the moment the old read resolved left the Console while the current read was
// still out (Pullfrog on #224). Each round is a new board read, so this ends; the cap only stops a source
// whose keys disagree with its board from asking forever.
async function settle(key: string): Promise<"held" | "elsewhere"> {
  for (let round = 0; round < 5; round++) {
    const place = placeOnConsole(key)
    if (place !== "ask") return place
    await requestThread(key)
  }
  return placeOnConsole(key) === "held" ? "held" : "elsewhere"
}

// The latest click this listener took. A delayed open or redirect is the click's only while nothing has
// moved since: not another link, not another layer opened or closed some other way (a row, the palette,
// a queued thread's document), not the page itself. Otherwise an empty answer to a link tapped and then
// abandoned navigated away from what was opened after it (Pullfrog on #224). The open layers are read
// whole, every kind: a thread that has never run opens as a DOCUMENT drawer, which left the top thread and
// the URL as they were, so a guard on those two alone let the late miss close it (Pullfrog on #224 again).
let latestClick = 0

function openLayers(): string {
  const drawers = store.drawers.filter((d) => !d.closing).map((d) => `${d.kind}:${d.id}`)
  return `${drawers.join(",")}|${store.paneSlug ?? ""}|${location.href}`
}

function openOrFollow(key: string, href: string): void {
  const click = latestClick
  const layers = openLayers()
  void settle(key).then((place) => {
    if (click !== latestClick || openLayers() !== layers) return
    if (place === "held") openThread(key)
    else navigate(href, { reason: "a thread link the Console's boards do not have" })
  })
}

export function installThreadLinkInterceptor(): () => void {
  const handler = (event: MouseEvent) => {
    if (event.button !== 0 || event.defaultPrevented) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href*="/thread/"]') : null
    const href = anchor?.getAttribute("href")
    if (!anchor || !href || !href.startsWith("/")) return
    const linked = projectSlug(href)
    const onConsole = isConsolePath()
    // On the Console every project is on the page, so a link to another project's thread opens here when
    // the merged board has it. Anywhere else, another project's board — let the browser go there.
    if (linked && linked !== projectSlug() && !onConsole) return
    const match = THREAD_HREF.exec(innerPath(href))
    if (!match) return
    let target = match[1]
    const keyed = keyProject(target) !== undefined
    if (keyed && !onConsole) return // a key is the Console's name; no project page has it
    let place: ReturnType<typeof placeOnConsole> = "held"
    if (keyed) {
      place = placeOnConsole(target)
    } else if (onConsole) {
      // A worker's `/thread/<slug>` names a thread of ITS project: the thread the link is drawn in.
      const from = linked ?? keyProject(anchor.closest("[data-thread-surface]")?.getAttribute("data-thread-surface") ?? topThreadSlug() ?? "")
      if (from) {
        target = threadKey(from, target)
        place = placeOnConsole(target)
      }
    }
    if (place === "elsewhere") return // not on the Console — let the browser go
    event.preventDefault()
    event.stopPropagation()
    latestClick++
    if (place === "ask") openOrFollow(target, href)
    else openThread(target)
  }
  document.addEventListener("click", handler)
  return () => document.removeEventListener("click", handler)
}
