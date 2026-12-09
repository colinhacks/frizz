import type { MouseEvent, ReactNode } from "react"
import type { ThreadView } from "@frizz/shared"
import { lastActiveLabelAt } from "../groups.ts"
import { keyProject } from "../lib/threadKey.ts"
import { projectHref } from "../lib/base-path.ts"
import { useProjectsList } from "../lib/projectsQueries.ts"
import { spaNavigate } from "../lib/router.ts"
import { isPlainLeftClick } from "../lib/standaloneThreadRoute.ts"
import { ProjectSquare } from "./ProjectRail.tsx"
import { LastActive } from "./LastActive.tsx"
import { ContextMeter, hasContextReading } from "./ContextMeter.tsx"
import { GitFork } from "lucide-react"
import { useThreadSnapshot } from "../hooks.ts"
import { useShownTitle } from "../lib/pendingRename.ts"
import { openThread } from "../store.ts"
import { AppLink, threadLinkHref } from "./AppLink.tsx"
import { ThreadLabelPills } from "./ThreadLabels.tsx"

// A THREAD HEADER'S SECOND LINE: the facts about the thread as a whole, in words — "Last active 2m ago ·
// ◔ 74% context". The queue card and the thread header (drawer and /full) both render it, so the two
// cannot drift. The context reading joined "Last active" here on 2026-10-05 when the lifecycle footer
// that carried it went (see ThreadLifecycle.tsx for the top/bottom split).
//
// `empty:hidden`: a thread with no timestamp and no reading draws nothing, and must not leave the line's
// 2px top margin behind.
export function ThreadHeaderFacts({ thread }: { thread: ThreadView }) {
  // On the Console a thread is named by its KEY (lib/threadKey.ts), and the line opens on the project it
  // belongs to — the one thing a card there says that a project's own board never needs to.
  const project = keyProject(thread.id)
  const fork = thread.forkedFrom?.slug ? <ForkedFrom slug={thread.forkedFrom.slug} /> : null
  return (
    <HeaderFacts
      data-thread-header-facts=""
      lead={project || fork ? <>{project ? <ThreadProject slug={project} /> : null}{project && fork ? <span aria-hidden className="shrink-0 text-muted-45">·</span> : null}{fork}</> : null}
      lastActiveAt={lastActiveLabelAt(thread)}
      fallbackAt={thread.spawnedAt}
      reading={hasContextReading(thread) ? <ContextMeter thread={thread} /> : null}
      tail={<ThreadLabelPills thread={thread} />}
    />
  )
}

// A FORK says where it came from, first on the line (2026-12-04): its transcript opens with that thread's
// history, which only the line it folds into names, and that line is often on an earlier page.
function ForkedFrom({ slug }: { slug: string }) {
  const original = useThreadSnapshot(slug)
  const title = useShownTitle(original)
  if (!original) return null
  return (
    <AppLink
      href={threadLinkHref(original.id)}
      onNavigate={() => openThread(original.id)}
      onMouseDown={(e) => e.preventDefault()}
      title={`Forked from ${title}`}
      className="flex min-w-0 max-w-[45%] shrink items-center gap-1 rounded-sm outline-none hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
    >
      {/* Centered on the box, the glyph's ink sat 0.44px above the 11px sans cap band (measured 2026-12-03). */}
      <GitFork aria-hidden size={11} className="shrink-0 translate-y-[0.04em]" />
      <span className="min-w-0 truncate">from {title}</span>
    </AppLink>
  )
}

// The line itself, for any header that states an agent's facts: the thread's (above) and a sub-agent
// drawer's (SubAgentSheet), so a child's header reads exactly as its thread's does.
export function HeaderFacts({
  lead,
  lastActiveAt,
  fallbackAt,
  reading,
  tail,
  ...data
}: {
  lead?: ReactNode
  lastActiveAt: string | undefined
  fallbackAt?: string
  reading?: ReactNode
  /** What the line ends on: a thread's label pills (ThreadLabels.tsx), which draw nothing when it has none. */
  tail?: ReactNode
} & { [attribute: `data-${string}`]: boolean | string | undefined }) {
  return (
    <div {...data} className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] leading-tight text-muted-75 empty:hidden">
      {lead ? (
        <>
          {lead}
          <span aria-hidden className="shrink-0 text-muted-45">·</span>
        </>
      ) : null}
      <LastActive at={lastActiveAt} fallbackAt={fallbackAt} className="min-w-0 truncate" />
      {reading ? (
        <>
          {/* The separator shows only after a "Last active" that rendered — LastActive draws nothing for a
              thread with no timestamp at all, and a reading must never open on a dangling `·`. */}
          <span aria-hidden className="hidden shrink-0 text-muted-45 [time+&]:inline">·</span>
          {reading}
        </>
      ) : null}
      {tail}
    </div>
  )
}

/**
 * The project a Console thread belongs to: its square and its name, from the machine's project list.
 *
 * A LINK TO THAT PROJECT'S BOARD (maintainer 2026-10-29: "clicking one of the icons for any card in the
 * queue should open up that project"). A real anchor, so hovering shows the address and ⌘-click opens a
 * tab; a plain click is a router navigation through lib/router, which needs no router context, so the
 * line still renders in a bare test. The name comes with the square as one target: two links to one
 * place, side by side, would be one hover too many.
 */
function ThreadProject({ slug }: { slug: string }) {
  const projects = useProjectsList()
  const project = projects.data?.find((p) => p.slug === slug)
  const name = project?.name ?? slug
  const href = projectHref(slug)
  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    // The link is the whole act: the header it sits in never sees the click.
    event.stopPropagation()
    if (!isPlainLeftClick(event)) return
    event.preventDefault()
    spaNavigate(href)
  }
  return (
    <a
      href={href}
      data-thread-project={slug}
      title={`Open ${name}`}
      onClick={onClick}
      className="flex min-w-0 shrink-0 items-center gap-1.5 rounded-sm font-medium text-fg/80 no-underline outline-none transition-colors hover:text-fg focus-visible:ring-1 focus-visible:ring-focus-ink-60"
    >
      {project ? <ProjectSquare project={project} size={14} /> : null}
      <span className="truncate">{name}</span>
    </a>
  )
}
