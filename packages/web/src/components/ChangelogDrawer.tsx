import { useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import type { ChangelogEntry } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useSupervisorStatus } from "../api/supervisorStatus.ts"
import { ageSpan } from "../lib/activityTime.ts"
import { CHANGELOG_REPO, changelogQueryKey, demoteHeadings, entryKey, releaseStanding, type ReleaseStanding } from "../lib/changelog.ts"
import { useInnerHtml } from "../lib/innerHtml.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { mdToHtml } from "../lib/markdown.ts"
import { Sheet } from "./ui/Sheet.tsx"
import { SheetHeader } from "./ui/SheetHeader.tsx"

// How many releases draw before "Show older". Each body is a page of Markdown with a collapsed commit list,
// and the history is over a hundred of them; the newest are what anyone opens this for.
const FIRST_PAGE = 12

/**
 * FRIZZ'S RELEASE NOTES, IN FRIZZ (2026-12-03). The server reads them from the project's GitHub releases
 * and caches them (server/src/changelog.ts); this draws them newest first, the server's and the `npx frizz`
 * command's together, each marked against what this machine runs: Installed, or Available when it is newer.
 *
 * Opened from the toast an update leaves, the phone's Settings, and ⌘K. `at` brings one release into view.
 */
export function ChangelogDrawer({ id, at, depth, widthDepth }: { id: number; at?: string; depth: number; widthDepth: number }) {
  const changelog = useQuery({ queryKey: changelogQueryKey, queryFn: () => rpc.changelog(), staleTime: 60_000 })
  const status = useSupervisorStatus().data
  const phone = useIsMobile()
  const entries = changelog.data?.entries ?? []
  const target = at ? entries.findIndex((entry) => entryKey(entry) === at) : -1
  const [shown, setShown] = useState(FIRST_PAGE)
  const visible = entries.slice(0, Math.max(shown, target + 1))
  const list = useRef<HTMLDivElement>(null)

  // Bring the asked-for release into view once it has drawn, and again when the open layer is re-aimed.
  useEffect(() => {
    if (target < 0) return
    list.current?.querySelector(`[data-release="${CSS.escape(at!)}"]`)?.scrollIntoView({ block: "start" })
  }, [at, target])

  const checked = changelog.data?.fetchedAt ? ageSpan(new Date(changelog.data.fetchedAt).toISOString()) : null
  const subtitle = changelog.data?.error ?? (checked ? `Checked ${checked} ago` : undefined)

  return (
    <Sheet id={id} depth={depth} widthDepth={widthDepth}>
      {(close) => (
        <>
          <SheetHeader title="Changelog" subtitle={subtitle} onClose={close} />
          <div ref={list} data-scroll-view="one" data-changelog className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
            {changelog.isLoading ? (
              <div className="text-[13px] text-muted">Loading…</div>
            ) : changelog.error ? (
              <div className="text-[13px] text-danger-90">Couldn’t load the changelog: {(changelog.error as Error).message}</div>
            ) : entries.length === 0 ? (
              <div className="text-[13px] text-muted">{changelog.data?.error ?? "No releases yet."}</div>
            ) : (
              <>
                {visible.map((entry) => (
                  <Release key={entryKey(entry)} entry={entry} standing={releaseStanding(entry, status)} />
                ))}
                {visible.length < entries.length && (
                  <button
                    type="button"
                    data-changelog-more
                    className="mt-2 w-full rounded-md border border-border-strong py-2 text-[13px] text-muted hover:bg-hover hover:text-fg"
                    onClick={() => setShown(visible.length + FIRST_PAGE * 2)}
                  >
                    Show older releases
                  </button>
                )}
              </>
            )}
          </div>
          {phone ? <div aria-hidden className="shrink-0" style={{ height: "env(safe-area-inset-bottom)" }} /> : null}
        </>
      )}
    </Sheet>
  )
}

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" })

const PACKAGE_LABEL: Record<ChangelogEntry["package"], string> = {
  server: "Frizz",
  shell: "npx frizz",
}

const STANDING_LABEL: Record<Exclude<ReleaseStanding, "none">, string> = {
  installed: "Installed",
  available: "Available",
}

function Release({ entry, standing }: { entry: ChangelogEntry; standing: ReleaseStanding }) {
  // mdToHtml, not useMarkdownHtml: that hook prefetches a hover card for every PR and commit the HTML
  // links, and a page of release notes links hundreds (about 400 GitHub lookups on one open). The links
  // themselves are full URLs; `githubRepo` only resolves a bare `#123` to the right repository.
  const html = useMemo(() => mdToHtml(demoteHeadings(entry.body), { document: true, githubRepo: CHANGELOG_REPO }), [entry.body])
  const inner = useInnerHtml(html)
  const published = new Date(entry.publishedAt)
  return (
    <section data-release={entryKey(entry)} className="scroll-mt-4 border-b border-border/60 pb-5 pt-1 mb-5 last:mb-0 last:border-b-0">
      <header className="mb-2 flex items-baseline gap-2">
        <a href={entry.url} target="_blank" rel="noreferrer" className="flex min-w-0 items-baseline gap-1.5 text-fg hover:underline">
          <span className="text-[17px] font-semibold tracking-[-0.015em]">{PACKAGE_LABEL[entry.package]}</span>
          <span className="font-mono text-[14px] tabular-nums text-muted">{entry.version}</span>
        </a>
        {standing !== "none" && (
          <span
            data-release-standing={standing}
            className={`shrink-0 self-center rounded-full border px-1.5 pb-px text-[10px] font-medium leading-[13px] ${standing === "available" ? "border-accent/50 text-accent" : "border-border-strong text-muted"}`}
          >
            {STANDING_LABEL[standing]}
          </span>
        )}
        <time dateTime={entry.publishedAt} className="ml-auto shrink-0 text-[12px] tabular-nums text-muted">
          {Number.isNaN(published.getTime()) ? entry.publishedAt : DATE.format(published)}
        </time>
      </header>
      {entry.body ? <div className="md-body" dangerouslySetInnerHTML={inner} /> : <p className="text-[13px] text-muted">No notes for this release.</p>}
    </section>
  )
}
