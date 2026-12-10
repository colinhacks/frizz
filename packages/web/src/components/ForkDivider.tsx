// The transcript lines a fork draws (lib/forkDividers.ts): "Forked from «original»" where a fork's copied
// history is folded, and, under a turn of the original that forks were cut after, "Forked into «fork»"
// for one or "Forked into N threads" for several. Each is a clickable divider (WakeDivider's button form):
// the single ones open the other thread, and the count opens the list of forks under it, oldest first,
// each of which opens its fork.
import { useId, useState } from "react"
import { GitFork } from "lucide-react"
import type { ThreadView } from "@frizz/shared"
import { useThreadSnapshot } from "../hooks.ts"
import { useShownTitle } from "../lib/pendingRename.ts"
import type { ForkDividerTarget } from "../lib/forkDividers.ts"
import { relativeAge } from "../lib/activityTime.ts"
import { openThread } from "../store.ts"
import { DividerHint, WakeDivider } from "./WakeDivider.tsx"
import { Fold } from "./ui/Fold.tsx"
import { ThreadLinkDivider } from "./ThreadLinkDivider.tsx"
import { AppLink, threadLinkHref } from "./AppLink.tsx"

export function ForkDivider({ target, sourceId }: { target: ForkDividerTarget; sourceId?: string }) {
  if (target.direction === "into" && target.slugs.length > 1) return <ForkList slugs={target.slugs} sourceId={sourceId} />
  // An original that has since been deleted leaves the fold with nowhere to go: the line still says
  // where this thread's history came from, without a link. A fork that is gone takes its line with it.
  return (
    <ThreadLinkDivider
      icon={GitFork}
      marker="fork"
      lead={target.direction === "from" ? "Forked from" : "Forked into"}
      slug={target.direction === "from" ? target.slug : target.slugs[0] ?? ""}
      goneLabel="Forked from a deleted thread"
      sourceId={sourceId}
    />
  )
}

function ForkList({ slugs, sourceId }: { slugs: string[]; sourceId?: string }) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  return (
    <div data-frizz-msg={sourceId} className="flex flex-col">
      <WakeDivider
        icon={GitFork}
        marker="fork"
        onClick={() => setOpen((v) => !v)}
        ariaExpanded={open}
        ariaControls={listId}
        ariaLabel={`Forked into ${slugs.length} threads. ${open ? "Hide" : "Show"} them`}
      >
        <span className="shrink-0">Forked into {slugs.length} threads</span>
        <DividerHint open={open} />
      </WakeDivider>
      {/* The ruled aside an opened divider shows its body in (FrizzWake's TimerDivider), scrolling past a
         dozen so a turn forked a hundred times stays one screen tall. */}
      <Fold open={open} id={listId}>
        <div className="pt-1.5">
          <ul data-scroll-view="one" className="m-0 flex max-h-[320px] list-none flex-col overflow-y-auto border-l border-border/70 p-0 pl-1.5" data-fork-list="">
            {slugs.map((slug) => <ForkListRow key={slug} slug={slug} />)}
          </ul>
        </div>
      </Fold>
    </div>
  )
}

function ForkListRow({ slug }: { slug: string }) {
  const fork = useThreadSnapshot(slug) as ThreadView | undefined
  const title = useShownTitle(fork)
  if (!fork) return null
  return (
    <li>
      <AppLink
        href={threadLinkHref(fork.id)}
        onNavigate={() => openThread(fork.id)}
        className="flex w-full min-w-0 items-baseline gap-2 rounded-md px-1.5 py-1 text-left text-[13px] outline-none hover:bg-panel-2 focus-visible:bg-panel-2 phone:py-2"
      >
        <span className="min-w-0 flex-1 truncate text-fg/85">{title}</span>
        <span className="shrink-0 text-[11.5px] text-muted-60">{relativeAge(fork.spawnedAt) ?? ""}</span>
      </AppLink>
    </li>
  )
}
