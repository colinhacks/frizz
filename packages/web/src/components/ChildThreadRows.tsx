import type { ThreadView } from "@frizz/shared"
import { childThreadWaiting, displayTitle } from "@frizz/shared"
import { CHILD_RESTED_DOT_CLASS, CHILD_THREAD_LOADER_LABEL, CHILD_THREAD_NEEDS_YOU, CHILD_THREAD_WAITING, CHILD_THREAD_WAITING_TITLE, PANEL_ROW_BOX_CLASS, PANEL_ROW_MARK_SLOT_CLASS } from "../lib/childOps.ts"
import { childThreadStartedAt, childThreadState, heldChildState } from "../lib/childThreads.ts"
import { openThread } from "../store.ts"
import { heldCallback, heldKey } from "../lib/heldCallback.ts"
import { ChildOpRow, type ChildOpDensity } from "./ChildOpRow.tsx"
import { LineBone } from "./Skeleton.tsx"
import { threadLinkHref } from "./AppLink.tsx"

// A THREAD'S CHILD THREADS, as rows under it — the rail's indented rows (Sidebar SubAgentRows, "rail")
// and the "child threads" panel over its prompt box (QueueOpsSummary, "card"), both drawn by the one
// child row every surface speaks (ChildOpRow, kind CHILD). The full page's rail draws them in its own
// table instead (AwaitingBackgroundCard ChildThreadRow), as it does sub-agents. The caller picks which
// children to pass: the panel passes every open child, the rail only those with something going on of
// their own (lib/childThreads railChildThread).
//
// Each row opens the child's drawer over the pane or its parent's drawer (stacksOver).
// `parentSlug` marks the row as the parent drawer's own child row, which keeps
// that drawer from dismissing itself on the press (ThreadSheet onPointerDownOutside).
//
// The reading at the right edge: how long a running child has been at its current stretch of work,
// "needs you" for a child held on the human — the one rest of a child that reaches them, the reason its
// parent is queued, and the row whose mark is the "?" or the "!" — and "waiting"
// for a child resting on a wait of its own, the same words the full page's rail gives it. A child
// resting on a handoff to its parent reads nothing there; its hollow mark says it.
export function ChildThreadRows({ parent, childThreads, density }: { parent: string; childThreads: readonly ThreadView[]; density: ChildOpDensity }) {
  if (childThreads.length === 0) return null
  return (
    <>
      {childThreads.map((child) => {
        const title = displayTitle(child)
        const state = childThreadState(child)
        const waiting = childThreadWaiting(child)
        return (
          <ChildOpRow
            key={child.id}
            kind="CHILD"
            label={title}
            state={state}
            density={density}
            startedAt={childThreadStartedAt(child)}
            counter={heldChildState([state]) ? CHILD_THREAD_NEEDS_YOU : waiting ? CHILD_THREAD_WAITING : undefined}
            counterTitle={waiting ? CHILD_THREAD_WAITING_TITLE : undefined}
            parentSlug={parent}
            href={threadLinkHref(child.id)}
            onOpen={heldCallback(heldKey("open-thread", child.id), () => openThread(child.id, { drillIn: true }))}
            title={`Open child thread: ${title}`}
            // The sidebar's rows open the thread's hover card, as its parent's does (SidebarRowHovercards.tsx).
            cardThread={density === "rail" ? child.id : undefined}
          />
        )
      })}
    </>
  )
}

/** The panel's rows for children the page knows are there and has not read yet (hooks.ts useMissingChildThreads):
 *  at rest, every one, so the mark is real and only the name is a placeholder. */
export function MissingChildThreadRows({ count }: { count: number }) {
  return Array.from({ length: count }, (_, i) => (
    <div key={i} data-child-thread-placeholder className={`flex min-w-0 items-baseline gap-2 ${PANEL_ROW_BOX_CLASS}`}>
      <span className={PANEL_ROW_MARK_SLOT_CLASS}><span className="absolute inset-0 flex items-center justify-center"><span className={CHILD_RESTED_DOT_CLASS} /></span></span>
      <span className="min-w-0 flex-1"><LineBone label={CHILD_THREAD_LOADER_LABEL} index={i} /></span>
    </div>
  ))
}
