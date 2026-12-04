import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowUpRight, ChevronRight } from "lucide-react"
import { CHANGELOG_REPO, type ChangelogEntry } from "@frizz/shared"
import { rpc } from "../api/rpc.ts"
import { useSupervisorStatus } from "../api/supervisorStatus.ts"
import { changelogQueryKey, entryKey, neighbors, plainSummary, releaseInstant, releaseNotes, releaseStanding, releaseWhen, type ReleaseStanding } from "../lib/changelog.ts"
import { useInnerHtml } from "../lib/innerHtml.ts"
import { useNowMs } from "../lib/liveClock.ts"
import { useIsMobile } from "../lib/mobile.ts"
import { BackStep } from "../lib/backDismiss.ts"
import { PACKAGE_LABEL, releaseTitle, useChangelogNav, type ChangelogNav, type Product } from "../lib/changelogNav.ts"
import { mdToHtml } from "../lib/markdown.ts"
import { Sheet } from "./ui/Sheet.tsx"
import { SheetHeader } from "./ui/SheetHeader.tsx"
import { FrizzLoader } from "./FrizzLoader.tsx"
import { SegmentedControl } from "./ui/SegmentedControl.tsx"

/**
 * FRIZZ'S RELEASE NOTES, IN FRIZZ (2026-12-03). The server reads them from the project's GitHub releases
 * and caches them (server/src/changelog.ts). Two levels, as a phone's Settings pages are: the releases of
 * one package as a list, a line each, and one release's notes on a page of its own. All of them on one
 * scroll ran past a hundred pages of notes, each with its commit list, and finding one version meant
 * scrolling for it.
 *
 * The list is split by package. The server (what Update installs) and the `npx frizz` command are released
 * on their own clocks and mostly carry the same changes, so read together each change appeared twice.
 *
 * Opened from the toast an update leaves and ⌘K as this sheet, and from the phone's Settings as a page
 * inside Settings (SettingsDrawer.tsx), so its way back leads there. `at` opens one release's page.
 */
export function ChangelogDrawer({ id, at, depth, widthDepth }: { id: number; at?: string; depth: number; widthDepth: number }) {
  const nav = useChangelogNav(at)
  const phone = useIsMobile()
  return (
    <Sheet id={id} depth={depth} widthDepth={widthDepth}>
      {(close) => (
        <>
          <SheetHeader title={nav.release ? releaseTitle(nav.release) : "Changelog"} back={!!nav.release} onClose={nav.release ? nav.back : close} />
          <ChangelogView nav={nav} />
          {phone ? <div aria-hidden className="shrink-0" style={{ height: "env(safe-area-inset-bottom)" }} /> : null}
        </>
      )}
    </Sheet>
  )
}

const PRODUCT_OPTIONS = [
  { value: "server", label: PACKAGE_LABEL.server },
  { value: "shell", label: PACKAGE_LABEL.shell },
] as const

/** The changelog's own scroll: the list, or one release. It fills the rest of its host's column. */
export function ChangelogView({ nav }: { nav: ChangelogNav }) {
  const listed = useQuery({ queryKey: changelogQueryKey, queryFn: () => rpc.changelog(), staleTime: 60_000 })
  // The update toast opens the release it landed on, and the notes are published after npm serves it: an
  // update taken at once can land before the server's hour-fresh cache knows that release. Asking for it by
  // name (`want`) refetches early, throttled on the server, as the update popover's line does.
  const missing = nav.release?.startsWith("server@") && listed.data && !listed.data.entries.some((candidate) => entryKey(candidate) === nav.release)
    ? nav.release.slice("server@".length)
    : undefined
  const wanted = useQuery({ queryKey: [...changelogQueryKey, { want: missing }], queryFn: () => rpc.changelog({ want: missing }), enabled: missing !== undefined, retry: false })
  // What that look found becomes the list's answer too, so the release stays listed after its page closes.
  const queryClient = useQueryClient()
  useEffect(() => {
    if (wanted.data) queryClient.setQueryData(changelogQueryKey, wanted.data)
  }, [queryClient, wanted.data])
  const changelog = listed
  const status = useSupervisorStatus().data
  // The by-name look's answer first: it reaches the list's cache only in an effect, and the page must not
  // read the older list in between and decide the release is missing.
  const entries = (wanted.data ?? changelog.data)?.entries ?? []
  const entry = nav.release ? entries.find((candidate) => entryKey(candidate) === nav.release) : undefined
  const phone = useIsMobile()
  const scroller = useRef<HTMLDivElement>(null)
  // A release's page opens at its top, and the list keeps its place across one: back lands where the reader
  // left it. A package switch starts its list at the top.
  const listTop = useRef(0)

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    el.scrollTop = nav.release ? 0 : listTop.current
  }, [nav.release, nav.product])

  // A release asked for by name that the changelog does not have, once the server has looked: its notes are
  // not published yet. That is the common case for the update toast's "What's new", since the notes follow
  // npm serving the version, which is also what offers the update. So the sheet goes back to the list and
  // says so there, rather than holding the reader on an empty page.
  const [unpublished, setUnpublished] = useState<string | null>(null)
  const asking = missing !== undefined && wanted.isFetching
  useEffect(() => {
    if (!nav.release || entry || !listed.data || asking || (missing !== undefined && !wanted.isFetched)) return
    setUnpublished(nav.release)
    nav.back()
  }, [nav, entry, listed.data, asking, missing, wanted.isFetched])

  const open = (key: string) => {
    if (!nav.release) listTop.current = scroller.current?.scrollTop ?? 0
    setUnpublished(null)
    nav.open(key)
  }
  const switchProduct = (product: Product) => {
    listTop.current = 0
    nav.setProduct(product)
  }

  const note = changelog.data?.error

  return (
    <div ref={scroller} data-scroll-view={nav.release ?? nav.product} data-changelog className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {/* A release's page is a step of its own on a phone, so Back returns to the list as its ‹ does. Older
          and Newer move within the step: Back from any of them is the list. */}
      {nav.release ? <BackStep enabled={phone} onBack={nav.back} /> : null}
      {changelog.isLoading ? (
        <Loading />
      ) : changelog.error ? (
        <Notice danger>Couldn’t load the changelog: {(changelog.error as Error).message}</Notice>
      ) : entries.length === 0 ? (
        <Notice>{changelog.data?.error ?? "No releases yet."}</Notice>
      ) : nav.release ? (
        entry ? <ReleasePage entry={entry} entries={entries} standing={releaseStanding(entry, status)} onOpen={open} /> : <Loading />
      ) : (
        <div className="px-5 pb-5 pt-3 phone:px-4">
          {unpublished ? <p data-changelog-unpublished className="mb-3 text-[13px] text-muted">{`The notes for ${releaseTitle(unpublished)} aren’t published yet.`}</p> : null}
          <SegmentedControl label="Package" value={nav.product} options={PRODUCT_OPTIONS} onChange={switchProduct} size="auto" className="w-full" />
          <ul data-changelog-list className="mt-2">
            {entries.filter((candidate) => candidate.package === nav.product).map((candidate) => (
              <ReleaseRow key={entryKey(candidate)} entry={candidate} standing={releaseStanding(candidate, status)} onOpen={open} />
            ))}
          </ul>
          {note ? <p className="mt-3 text-center text-[12px] text-muted-60 phone:text-[13px]">{note}</p> : null}
        </div>
      )}
    </div>
  )
}

// The house loader, at a sheet's size, centered on the sheet as a thread's is (ThreadSheet.tsx). It fades in
// only once the wait has lasted 250ms, so the list the server already holds opens with no flash of it.
function Loading() {
  return (
    <div data-changelog-loading className="flex h-full items-center justify-center">
      <FrizzLoader label="Loading changelog" size={40} />
    </div>
  )
}

function Notice({ children, danger = false }: { children: React.ReactNode; danger?: boolean }) {
  return <div className={`px-5 py-4 text-[13px] ${danger ? "text-danger-90" : "text-muted"}`}>{children}</div>
}

function ReleaseTime({ iso, full = false, className }: { iso: string; full?: boolean; className?: string }) {
  const nowMs = useNowMs()
  return <time dateTime={iso} title={releaseInstant(iso)} className={className}>{releaseWhen(iso, nowMs, full)}</time>
}

const STANDING_LABEL: Record<Exclude<ReleaseStanding, "none">, string> = {
  installed: "Installed",
  available: "Available",
}

// Placed by ink, read off 8x pixels in sans (2026-12-02). A 14px line centers the label in its 16px pill
// (a 13px line over 1px of padding sat it 0.56px high). Centered on a list row's line box, the pill sat
// 0.75px low of the version's figures, so the row lifts it (`lift`); beside a release page's date it reads
// 0.25px low and stays.
function Standing({ standing, lift = false }: { standing: ReleaseStanding; lift?: boolean }) {
  if (standing === "none") return null
  return (
    <span
      data-release-standing={standing}
      className={`shrink-0 self-center rounded-full border px-1.5 text-[10px] font-medium leading-[14px] ${lift ? "-translate-y-[0.75px]" : ""} ${standing === "available" ? "border-accent/50 text-accent" : "border-border-strong text-muted"}`}
    >
      {STANDING_LABEL[standing]}
    </span>
  )
}

function ReleaseRow({ entry, standing, onOpen }: { entry: ChangelogEntry; standing: ReleaseStanding; onOpen: (key: string) => void }) {
  return (
    <li className="border-b border-border/60 last:border-b-0">
      <button
        type="button"
        data-changelog-row={entryKey(entry)}
        onClick={() => onOpen(entryKey(entry))}
        className="-mx-2 flex w-[calc(100%+16px)] items-center gap-2 rounded-md px-2 py-2.5 text-left outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-focus-ink-60 phone:py-3 phone:active:bg-hover"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="text-[13.5px] font-semibold tabular-nums text-fg phone:text-[16px]">{entry.version}</span>
            <Standing standing={standing} lift />
            <ReleaseTime iso={entry.publishedAt} className="ml-auto shrink-0 text-[12px] tabular-nums text-muted phone:text-[13.5px]" />
          </div>
          {entry.summary ? <p className="mt-0.5 line-clamp-2 text-[12.5px] leading-[1.45] text-muted phone:text-[14px]">{plainSummary(entry.summary)}</p> : null}
        </div>
        <ChevronRight aria-hidden size={16} className="shrink-0 text-muted-60" />
      </button>
    </li>
  )
}

// The "opens elsewhere" arrow, as GithubPickerModal's repository link draws it: 1em, its ink (the middle 10 of
// 24 units) centered on the label's capitals by the cap-band correction, and its 7-unit empty sides pulled in so
// the gap-1 is the ink distance from the label and nothing pads the column's right edge.
const EXTERNAL_MARK = "-mx-[0.29em] size-[1em] shrink-0 self-baseline translate-y-[calc(0.5em_-_0.5cap)]"

function ReleasePage({ entry, entries, standing, onOpen }: { entry: ChangelogEntry; entries: readonly ChangelogEntry[]; standing: ReleaseStanding; onOpen: (key: string) => void }) {
  // mdToHtml, not useMarkdownHtml: that hook prefetches a hover card for every PR and commit the HTML
  // links, and one release's notes link dozens. `githubRepo` only resolves a bare `#123` to the right
  // repository; the notes' own links are full URLs.
  const html = useMemo(() => mdToHtml(releaseNotes(entry.body), { document: true, githubRepo: CHANGELOG_REPO }), [entry.body])
  const inner = useInnerHtml(html)
  const { older, newer } = neighbors(entries, entry)
  return (
    <article data-release={entryKey(entry)} className="px-5 pb-5 pt-3 phone:px-4">
      <div className="mb-3 flex items-baseline gap-2 text-[12px] text-muted phone:text-[13.5px]">
        <Standing standing={standing} />
        <ReleaseTime iso={entry.publishedAt} full className="tabular-nums" />
        <a
          href={entry.url}
          target="_blank"
          rel="noreferrer noopener"
          data-release-github
          className="group relative ml-auto inline-flex shrink-0 items-baseline gap-1 text-muted outline-none hover:text-fg focus-visible:text-fg after:absolute after:-inset-x-2 after:-inset-y-2.5 after:content-[''] phone:active:text-fg"
        >
          <span className="underline-offset-2 group-hover:underline group-focus-visible:underline">View on GitHub</span>
          <ArrowUpRight aria-hidden="true" className={EXTERNAL_MARK} />
        </a>
      </div>
      {entry.body ? <div className="md-body" dangerouslySetInnerHTML={inner} /> : null}
      <nav aria-label="Other releases" className="mt-6 grid grid-cols-2 gap-2 border-t border-border/60 pt-4">
        {older ? <StepButton entry={older} label="Older" onOpen={onOpen} /> : <span />}
        {newer ? <StepButton entry={newer} label="Newer" onOpen={onOpen} end /> : <span />}
      </nav>
    </article>
  )
}

function StepButton({ entry, label, onOpen, end = false }: { entry: ChangelogEntry; label: string; onOpen: (key: string) => void; end?: boolean }) {
  return (
    <button
      type="button"
      data-changelog-step={label.toLowerCase()}
      onClick={() => onOpen(entryKey(entry))}
      className={`flex flex-col rounded-md border border-border-strong px-3 py-2 outline-none hover:bg-hover focus-visible:ring-1 focus-visible:ring-focus-ink-60 phone:active:bg-hover ${end ? "items-end text-right" : "items-start text-left"}`}
    >
      <span className="text-[11px] text-muted phone:text-[12.5px]">{label}</span>
      <span className="text-[13px] font-medium tabular-nums text-fg phone:text-[15px]">{entry.version}</span>
    </button>
  )
}
