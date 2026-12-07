import type { ReactNode, Ref } from "react"
import { PACKAGE_LABEL, type ChangelogNav, type Product } from "../lib/changelogNav.ts"
import { Bone, useSkeletonReveal } from "./Skeleton.tsx"
import { SegmentedControl } from "./ui/SegmentedControl.tsx"

// A SHEET THAT IS STILL READING DRAWS WHAT IT WILL SHOW (2026-12-04). A thread's document, a local file and
// the changelog were the last waits that drew the Frizz mark writing itself in the middle of the sheet, once a
// thread and a board drew their own shapes (ThreadSkeleton.tsx, BoardSkeleton.tsx). Each now draws the first
// lines of what is coming in the type it will be set in: a document's headings and paragraphs under the real
// `.md-body` rules, a source file's lines under the source view's type, the changelog's rows and a release's
// page under the classes ChangelogDrawer.tsx draws them with (CHANGELOG_CLASS). What needs no data is drawn
// for real: the sheet's header, and the changelog's package switch. This module stays clear of the Markdown
// pipeline, highlight.js and ChangelogDrawer.tsx, so the main chunk can hold the changelog's fallback
// (lazySurfaces.tsx).

/** A list or a page of placeholders fades out toward its foot, so it never ends on a cut line. */
const FADES_OUT = "[mask-image:linear-gradient(to_bottom,black_55%,transparent)]"

/** One line of text: the line box its element's own type sets, holding a bone 0.7× its font size tall. */
function Line({ width, inset, className = "" }: { width: string; inset?: string; className?: string }) {
  return (
    <span className={`flex h-[1lh] items-center ${className}`} style={inset ? { paddingLeft: inset } : undefined}>
      <Bone className="h-[0.7em] max-w-full rounded-full" style={{ width }} />
    </span>
  )
}

/** A block of a document: its element, and the width of each of its lines (of a list, each of its items). */
type DocumentBlock = { tag: "h1" | "h2" | "h3" | "p" | "ul"; lines: readonly string[] }

/** A Markdown document's first blocks, each a line's width at a time: a title, then sections of prose. */
const DOCUMENT_BLOCKS: readonly DocumentBlock[] = [
  { tag: "h1", lines: ["46%"] },
  { tag: "p", lines: ["97%", "93%", "61%"] },
  { tag: "h2", lines: ["28%"] },
  { tag: "p", lines: ["95%", "89%", "96%", "42%"] },
  { tag: "h2", lines: ["34%"] },
  { tag: "p", lines: ["92%", "71%"] },
]

/** A release's notes, which open on their summary and run on in sections of bullets (Added, Fixed, Faster),
 *  each section an h3 once the page sets the notes as a document under its own title (ChangelogDrawer.tsx). */
const RELEASE_BLOCKS: readonly DocumentBlock[] = [
  { tag: "p", lines: ["96%", "54%"] },
  { tag: "h3", lines: ["12%"] },
  { tag: "ul", lines: ["88%", "72%", "81%"] },
  { tag: "h3", lines: ["14%"] },
  { tag: "ul", lines: ["77%", "63%"] },
]

/** Real headings, paragraphs and lists, so `.md-body` sets every margin, line, indent and the h2's rule as it
 *  will for the document. A list keeps its indent and draws no bullets: the bones stand for the items. Hidden
 *  whole: a screen reader would otherwise find a heading with nothing in it. */
function DocumentBones({ blocks = DOCUMENT_BLOCKS }: { blocks?: readonly DocumentBlock[] }) {
  return (
    <div aria-hidden className="md-body">
      {blocks.map(({ tag, lines }, i) => {
        // Inline, because `.md-body ul` is unlayered CSS and outranks any utility.
        if (tag === "ul") return <ul key={i} style={{ listStyle: "none" }}>{lines.map((width, j) => <li key={j}><Line width={width} /></li>)}</ul>
        const Tag = tag
        return <Tag key={i}>{lines.map((width, j) => <Line key={j} width={width} />)}</Tag>
      })}
    </div>
  )
}

/** A Markdown document on its way: a thread's document, a local file's rendered view. It draws no padding of
 *  its own; the sheet's scroller pads it, as it pads the document. */
export function DocumentSkeleton({ label }: { label: string }) {
  const reveal = useSkeletonReveal(label)
  return (
    <div role="status" aria-label={label} data-document-skeleton className={`skeleton-reveal ${FADES_OUT}`} style={reveal}>
      <DocumentBones />
    </div>
  )
}

/** A PDF on its way: a page in a letter page's shape at the sheet's width, its first lines as bones. The
 *  browser's own viewer only mounts once the file's read lands (MarkdownDrawer.tsx PdfView), so until then
 *  this is the reader's only sign of the wait; the viewer draws its own from there. */
export function PdfSkeleton({ label }: { label: string }) {
  const reveal = useSkeletonReveal(label)
  return (
    <div role="status" aria-label={label} data-pdf-skeleton className={`skeleton-reveal ${FADES_OUT}`} style={reveal}>
      <div className="aspect-[8.5/11] w-full rounded-sm border border-border px-[8%] py-[9%]">
        <DocumentBones />
      </div>
    </div>
  )
}

/** The type of a file's source view, shared by its `<pre>` (MarkdownDrawer, FileViewerPanel) and its placeholder. */
export const SOURCE_TYPE_CLASS = "font-mono-keep text-[12px] leading-5"

/** A source file's top, a line at a time: [indent, width], both in characters. A width of 0 is a blank line. */
const SOURCE_LINES: readonly (readonly [indent: number, width: number])[] = [
  [0, 31], [0, 38], [0, 26], [0, 0],
  [0, 44], [0, 0],
  [0, 33], [2, 40], [2, 24], [4, 36], [2, 2], [2, 29], [0, 2], [0, 0],
  [0, 41], [0, 35],
]

/** A file's source view on its way, under the type its `<pre>` sets. */
export function SourceSkeleton({ label }: { label: string }) {
  const reveal = useSkeletonReveal(label)
  return (
    <div role="status" aria-label={label} data-source-skeleton className={`skeleton-reveal ${SOURCE_TYPE_CLASS} ${FADES_OUT}`} style={reveal}>
      {SOURCE_LINES.map(([indent, width], i) => <Line key={i} width={`${width}ch`} inset={`${indent}ch`} />)}
    </div>
  )
}

/** What a screen reader hears while the changelog is read, and the clock its placeholders share: the chunk's
 *  fallback hands over to the view's own wait without starting its fade again. */
const CHANGELOG_LOADER_LABEL = "Loading changelog"

/** The changelog's parts, drawn by ChangelogDrawer.tsx and by their placeholders here, so the two stand on
 *  the same pixels. Each is the part's box and type; the real part adds its ink and its states. */
export const CHANGELOG_CLASS = {
  /** The list's body (its package switch, then its rows), and a release's page. */
  page: "px-5 pb-5 pt-3 phone:px-4",
  list: "mt-2",
  row: "border-b border-border/60 last:border-b-0",
  rowBox: "-mx-2 flex w-[calc(100%+16px)] items-center gap-2 px-2 py-2.5 phone:py-3",
  version: "text-[13.5px] font-semibold tabular-nums phone:text-[16px]",
  date: "text-[12px] tabular-nums phone:text-[13.5px]",
  summary: "mt-0.5 text-[12.5px] leading-[1.45] phone:text-[14px]",
  /** A release page's line above its notes: its standing, its date and its GitHub link. */
  meta: "mb-3 flex items-baseline gap-2 text-[12px] phone:text-[13.5px]",
} as const

/** The changelog's scroll, the list's or a release's. `view` names which (ChangelogView resets to its top
 *  when it changes). Shared with the chunk's fallback so the two lay the list out alike. */
export function ChangelogScroller({ view, ref, children }: { view: string; ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <div ref={ref} data-scroll-view={view} data-changelog className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {children}
    </div>
  )
}

const PRODUCT_OPTIONS = [
  { value: "server", label: PACKAGE_LABEL.server },
  { value: "shell", label: PACKAGE_LABEL.shell },
] as const

/** Which package's releases the list shows. It needs no data, so it is drawn for real while the rows are read. */
export function ChangelogPackageSwitch({ product, onChange }: { product: Product; onChange: (product: Product) => void }) {
  return <SegmentedControl label="Package" value={product} options={PRODUCT_OPTIONS} onChange={onChange} size="auto" className="w-full" />
}

/** The list's placeholder rows, each [version, date, summary lines]: widths in characters for the version
 *  and the date, as a share of the row for the summary, which runs to two lines at most. */
const RELEASE_ROWS: readonly (readonly [version: string, date: string, summary: readonly string[]])[] = [
  ["5.6ch", "4.6ch", ["94%", "58%"]],
  ["5.6ch", "4.2ch", ["88%"]],
  ["5.6ch", "5.4ch", ["96%", "71%"]],
  ["4.9ch", "5.6ch", ["83%", "46%"]],
  ["5.6ch", "5.2ch", ["91%"]],
  ["5.6ch", "5.6ch", ["97%", "64%"]],
  ["4.9ch", "5ch", ["79%", "52%"]],
]

/** The list's rows on their way, in the list's place under the real package switch. */
export function ReleaseListSkeleton() {
  const reveal = useSkeletonReveal(CHANGELOG_LOADER_LABEL)
  return (
    <div role="status" aria-label={CHANGELOG_LOADER_LABEL} data-release-list-skeleton className={`${CHANGELOG_CLASS.list} skeleton-reveal ${FADES_OUT}`} style={reveal}>
      {RELEASE_ROWS.map(([version, date, summary], i) => (
        <div key={i} className={CHANGELOG_CLASS.row}>
          <div className={CHANGELOG_CLASS.rowBox}>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className={CHANGELOG_CLASS.version}><Line width={version} /></span>
                <span className={`${CHANGELOG_CLASS.date} ml-auto`}><Line width={date} /></span>
              </div>
              <div className={CHANGELOG_CLASS.summary}>{summary.map((width, j) => <Line key={j} width={width} />)}</div>
            </div>
            {/* The chevron's 16px, so the text runs as wide as a real row's. */}
            <span className="size-4 shrink-0" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** A release's page on its way: its date and its GitHub link above its notes. */
export function ReleasePageSkeleton() {
  const reveal = useSkeletonReveal(CHANGELOG_LOADER_LABEL)
  return (
    <div role="status" aria-label={CHANGELOG_LOADER_LABEL} data-release-skeleton className={`${CHANGELOG_CLASS.page} skeleton-reveal ${FADES_OUT}`} style={reveal}>
      <div className={CHANGELOG_CLASS.meta}>
        <Line width="11ch" />
        <Line width="12ch" className="ml-auto" />
      </div>
      <DocumentBones blocks={RELEASE_BLOCKS} />
    </div>
  )
}

/** The changelog while its code is on its way (lazySurfaces.tsx): the list under its real package switch, or
 *  a release's page, where ChangelogView will draw them. */
export function ChangelogSkeleton({ nav }: { nav: ChangelogNav }) {
  return (
    <ChangelogScroller view={nav.release ?? nav.product}>
      {nav.release ? (
        <ReleasePageSkeleton />
      ) : (
        <div className={CHANGELOG_CLASS.page}>
          {/* Drawn for real but inert: the view replaces this tree when its code lands, so a switch that could
              take focus here would drop it at the hand-over. */}
          <div inert>
            <ChangelogPackageSwitch product={nav.product} onChange={nav.setProduct} />
          </div>
          <ReleaseListSkeleton />
        </div>
      )}
    </ChangelogScroller>
  )
}
