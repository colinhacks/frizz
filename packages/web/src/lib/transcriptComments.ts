import { contextDisplayPath } from "./composerContext.ts"
import { diffLines } from "./diff/diff.ts"
import { joinComposerValue, splitComposerValue } from "./imagePaths.ts"

// INLINE COMMENTS ON THE TRANSCRIPT. Select a passage of something the agent said, leave a comment on
// it, and the comment waits as PENDING, drawn as a highlight over its passage. The next send carries
// every pending comment in the one message: the prompt box's words as a note on top, then each comment
// under a blockquote of the passage it is about, in transcript order (maintainer 2026-10-01). The design was settled on two mockup sheets that day
// (ae33ed51b and 72f2176c3, deleted with the other mockups in c4c5eb816): a soft yellow highlight, the
// words in a popover on hover, and the count on the line above the prompt box.
//
// This file is the half with no React in it: what a comment is, where its passage is in the page, and
// the text a send carries. components/TranscriptComments.tsx draws it.
//
// AN ANCHOR IS CHARACTER OFFSETS over one agent message's prose: the text nodes inside its `.md-body`
// blocks, in document order, controls left out (`commentTextNodes`). The prose is HTML React owns, so a
// comment never splices an element into it (a <mark> would be torn out on the next render): the page
// paints a Range over the text that is already there, through the CSS Custom Highlight API. The quote
// rides along with the offsets, so an anchor that no longer lands on its words (the message re-rendered
// differently, a card above it in the same message changed its text) is found again by its words, and
// a passage that is gone altogether still goes out with its quote.
//
// A COMMENT ON THE LINES OF AN EDIT is the same record with a `diff` beside it (click a line number in an
// Edit card, shift-click for a range, or select code and press ⌘I). `start`/`end` are
// then ROW indexes into that edit's rows as the card draws them (DiffBlock), `quote` is the location the
// send names (`Your edit to <path>, lines 41-43`), and `diff` holds the rows themselves with the file's
// line numbers. A superset rather than a second kind, on purpose: an older tab with this thread open reads
// the list with an `isComment` that knows nothing of `diff`, and it keeps whatever passes its checks
// through its read-modify-write, sending the location as a quote, where a record it did not recognize
// would have been dropped on its next write.
//
// A COMMENT ON AN HTML PAGE the agent linked is the same record too, with a `page` beside it (written on the
// page itself, components/PageFeedbackPage.tsx). So the thread's one count, one send and one restore carry it
// with the rest, and an older tab keeps it as it keeps a `diff`. `sourceId` names the page rather than a
// message, `start`/`end` are offsets into the page's text, and `quote` is the passage, or the words of the
// element pointed at. What a feedback box on the page holds is one as well: the box is its passage, and its
// value is the comment's text.

export interface TranscriptComment {
  id: string
  /** The `sourceId` of the agent message the passage is in (its `data-frizz-msg`). */
  sourceId: string
  /** Offsets into that message's prose text (`messageProseText`), end exclusive. For a comment on an
   *  edit's lines, the rows (`data-diff-row`), end exclusive. */
  start: number
  end: number
  /** The passage, whitespace collapsed to single spaces: what the send quotes. For a comment on an
   *  edit's lines, its location (`diffLocationLabel`). */
  quote: string
  /** The human's words about it. */
  text: string
  /** Set for a comment on the lines of an Edit card's diff. */
  diff?: DiffAnchor
  /** Set for a comment on an HTML page. Never beside `diff`. */
  page?: PageAnchor
  /** Set for a suggested change to a diagram the message drew. Never beside `diff` or `page`. */
  diagram?: DiagramAnchor
}

/** A diagram the human edited: the message keeps its own, and the send carries the difference. */
export interface DiagramAnchor {
  /** The source as the agent wrote it, which is also what finds the diagram on the page. */
  source: string
  /** The source as the human left it. */
  edited: string
  /** How many characters of the message's prose come before it (`inTranscriptOrder`). */
  at?: number
  /** Which one it is among the message's diagrams with this very source, from 0. Absent for the first. */
  copy?: number
}

/** Where on a page a comment is, in what the page's own script needs to find it again (server page-bridge.ts). */
export interface PageAnchor {
  /** The page's file, absolute. */
  path: string
  /** The file as the send names it: relative to the project where it is inside it. */
  file: string
  kind: "text" | "element" | "field"
  selector: string
  /** The element's tag, for one that was pointed at. */
  tag?: string
  /** The heading the place reads under. */
  heading?: string
  /** The words either side of a passage, which tell two of the same apart. */
  prefix?: string
  suffix?: string
  /** A feedback box's name, and what its controls hold, for the page to put back after a reload. */
  field?: string
  state?: string
}

/** The `sourceId` of every comment on one page. */
export const pageSourceId = (path: string): string => `page:${path}`

export type DiffSign = "+" | "-" | " "

/** One row of an edit, as a comment quotes it: the file's numbers where the edit knew where it was. */
export interface DiffCommentLine {
  sign: DiffSign
  text: string
  oldLine?: number
  newLine?: number
}

export interface DiffAnchor {
  /** The edit the rows are in (`diffEditKey`), stamped on its group in the card as `data-diff-edit`. */
  editKey: string
  /** The file, as the edit names it. */
  file: string
  /** The commented rows, in order. */
  lines: DiffCommentLine[]
  /** The edit's place among its message's edits, and how many characters of the message's prose come
   *  before it: where the comment goes among the others on that message (`inTranscriptOrder`). */
  order?: number
  at?: number
}

/** Collapse a passage's whitespace the way its quote is stored, so a quote matches the page it came from. */
export function normalizePassage(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

// ── storage: one JSON list per thread, in the draft store (lib/drafts.ts) ───────────────────────────────
// Kept with the prompt box's own draft, so pending comments outlive closing the drawer, a reload and a
// browser restart, and show in every tab with that thread open, exactly as the typed words do.

function isComment(value: unknown): value is TranscriptComment {
  if (!value || typeof value !== "object") return false
  const c = value as Record<string, unknown>
  return (
    typeof c.id === "string" && typeof c.sourceId === "string" && typeof c.quote === "string" && typeof c.text === "string" &&
    Number.isInteger(c.start) && Number.isInteger(c.end) && (c.start as number) >= 0 && (c.end as number) > (c.start as number) &&
    (c.diff === undefined || isDiffAnchor(c.diff, (c.end as number) - (c.start as number))) &&
    (c.page === undefined || (c.diff === undefined && isPageAnchor(c.page))) &&
    (c.diagram === undefined || (c.diff === undefined && c.page === undefined && isDiagramAnchor(c.diagram)))
  )
}

function isDiagramAnchor(value: unknown): value is DiagramAnchor {
  if (!value || typeof value !== "object") return false
  const d = value as Record<string, unknown>
  return typeof d.source === "string" && typeof d.edited === "string" && [d.at, d.copy].every((n) => n === undefined || Number.isInteger(n))
}

function isPageAnchor(value: unknown): value is PageAnchor {
  if (!value || typeof value !== "object") return false
  const p = value as Record<string, unknown>
  const optional = [p.tag, p.heading, p.prefix, p.suffix, p.field, p.state]
  return (
    typeof p.path === "string" && typeof p.file === "string" && typeof p.selector === "string" &&
    (p.kind === "text" || p.kind === "element" || (p.kind === "field" && typeof p.field === "string")) &&
    optional.every((v) => v === undefined || typeof v === "string")
  )
}

const optionalLine = (n: unknown) => n === undefined || (Number.isInteger(n) && (n as number) > 0)
function isDiffAnchor(value: unknown, rows: number): value is DiffAnchor {
  if (!value || typeof value !== "object") return false
  const d = value as Record<string, unknown>
  return (
    typeof d.editKey === "string" && typeof d.file === "string" && Array.isArray(d.lines) && d.lines.length === rows &&
    d.lines.every((l) => l && typeof l === "object" && (l.sign === "+" || l.sign === "-" || l.sign === " ") && typeof l.text === "string" && optionalLine(l.oldLine) && optionalLine(l.newLine)) &&
    (d.order === undefined || Number.isInteger(d.order)) && (d.at === undefined || Number.isInteger(d.at))
  )
}

export function parseStoredComments(raw: string): TranscriptComment[] {
  if (!raw) return []
  try {
    const value: unknown = JSON.parse(raw)
    return Array.isArray(value) ? value.filter(isComment) : []
  } catch {
    return []
  }
}

export function serializeStoredComments(comments: readonly TranscriptComment[]): string {
  return comments.length ? JSON.stringify(comments) : ""
}

/**
 * Transcript order: by the position of each comment's message in the list the surface draws, then by
 * where in the message its passage starts. A comment whose message is not in the list (paged out, or a
 * message the transcript no longer draws) keeps its place after the ones that are, in the order written.
 * A page's comments come last, page by page, in the order they stand on it.
 */
export function inTranscriptOrder(comments: readonly TranscriptComment[], messages: readonly { sourceId?: string }[]): TranscriptComment[] {
  const position = new Map<string, number>()
  messages.forEach((m, i) => {
    if (m.sourceId !== undefined && !position.has(m.sourceId)) position.set(m.sourceId, i)
  })
  const pages = [...new Set(comments.filter((c) => c.page).map((c) => c.sourceId))]
  const pageOf = (c: TranscriptComment) => (c.page ? pages.indexOf(c.sourceId) : -1)
  return comments
    .map((comment, written) => ({ comment, written, at: position.get(comment.sourceId) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => a.at - b.at || pageOf(a.comment) - pageOf(b.comment) || (a.comment.page ? a.comment.start - b.comment.start || a.written - b.written : a.at === Number.POSITIVE_INFINITY ? a.written - b.written : withinMessage(a.comment, b.comment) || a.written - b.written))
    .map(({ comment }) => comment)
}

/**
 * Two comments on one message, in the order the page draws them. A passage is at its prose offset. An
 * edit's lines are where the edit is: after the prose that comes before it (`at`, read off the page when
 * the comment was written), so ahead of a passage that starts right after it, then by the edit's place
 * among the message's edits and the row. Where that was not read, an edit's lines go after the prose.
 */
function withinMessage(a: TranscriptComment, b: TranscriptComment): number {
  const key = (c: TranscriptComment): [number, number, number, number] =>
    c.diff ? [c.diff.at ?? Number.POSITIVE_INFINITY, 0, c.diff.order ?? 0, c.start]
      : c.diagram ? [c.diagram.at ?? Number.POSITIVE_INFINITY, 0, 0, 0]
      : [c.start, 1, 0, 0]
  const x = key(a)
  const y = key(b)
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  }
  return 0
}

// ── the wire: what the worker reads ─────────────────────────────────────────────────────────────────────
// Plain text in one user message, so every backend carries it and an old client shows readable text: the
// note, then a header naming the count, then one block per comment — the passage as a blockquote (the
// quotation shape ⌘I's selected context already sends, lib/composerContext.ts), a blank line, and the
// comment. The transcript reads it back (`parseSentComments`) and draws it as quotes and comments.
//
// A comment on an edit's lines is a block of the same shape with the lines between the two: its location
// as the quote, ending in a colon (`> Your edit to src/a.ts, lines 41-43 (old 41-42):`), a blank line, the
// rows in a `diff` fence, a blank line, then the comment. The header stays word for word, so no message
// ever sent reads differently; a fence rather than more blockquote, because the `+`/`-` signs and the
// indentation are the point, and a fenced diff is what the worker itself writes.

//
// A comment on a page is a block whose first quote line is where it is (`> Your page plans/options.html,
// under “Option B”:`) and whose second is the passage, or neither passage nor element: a feedback box, whose
// value is the comment. A send holding one says so in its header, and no other message's header changes.

const HEADER_RE = /^Comments on your (?:earlier messages|earlier messages and pages|page) \((\d+)\), each under the passage it is about:$/
/** The location of a suggested change to a diagram, as `diagramLocationLabel` writes it. */
const DIAGRAM_LOCATION_RE = /^Your (?:.+ )?diagram(?:, copy (\d+))?, with the change suggested$/
export const isDiagramLocation = (quote: string): boolean => DIAGRAM_LOCATION_RE.test(quote)
/** Which of the message's identical diagrams a location names, from 0. */
export const diagramCopyOf = (quote: string): number => Number(DIAGRAM_LOCATION_RE.exec(quote)?.[1] ?? 1) - 1
/** The quote line of a comment carrying a diff: on an edit's lines, as `diffLocationLabel` writes it plus the
 *  colon, or on a diagram. */
const isDiffLocation = (line: string): boolean => /^Your edit to .+:$/.test(line) || (line.endsWith(":") && isDiagramLocation(line.slice(0, -1)))

/** The diagrams a change can be suggested on, by the keyword each opens with, and what its comment calls it.
 *  Visimer edits more; these are the two an agent draws most. */
const EDITABLE_DIAGRAMS = new Map([["flowchart", "flowchart"], ["graph", "flowchart"], ["sequenceDiagram", "sequence"]])
export const isEditableDiagram = (source: string): boolean => EDITABLE_DIAGRAMS.has(diagramKeyword(source))
/** The keyword a diagram's source opens with, past any front matter, directives and `%%` comments. */
export function diagramKeyword(source: string): string {
  const body = source.replace(/^\s*---\n[\s\S]*?\n---\s*\n/, "").split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("%%"))
  return body?.split(/[\s;:]/, 1)[0] ?? ""
}
export function diagramLocationLabel({ source, copy }: Pick<DiagramAnchor, "source" | "copy">): string {
  const name = EDITABLE_DIAGRAMS.get(diagramKeyword(source))
  return `Your ${name ? `${name} ` : ""}diagram${copy ? `, copy ${copy + 1}` : ""}, with the change suggested`
}
/** The whole source as one diff, so the agent has the new version complete and what changed in it. */
export function diagramDiff({ source, edited }: Pick<DiagramAnchor, "source" | "edited">): Pick<DiffCommentLine, "sign" | "text">[] {
  const rows = (text: string) => text.replace(/\n$/, "").split("\n")
  const before = rows(source)
  const after = rows(edited)
  return diffLines(before, after).map((op) => op.type === "add" ? { sign: "+", text: after[op.b!] } : { sign: op.type === "del" ? "-" : " ", text: before[op.a!] })
}

/** The first quote line of a comment on a page, as `pageLocationLabel` writes it plus the colon. */
const PAGE_LOCATION_RE = /^Your page (.+?)(?:, (?:under “(.+)”|at `(.+)`(?: under “(.+)”)?|feedback box “(.+)”))?:$/

export function commentsHeader(n: number, on: "messages" | "page" | "both" = "messages"): string {
  const what = on === "page" ? "page" : on === "both" ? "earlier messages and pages" : "earlier messages"
  return `Comments on your ${what} (${n}), each under the passage it is about:`
}

/** Where on a page a comment is, as the send names it. A passage is found by its words and its heading, an
 *  element that was pointed at by its selector, and a feedback box by the name its author gave it. */
export function pageLocationLabel(page: PageAnchor): string {
  const at = `Your page ${page.file}`
  const under = page.heading ? `under “${normalizePassage(page.heading)}”` : ""
  if (page.kind === "field") return `${at}, feedback box “${normalizePassage(page.field ?? "")}”`
  if (page.kind === "element") return `${at}, at \`${page.selector}\`${under && ` ${under}`}`
  return under ? `${at}, ${under}` : at
}

function quoted(passage: string): string {
  return normalizePassage(passage) ? `> ${normalizePassage(passage)}` : ">"
}

/**
 * Where an edit's commented rows are, as the send names it: `Your edit to <path>, lines 41-43`, the lines
 * of the file after the edit that the rows add or keep, and `…, old lines 41-42` only where every row is a
 * removed one, `line`/`old line` for one. A removed row among kept or added ones adds no `old` span: those
 * numbers name a file that no longer exists, the agent looks for the code where it is now, and the fence
 * under the location shows the removed rows anyway. With no file numbers (an edit whose record did not say
 * where it was), the path alone: the card draws no number then either (DiffBlock).
 */
export function diffLocationLabel(path: string, lines: readonly DiffCommentLine[]): string {
  const at = `Your edit to ${path}`
  const olds = lines.filter((l) => l.sign !== "+").map((l) => l.oldLine)
  const news = lines.filter((l) => l.sign !== "-").map((l) => l.newLine)
  if ([...olds, ...news].some((n) => n === undefined) || (!olds.length && !news.length)) return at
  const span = (word: string, ns: number[]) => (ns[0] === ns[ns.length - 1] ? `${word} ${ns[0]}` : `${word}s ${ns[0]}-${ns[ns.length - 1]}`)
  if (!news.length) return `${at}, old ${span("line", olds as number[])}`
  return `${at}, ${span("line", news as number[])}`
}

/**
 * The rows as a `diff` fence, one backtick longer than the longest run of them in the rows: a context row
 * of ```` is a valid closing fence, and would end the block where it stands.
 */
export function diffFence(lines: readonly Pick<DiffCommentLine, "sign" | "text">[]): string {
  const body = lines.map((l) => `${l.sign}${l.text}`)
  const longest = body.reduce((n, line) => Math.max(n, ...(line.match(/`+/g) ?? []).map((run) => run.length)), 0)
  const ticks = "`".repeat(Math.max(3, longest + 1))
  return [`${ticks}diff`, ...body, ticks].join("\n")
}

/** What a suggested change says when the human added no words: the picture is the comment. */
export const DIAGRAM_CHANGE_ONLY = "Change the diagram to match."

/** The comments as the worker reads them, or "" with none. */
export function commentsWireText(comments: readonly Pick<TranscriptComment, "quote" | "text" | "diff" | "page" | "diagram">[]): string {
  if (!comments.length) return ""
  const blocks = comments.map((c) => {
    if (c.diagram) return `> ${diagramLocationLabel(c.diagram)}:\n\n${diffFence(diagramDiff(c.diagram))}\n\n${c.text.trim() || DIAGRAM_CHANGE_ONLY}`
    if (c.diff) return `> ${normalizePassage(c.quote)}:\n\n${diffFence(c.diff.lines)}\n\n${c.text.trim()}`
    if (c.page) return `> ${pageLocationLabel(c.page)}:${c.page.kind !== "field" && normalizePassage(c.quote) ? `\n${quoted(c.quote)}` : ""}\n\n${c.text.trim()}`
    return `${quoted(c.quote)}\n\n${c.text.trim()}`
  })
  const pages = new Set(comments.filter((c) => c.page).map((c) => c.page!.path)).size
  const on = !pages ? "messages" : pages === 1 && comments.every((c) => c.page) ? "page" : "both"
  return `${commentsHeader(comments.length, on)}\n\n${blocks.join("\n\n")}`
}

/**
 * The prompt box's value with the comments added under its words and above any trailing attachment
 * lines, which other surfaces find by their trailing position (lib/imagePaths.ts). With no comments the
 * value comes back as it was; with no words, the comments are the whole message.
 */
export function buildMessageWithComments(value: string, comments: readonly Pick<TranscriptComment, "quote" | "text" | "diff" | "page" | "diagram">[]): string {
  const wire = commentsWireText(comments)
  if (!wire) return value
  const { prose, attachments } = splitComposerValue(value)
  const body = prose.trim() ? `${prose.trimEnd()}\n\n${wire}` : wire
  return joinComposerValue(body, attachments.map((attachment) => attachment.path))
}

export interface SentComment {
  /** The passage, or for a comment on an edit's lines its location (without the wire's colon). */
  quote: string
  text: string
  /** The rows of an edit the comment is on, as the fence carried them. */
  lines?: Pick<DiffCommentLine, "sign" | "text">[]
  /** Where on a page the comment is, as the send named it: `quote` is then the passage, or "" with none. */
  page?: Pick<PageAnchor, "file" | "heading" | "field"> & { selector?: string }
}

/**
 * A SENT message's comments, read back off the text `buildMessageWithComments` wrote: the note above
 * them (which may be empty) and each comment with its quote. Strict: anything that does not parse back
 * into exactly as many comments as its header says — a message that merely quotes the header, a comment
 * whose own words open a paragraph with `>` — returns null and keeps its plain-text rendering.
 */
export function parseSentComments(text: string): { note: string; items: SentComment[] } | null {
  const lines = text.split("\n")
  let at = -1
  let count = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = HEADER_RE.exec(lines[i])
    if (match && (i === 0 || lines[i - 1] === "")) {
      at = i
      count = Number(match[1])
      break
    }
  }
  if (at < 0 || count < 1) return null
  const note = lines.slice(0, at).join("\n").trimEnd()
  const rest = lines.slice(at + 1).join("\n")
  if (!rest.startsWith("\n> ") && !rest.startsWith("\n>\n")) return null
  // A block opens on a quote line right after a blank line. Split on that, not on every blank line, so a
  // comment of several paragraphs stays one comment.
  const blocks = rest.slice(1).split(/\n\n(?=>(?: |\n|$))/)
  const items: SentComment[] = []
  for (const block of blocks) {
    const blockLines = block.split("\n")
    let i = 0
    const quote: string[] = []
    for (; i < blockLines.length && blockLines[i].startsWith(">"); i++) quote.push(blockLines[i].replace(/^> ?/, ""))
    if (blockLines[i] !== "") return null
    // A comment on an edit's lines: its location, then the rows in a fence. No row opens with `>` or is
    // empty (each starts with its sign), so the split above never cuts one.
    const location = quote.join(" ").trim()
    const fence = isDiffLocation(location) ? /^(`{3,})diff$/.exec(blockLines[i + 1] ?? "") : null
    if (fence) {
      const close = blockLines.indexOf(fence[1], i + 2)
      if (close < 0 || blockLines[close + 1] !== "") return null
      const rows = blockLines.slice(i + 2, close)
      if (!rows.every((row) => row[0] === "+" || row[0] === "-" || row[0] === " ")) return null
      const comment = blockLines.slice(close + 2).join("\n").trim()
      if (!comment) return null
      items.push({ quote: location.slice(0, -1), text: comment, lines: rows.map((row) => ({ sign: row[0] as DiffSign, text: row.slice(1) })) })
      continue
    }
    const comment = blockLines.slice(i + 1).join("\n").trim()
    if (!comment) return null
    const onPage = PAGE_LOCATION_RE.exec(quote[0] ?? "")
    if (onPage) {
      const [, file, under, selector, elementUnder, field] = onPage
      items.push({ quote: quote.slice(1).join(" ").trim(), text: comment, page: { file, heading: under ?? elementUnder, selector, field } })
    }
    else items.push({ quote: location, text: comment })
  }
  if (items.length !== count) return null
  return { note, items }
}

// ── anchors in the page ─────────────────────────────────────────────────────────────────────────────────

/** Marks the root of an agent message whose prose takes comments (ChatView's assistant message). */
export const COMMENTABLE_ATTR = "data-commentable"
/** Marks the comment UI itself, whose text is never part of a passage. */
export const COMMENT_UI_ATTR = "data-comment-ui"

const SKIPPED = `button, [aria-hidden="true"], [${COMMENT_UI_ATTR}], .sr-only`

/**
 * The text nodes a message's anchors count over: its prose, less the controls drawn inside it.
 *
 * Only what the message itself hides is skipped. A modal dialog hides the rest of the page while it is open
 * (Radix's `hideOthers`, from the `aria-hidden` package): the app root, an ancestor of every message, takes
 * `aria-hidden="true"`. The prose under it is still the transcript, and the phone's comment sheet is such a
 * dialog. Counting that ancestor, a passage resolved to nothing while the sheet was open, so neither the
 * passage being written on nor the comment Add comment left there was painted until something else
 * repainted. The `data-aria-hidden` marker that package adds cannot tell the two apart, since it also lands
 * on a node that was hidden already.
 */
export function commentTextNodes(message: Element): Text[] {
  const out: Text[] = []
  const doc = message.ownerDocument
  const walker = doc.createTreeWalker(message, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement
      if (!parent || !parent.closest(".md-body") || !message.contains(parent.closest(".md-body"))) return NodeFilter.FILTER_REJECT
      // The nearest match: one inside the message would be nearer than any around it.
      const skipped = parent.closest(SKIPPED)
      return skipped && message.contains(skipped) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    },
  })
  for (let node = walker.nextNode(); node; node = walker.nextNode()) out.push(node as Text)
  return out
}

export function messageProseText(message: Element): string {
  return commentTextNodes(message).map((t) => t.data).join("")
}

/** A Range's extent within a message's prose, or null when it covers none of it. */
export function rangeToOffsets(message: Element, range: Range): [number, number] | null {
  let pos = 0
  let start = -1
  let end = -1
  for (const t of commentTextNodes(message)) {
    const len = t.data.length
    if (range.intersectsNode(t)) {
      if (start < 0) start = pos + (range.startContainer === t ? range.startOffset : 0)
      end = pos + (range.endContainer === t ? range.endOffset : len)
    }
    pos += len
  }
  return start < 0 || end <= start ? null : [start, end]
}

export function offsetsToRange(message: Element, start: number, end: number): Range | null {
  let pos = 0
  let started = false
  const range = message.ownerDocument.createRange()
  for (const t of commentTextNodes(message)) {
    const len = t.data.length
    if (!started && start < pos + len) {
      range.setStart(t, start - pos)
      started = true
    }
    if (started && end <= pos + len) {
      range.setEnd(t, end - pos)
      return range
    }
    pos += len
  }
  return null
}

/** Pull a selection's ends in past whitespace, so a triple-click does not quote a trailing newline. */
export function trimOffsets(text: string, [start, end]: [number, number]): [number, number] {
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  return [start, end]
}

/**
 * Where a quote sits in a text, whitespace-insensitively: the first occurrence at or after `near`, else
 * the first anywhere. Offsets are into `text` itself.
 */
export function findPassage(text: string, quote: string, near = 0): [number, number] | null {
  const needle = normalizePassage(quote)
  if (!needle) return null
  // Map every character of the collapsed text back to its offset in the original.
  const map: number[] = []
  let collapsed = ""
  let space = false
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) {
      space = collapsed.length > 0
      continue
    }
    if (space) {
      collapsed += " "
      map.push(i - 1)
      space = false
    }
    collapsed += text[i]
    map.push(i)
  }
  const nearCollapsed = map.findIndex((offset) => offset >= near)
  let at = nearCollapsed >= 0 ? collapsed.indexOf(needle, nearCollapsed) : -1
  if (at < 0) at = collapsed.indexOf(needle)
  if (at < 0) return null
  return [map[at], map[at + needle.length - 1] + 1]
}

/**
 * The Range a comment paints, in its message as the page draws it now: at its offsets while they still
 * hold its quote, else wherever its quote is found. Null when the message is not on the page or its words
 * are gone from it.
 */
export function resolveComment(message: Element, comment: Pick<TranscriptComment, "start" | "end" | "quote">): Range | null {
  const text = messageProseText(message)
  let offsets: [number, number] | null = [comment.start, comment.end]
  if (comment.end > text.length || normalizePassage(text.slice(comment.start, comment.end)) !== normalizePassage(comment.quote)) {
    offsets = findPassage(text, comment.quote, comment.start)
  }
  return offsets ? offsetsToRange(message, offsets[0], offsets[1]) : null
}

// ── anchors on an edit's lines ──────────────────────────────────────────────────────────────────────────
// The Edit card (DiffBlock) stamps what an anchor needs on the rows it draws, so a comment is read off the
// page the same way whether a line number was clicked or code was selected: each edit's group carries
// `data-diff-edit` (its key), `data-diff-msg` (the message it is scoped to) and `data-diff-file`, and each
// row `data-diff-row` (its index in the edit), `data-diff-sign` and, where the edit knew where it was in
// the file, `data-old-line`/`data-new-line`.
//
// THE GROUP NAMES ITS OWN MESSAGE (2026-12-08). It was found as the agent message around the card until a
// turn's list of changed files (lib/turnChanges) drew the same edits outside any message, one card per file
// holding edits from several messages. So a group carries its message's id itself, and is found by it and
// its key wherever it is drawn; `data-diff-copy` marks the turn's list, so a comment whose edit is drawn in
// both places can say which copy its card stands at (TranscriptComments).

export const DIFF_EDIT_ATTR = "data-diff-edit"
/** The `sourceId` of the message an edit's group is scoped to: the one its comments name. */
export const DIFF_MSG_ATTR = "data-diff-msg"
/** Where a group is drawn outside its message: the prose of that message before it (`DiffAnchor.at`),
 *  where that is known without the message on the page. */
export const DIFF_AT_ATTR = "data-diff-at"
/** Marks a list that draws edits again outside their messages (the turn's changed files). */
export const DIFF_COPY_ATTR = "data-diff-copy"
export const DIFF_ROW_ATTR = "data-diff-row"
const DIFF_CODE = ".frizz-diff-code"

/**
 * An edit's key: a short FNV-1a hash of its file and both sides, with its place among the identical
 * edits of one message after the first (`.1`, `.2`). A transcript tool call has no id of its own to key on,
 * and the hash is stable across a reload, a re-render and every surface that draws the message.
 */
export function diffEditKey(edit: { file: string; old: string; new: string }, occurrence = 0): string {
  const text = `${edit.file}\0${edit.old}\0${edit.new}`
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${(hash >>> 0).toString(36)}${occurrence ? `.${occurrence}` : ""}`
}

/** Every edit of one message, in its order, with its key and its place: what the message's cards key on. */
export function messageEditKeys<E extends { file: string; old: string; new: string }>(edits: readonly E[]): Map<E, { key: string; order: number }> {
  const out = new Map<E, { key: string; order: number }>()
  const seen = new Map<string, number>()
  edits.forEach((edit, order) => {
    const base = diffEditKey(edit)
    const occurrence = seen.get(base) ?? 0
    seen.set(base, occurrence + 1)
    out.set(edit, { key: diffEditKey(edit, occurrence), order })
  })
  return out
}

type EditLike = { file: string; old: string; new: string }
/** What a message says of its edits: its tool calls, and its parts where it has them. */
export interface MessageWithEdits<E extends EditLike = EditLike> {
  sourceId?: string
  tools?: readonly { edit?: E }[]
  parts?: readonly { kind: string; tools?: readonly { edit?: E }[] }[]
}

/** One message's edits, in the order it draws them (its parts where it has them, else its tool calls):
 *  what `messageEditKeys` keys its cards by. */
export function messageEdits<E extends EditLike>(message: MessageWithEdits<E>): E[] {
  const tools = message.parts?.length ? message.parts.flatMap((part) => part.tools ?? []) : (message.tools ?? [])
  return tools.flatMap((tool) => (tool.edit ? [tool.edit] : []))
}

// ── a sent comment's edit, found again ──────────────────────────────────────────────────────────────────
// A sent bubble's location is a link back to its rows ("Show these lines"). The wire names no edit, only
// the location and the rows, and the same rows stand in more than one edit: the agent's follow-up to the
// same lines comes later, and a short row (`}`, a blank context line) is in nearly every edit of every
// file. So the rows are looked for in one edit, the one they were written on: in the file the location
// names, holding the rows, the newest such edit BEFORE the message that sent them. A comment is written on
// an edit already in the transcript, never on one after its own send.

const SENT_LOCATION_RE = /^Your edit to (.+?)(?:, (?:old )?lines? \d+(?:-\d+)?)?$/

/** The path a sent comment's location names (as `diffLocationLabel` wrote it), or null for a passage. */
export function sentEditPath(quote: string): string | null {
  return SENT_LOCATION_RE.exec(quote)?.[1] ?? null
}

/** Whether an edit's file is the one a location names: the path as the send wrote it, relative to the
 *  project, or whole. */
export function isEditOf(file: string, path: string): boolean {
  return file === path || file.endsWith(`/${path}`) || file.endsWith(`\\${path}`)
}

/** Whether an edit could hold these rows: each row's words on the side of the edit it was on, a kept row
 *  on both. The page then finds the run of rows itself, once the edit's card draws them. */
export function editHoldsRows(edit: { old: string; new: string }, lines: readonly Pick<DiffCommentLine, "sign" | "text">[]): boolean {
  const before = new Set(edit.old.split("\n"))
  const after = new Set(edit.new.split("\n"))
  return lines.every((line) => (line.sign === "+" ? after.has(line.text) : line.sign === "-" ? before.has(line.text) : before.has(line.text) && after.has(line.text)))
}

/** The edit a sent comment's rows were written on: its message and its key there. */
export interface SentEdit {
  sourceId: string
  editKey: string
}

/**
 * The edit a sent comment's rows were written on: the newest edit before the message `sentIn` (the one
 * whose bubble quotes them) in the file the location names that holds the rows. Null for a passage, and
 * where no edit drawn before the send holds them (an earlier page not loaded).
 */
export function sentCommentEdit<E extends EditLike>(
  messages: readonly MessageWithEdits<E>[],
  sentIn: string | undefined,
  sent: { quote: string; lines?: readonly Pick<DiffCommentLine, "sign" | "text">[] },
): SentEdit | null {
  const path = sentEditPath(sent.quote)
  if (!path || !sent.lines?.length) return null
  const lines = sent.lines
  const at = sentIn === undefined ? -1 : messages.findIndex((m) => m.sourceId === sentIn)
  for (let i = (at < 0 ? messages.length : at) - 1; i >= 0; i--) {
    const { sourceId } = messages[i]
    if (sourceId === undefined) continue
    const keyed = [...messageEditKeys(messageEdits(messages[i]))]
    for (let k = keyed.length - 1; k >= 0; k--) {
      const [edit, { key }] = keyed[k]
      if (isEditOf(edit.file, path) && editHoldsRows(edit, lines)) return { sourceId, editKey: key }
    }
  }
  return null
}

function diffRows(group: Element): HTMLElement[] {
  return [...group.querySelectorAll<HTMLElement>(`[${DIFF_ROW_ATTR}]`)]
}

const lineNumber = (value: string | null) => (value && /^\d+$/.test(value) ? Number(value) : undefined)

/** The rows `start` to `end` (end exclusive) of an edit's group, as a comment quotes them. */
export function readDiffRows(group: Element, start: number, end: number): DiffCommentLine[] {
  return diffRows(group).slice(start, end).map((row) => {
    const sign = row.getAttribute("data-diff-sign")
    const line: DiffCommentLine = { sign: sign === "+" || sign === "-" ? sign : " ", text: row.querySelector(DIFF_CODE)?.textContent ?? "" }
    const oldLine = lineNumber(row.getAttribute("data-old-line"))
    const newLine = lineNumber(row.getAttribute("data-new-line"))
    if (oldLine !== undefined) line.oldLine = oldLine
    if (newLine !== undefined) line.newLine = newLine
    return line
  })
}

/**
 * The Range over rows `start` to `end` of an edit's group: from the start of the first row, so its first
 * box is that row's number and the card can stand on its line, to the end of the last. Null when the
 * group no longer draws them.
 */
export function diffRowsRange(group: Element, start: number, end: number): Range | null {
  const rows = diffRows(group)
  if (start < 0 || end > rows.length || end <= start) return null
  const range = group.ownerDocument.createRange()
  range.setStart(rows[start], 0)
  range.setEndAfter(rows[end - 1])
  return range
}

/** Whether a Range takes any of an element's text that is not whitespace. */
function takesInk(range: Range, element: Element): boolean {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!range.intersectsNode(node)) continue
    const from = node === range.startContainer ? range.startOffset : 0
    const to = node === range.endContainer ? range.endOffset : node.data.length
    if (/\S/.test(node.data.slice(from, to))) return true
  }
  return false
}

/**
 * The rows a selection inside one edit's group covers: from the first whose code it takes a character of
 * to the last, so a drag that ends at the very start of the next row, or a triple-click, does not reach
 * into it. Null when it takes no code at all.
 */
export function rangeToDiffRows(group: Element, range: Range): [number, number] | null {
  let first = -1
  let last = -1
  diffRows(group).forEach((row, i) => {
    const code = row.querySelector(DIFF_CODE)
    if (!code || !takesInk(range, code)) return
    if (first < 0) first = i
    last = i
  })
  return first < 0 ? null : [first, last + 1]
}

/** How many characters of a message's prose come before an element in it (`DiffAnchor.at`). */
export function proseBefore(message: Element, element: Element): number {
  let n = 0
  for (const t of commentTextNodes(message)) {
    if (element.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING) n += t.data.length
  }
  return n
}

/** Every group drawing one edit of one message, in page order: its card in the message, and its copy in a
 *  turn's list of changed files when that is open too. */
export function diffGroupsIn(root: ParentNode, sourceId: string, editKey: string): Element[] {
  return [...root.querySelectorAll(`[${DIFF_EDIT_ATTR}="${CSS.escape(editKey)}"][${DIFF_MSG_ATTR}="${CSS.escape(sourceId)}"]`)]
}

/** The group a comment stands at: the first in page order of the copy asked for (a turn's list, or the
 *  card in its message), else the first of the other. */
export function diffGroupIn(root: ParentNode, sourceId: string, editKey: string, inCopy = false): Element | null {
  const groups = diffGroupsIn(root, sourceId, editKey)
  return groups.find((group) => (group.closest(`[${DIFF_COPY_ATTR}]`) !== null) === inCopy) ?? groups[0] ?? null
}

/** A new comment on rows `start` to `end` of an edit's group, as the card writes it. The same record from
 *  the card in its message and from a copy outside it, but for `at`: read off the message where the group is
 *  in it, and where it is not, the group's own `data-diff-at`, or nothing (sorted after the message's prose,
 *  withinMessage) where that could not be known. */
export function diffSelection(group: Element, start: number, end: number, projectDir?: string | null): Omit<TranscriptComment, "id" | "text"> | null {
  const sourceId = group.getAttribute(DIFF_MSG_ATTR)
  const editKey = group.getAttribute(DIFF_EDIT_ATTR)
  const file = group.getAttribute("data-diff-file")
  const lines = readDiffRows(group, start, end)
  if (!sourceId || !editKey || !file || lines.length !== end - start || !lines.length) return null
  const order = lineNumber(group.getAttribute("data-diff-order"))
  const message = group.closest(`[${COMMENTABLE_ATTR}]`)
  const at = message && message.getAttribute("data-frizz-msg") === sourceId ? proseBefore(message, group) : lineNumber(group.getAttribute(DIFF_AT_ATTR))
  const diff: DiffAnchor = { editKey, file, lines }
  if (at !== undefined) diff.at = at
  if (order !== undefined) diff.order = order
  return { sourceId, start, end, quote: diffLocationLabel(contextDisplayPath(file, projectDir), lines), diff }
}
