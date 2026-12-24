import { useEffect, useRef } from "react"
import { useSnapshot } from "valtio"
import { closeFilePanel, overlayOverDrawersCloser, store } from "../store.ts"
import { useThreadSnapshot } from "../hooks.ts"
import { displayTitle } from "../groups.ts"
import { closeDrawerAnimated } from "../lib/overlays.ts"
import { dismissOpenSelect } from "../lib/selectOverlay.ts"
import { ThreadSheet } from "./ThreadSheet.tsx"
import { BackgroundShellSheet, ChangelogDrawer, MarkdownDrawer, MonitorSheet, SubAgentSheet, ThreadDrawer, TimerSheet } from "./lazySurfaces.tsx"
import { ErrorBoundary, DrawerErrorSheet } from "./ErrorBoundary.tsx"
import { ProjectScope } from "../lib/projectScope.tsx"
import { keyProject } from "../lib/threadKey.ts"

// The side-drawer STACK, and the Escape chain that unwinds it. Lives in its own component because
// BOTH page shells need it: the queue (App) and the standalone `/thread/<slug>` page. It used to
// be inlined in App, which made every drawer affordance a DEAD CLICK on /full — the sub-agent rows,
// the background-shell rows and the frizz-doc button all pushed a layer onto `store.drawers` that
// nothing was mounted to render.
//
// Two DIFFERENT depths: `depth` = the layer's true stack position (array index) drives z-index — it must
// stay strictly monotonic so a layer always paints above everything below it, including the ~210ms window
// while a lower layer slides OUT. `widthDepth` = the count of layers below that are STAYING (non-closing)
// drives the width/inset (each step 28px narrower). A closing layer keeps its array slot for its
// slide-out, so counting it toward WIDTH made the layer above open one step too narrow, then JUMP wider
// (content reflow) the instant the closer was removed; excluding it lets the new layer render at its
// FINAL width and slide in from off-screen with no end-of-animation reflow. z and width are decoupled
// because ThreadSheet alone is portaled + split-z (overlay/content) while the others are single-z inline
// — tying z to the non-closing count let a closing ThreadSheet outrank a drawer opened above it.
//
// `onEscapeAtRest` is the chain's LAST step, for a shell whose page itself is something Escape can
// leave: /full passes "exit fullscreen". It runs only when no layer above took the key.
//
// `machineOnly` is for a page that shows no project's threads (the Projects page, an agent's HTML page): it draws
// the changelog alone, which the toast an update leaves opens on any page. A thread's drawer left open on the
// board the reader came from stays in the store undrawn, for Back.
export function DrawerStack({ onEscapeAtRest, machineOnly = false }: { onEscapeAtRest?: () => void; machineOnly?: boolean } = {}) {
  const snap = useSnapshot(store)
  const onEscapeAtRestRef = useRef(onEscapeAtRest)
  onEscapeAtRestRef.current = onEscapeAtRest

  // Esc unwinding, for whichever shell mounted us. Exactly ONE of these is ever live per page, so the
  // whole overlay precedence chain lives here rather than being split across two window listeners that
  // would both fire on the same physical Escape. (App keeps the ⌘K/⌘I chords; those are its own.)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return
      // Portaled selectors are not descendants of their owning dialog/drawer. Give the topmost
      // model/effort matrix or Select this physical Escape before unwinding the app overlay stack.
      if (dismissOpenSelect()) {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        return
      }
      // Overlays soak up Esc first (outermost wins). A focused composer handles its own Esc (blur)
      // and stops propagation — except /full's own, which lets it through to the steps below — so
      // reaching here otherwise means the page is at rest. Settings + the
      // open-thread sheet route through their OWN animated close (fall back to the store write if
      // nothing registered) so Esc slides them out instead of unmounting instantly.
      // The app's overlays over the drawers first, in their order (store.ts overlayOverDrawersCloser,
      // which a thread drawer asks too before it takes the key).
      const closeOverlay = overlayOverDrawersCloser()
      if (closeOverlay) closeOverlay()
      // The drawer STACK unwinds topmost-first, one layer per Esc.
      else if (drawn(store.drawers, machineOnly).length > 0) {
        const top = drawn(store.drawers, machineOnly).at(-1)!
        if (!closeDrawerAnimated(top.id)) store.drawers = store.drawers.filter((d) => d.id !== top.id)
      }
      // The /full page's split file viewer sits UNDER any drawer (it is part of the page, not an
      // overlay), so it unwinds last. A no-op on the queue page, where filePanels is empty.
      else if (store.filePanels.length > 0) closeFilePanel()
      // Nothing is open over the page, so the page itself goes (2026-10-01). A Radix popover, menu or dialog that dismissed on
      // this same press marked it defaultPrevented at document capture, before this bubble listener;
      // an IME's Escape cancels the composition, not the page.
      else if (!e.defaultPrevented && !e.isComposing) onEscapeAtRestRef.current?.()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [machineOnly])

  let below = 0
  return (
    <>
      {drawn(snap.drawers, machineOnly).map((d, i) => {
        const widthDepth = below
        if (!d.closing) below++
        const layer = d.kind === "thread" ? (
          <ThreadSheet key={d.id} id={d.id} slug={d.slug} depth={i} widthDepth={widthDepth} initiallyOpen={d.routed} />
        ) : d.kind === "subagent" ? (
          <SubAgentSheet
            key={d.id}
            id={d.id}
            slug={d.slug}
            subId={d.subId ?? ""}
            label={d.label ?? d.slug}
            subagentType={d.subagentType}
            startedAt={d.startedAt}
            depth={i}
            widthDepth={widthDepth}
          />
        ) : d.kind === "shell" ? (
          <BackgroundShellSheet
            key={d.id}
            id={d.id}
            slug={d.slug}
            shellId={d.subId ?? ""}
            label={d.label ?? "Background shell"}
            startedAt={d.startedAt}
            monitor={d.monitor}
            depth={i}
            widthDepth={widthDepth}
          />
        ) : d.kind === "monitor" ? (
          <MonitorSheet
            key={d.id}
            id={d.id}
            slug={d.slug}
            monitorId={d.subId ?? ""}
            label={d.label ?? "Monitor"}
            depth={i}
            widthDepth={widthDepth}
          />
        ) : d.kind === "timer" ? (
          <TimerSheet
            key={d.id}
            id={d.id}
            slug={d.slug}
            timerId={d.subId ?? ""}
            label={d.label ?? "Timer"}
            depth={i}
            widthDepth={widthDepth}
          />
        ) : d.kind === "changelog" ? (
          <ChangelogDrawer key={d.id} id={d.id} at={d.subId} depth={i} widthDepth={widthDepth} />
        ) : d.kind === "markdown" ? (
          <MarkdownDrawer key={d.id} id={d.id} path={d.path ?? d.slug} title={d.label ?? d.slug} depth={i} widthDepth={widthDepth} />
        ) : (
          <ThreadDrawerLayer key={d.id} id={d.id} slug={d.slug} depth={i} widthDepth={widthDepth} />
        )
        // A drawer that throws while rendering used to blank the whole window — the board it was
        // opened FROM included. Now the failure stays inside its own layer: the fallback re-mounts
        // the same Sheet geometry, so it still slides in, still closes, and still leaves everything
        // underneath it alive. Reset on the layer's identity so re-opening it is a real retry.
        return (
          <ErrorBoundary
            key={d.id}
            label="this drawer"
            resetKeys={[d.kind, d.slug, d.subId, d.path]}
            fallback={(error, retry) => (
              <DrawerErrorSheet id={d.id} depth={i} widthDepth={widthDepth} error={error} onRetry={retry} />
            )}
          >
            {/* A Console drawer belongs to its thread's project (lib/projectScope.tsx); a file drawer
                is named by its path, not a key, and asks by path (lib/consoleProjects.ts fileRpc). */}
            <ProjectScope project={d.kind === "markdown" || d.kind === "changelog" ? undefined : keyProject(d.slug)}>{layer}</ProjectScope>
          </ErrorBoundary>
        )
      })}
    </>
  )
}

/** The layers this stack draws. */
function drawn<D extends { kind: string }>(drawers: readonly D[], machineOnly: boolean): readonly D[] {
  return machineOnly ? drawers.filter((d) => d.kind === "changelog") : drawers
}

// ITS OWN THREAD, READ ALONE (hooks.ts useThreadSnapshot): the stack read the whole board for this one title
// until 2026-12-18, which re-rendered it on every delta to any thread, on every page that mounts it, with
// no drawer open at all.
function ThreadDrawerLayer({ id, slug, depth, widthDepth }: { id: number; slug: string; depth: number; widthDepth: number }) {
  const thread = useThreadSnapshot(slug)
  return <ThreadDrawer id={id} slug={slug} depth={depth} widthDepth={widthDepth} title={thread ? displayTitle(thread) : slug} />
}
