import { useId, useMemo, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react"
import { MessageSquarePlus } from "lucide-react"
import type { TranscriptEdit } from "@frizz/shared"
import { renderDiff, type DiffHunk } from "../lib/diff/index.ts"
import "../lib/diff/diff.css"
import { useProjectDir } from "../lib/drafts.ts"
import { openLocalPath } from "../lib/local-file-links.ts"
import { localFileDragProps } from "../lib/localFileDrag.ts"
import { DIFF_AT_ATTR, DIFF_EDIT_ATTR, DIFF_MSG_ATTR, DIFF_ROW_ATTR, diffSelection } from "../lib/transcriptComments.ts"
import { ToolDisclosureHeader } from "./ToolDisclosureHeader.ts"
import { Fold } from "./ui/Fold.tsx"
import { shortenTarget, ToolPathText } from "./ToolRow.tsx"
import { DIFF_GUTTER_ATTR, useDiffComments, useOpensForDiffComments, type DiffComments } from "./TranscriptComments.tsx"

// A file path rendered as an openable link. Plain (inherits the surrounding gray); brightens +
// underlines on hover. Used by the tool-call one-liners and the diff header.
//
// It opens through `openLocalPath`, the same route every other local-path click in the app takes, so it
// honours the "Local file links" setting. It used to render `<a href="cursor://file/Users/…">` and let
// the OS resolve the scheme — which meant it ALWAYS landed in Cursor, whatever the setting said.
export function PathLink({ path, className = "", children }: { path: string; className?: string; children?: React.ReactNode }) {
  return (
    // A button, not an anchor: there is no URL to navigate to, and ToolDisclosureHeader recognises a
    // button as an action of its own and stands down, so the click opens the file instead of toggling
    // the row. It TRUNCATES ITSELF rather than leaning on the ancestor `truncate` the anchor sat under:
    // Blink blockifies a button (`display: inline` computes to `inline-block` however you ask), so an
    // over-long path stopped being part of the parent's line box and got hard-clipped mid-glyph with no
    // ellipsis. Measured at a 240px width: the inline-block overflowed its 174px wrapper by 350px; block
    // + truncate lands on 174px exactly, and sits 0.2px off the label's box instead of the anchor's
    // 2.4px. File paths ALWAYS render mono, even under the sans app font.
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); openLocalPath(path) }}
      {...localFileDragProps(path)}
      title={path}
      className={`font-mono-keep block max-w-full cursor-pointer truncate text-left hover:underline hover:text-fg/80 ${className}`}
    >
      {children ?? path}
    </button>
  )
}

// A gent-style rendered diff for a group of Edit/Write/MultiEdit calls that all touch ONE file
// (consecutive same-file edits merge upstream in collapseTools): a tool row whose node is filled, because
// an edit is the one call that changed something (clickable repo-relative path + summed +N/−N counts,
// with the full path in the link title), over a syntax-highlighted, line-numbered body. Multiple
// edits stack as sequential hunk groups under the one header, divided by a hairline. A long line
// wraps under its own code, or with the Wrap code setting off the body scrolls sideways, never the
// page (lib/diff/diff.css). The body starts hidden — the header alone shows — and its explicit
// chevron control expands that one block.
//
// ITS LINES TAKE COMMENTS (components/TranscriptComments.tsx). Inside an agent message on a thread's
// surface, a line number is a button: a click opens the comment card on that row, a shift-click extends an
// untouched card to the range, and the keyboard walks the numbers of one edit as one tab stop. Selected code
// takes the Comment button and ⌘I as prose does. Each edit's group and each row carry what a comment reads
// off the page (lib/transcriptComments.ts § anchors on an edit's lines), and a commented row tints itself.
// Where the edit's record said where it sat in the file (TranscriptEdit.line), the numbers are the file's;
// elsewhere the gutter draws none, and a comment sends none. Each edit takes its OWN message's scope, so a
// card of a turn's changed files, which holds one file's edits from several messages, scopes each edit's
// comments as the card in its own message does (TranscriptComments EditsCommentScope, 2026-12-08).
export function DiffBlock({ edits, meta }: { edits: TranscriptEdit[]; meta?: React.ReactNode }) {
  const bodyId = useId()
  const file = edits[0].file
  const diffs = useMemo(() => edits.map((e) => renderDiff(e.old, e.new, e.file)), [edits])
  const additions = diffs.reduce((n, d) => n + d.additions, 0)
  const deletions = diffs.reduce((n, d) => n + d.deletions, 0)
  const comments = useDiffComments(edits)

  // ALWAYS COLLAPSED AT FIRST — the same as Bash/Read/Agent, which all open on demand (settled
  // 2026-07-09). A Settings "Density" switch could open every diff by default until 2026-10-20, when the
  // maintainer dropped it: an Edit card only appears once its folded tool row is opened, so the switch
  // decided almost nothing. The one exception is a card holding a pending comment, which opens itself so
  // its tinted rows are in view (and on the arrows' request to show one).
  const [open, setOpen] = useState(false)
  useOpensForDiffComments(edits, () => setOpen(true))

  return (
    <div className="frizz-diff" data-tool-node="edit">
      <ToolDisclosureHeader
        className="frizz-diff-header"
        controls={bodyId}
        expanded={open}
        label={`${open ? "Collapse" : "Expand"} Edit diff: ${file}`}
        onToggle={() => setOpen(!open)}
        meta={meta}
      >
        {/* The counts belong to the path, so they ride beside it as one group rather than at the far edge
            with the reading. */}
        <span className="frizz-bash-label shrink-0">Edit</span>
        <span className="frizz-diff-file">
          <PathLink path={file}>
            <ToolPathText path={shortenTarget(file)} />
          </PathLink>
        </span>
        {(additions > 0 || deletions > 0) && (
          <span className="frizz-diff-stat">
            {additions > 0 && <span className="frizz-diff-add">+{additions}</span>}
            {additions > 0 && deletions > 0 && " "}
            {deletions > 0 && <span className="frizz-diff-del">−{deletions}</span>}
          </span>
        )}
      </ToolDisclosureHeader>
      <Fold open={open} id={bodyId}>
        <div className="frizz-tool-body frizz-diff-body">
          {diffs.map((d, i) => {
            const scope = comments?.keys[i]
            return (
              <div
                key={i}
                className={i > 0 ? "frizz-diff-editsep" : undefined}
                {...(scope ? { [DIFF_EDIT_ATTR]: scope.key, [DIFF_MSG_ATTR]: scope.sourceId, [DIFF_AT_ATTR]: scope.at, "data-diff-file": edits[i].file, "data-diff-order": scope.order } : null)}
              >
                <DiffBody hunks={d.hunks} collapsedAfter={d.collapsedAfter} line={edits[i].line} commenting={comments && scope ? { comments, edit: i } : undefined} />
              </div>
            )
          })}
        </div>
      </Fold>
    </div>
  )
}

function DiffBody({ hunks, collapsedAfter, line, commenting }: {
  hunks: DiffHunk[]
  collapsedAfter: number
  /** The file line the edit started on, when its record said (TranscriptEdit.line). */
  line?: number
  /** Set where the rows take comments: the card's comments, and which of its edits this is. */
  commenting?: { comments: DiffComments; edit: number }
}) {
  const gutter = useGutter(commenting)
  const tints = commenting?.comments.tints.get(commenting.edit)
  // collapsedBefore is an absolute start index; the count of unchanged lines hidden immediately
  // before a hunk is that index minus where the previous hunk ended.
  let prevEnd = 0
  let index = 0
  const rows: React.ReactNode[] = []
  hunks.forEach((h, hi) => {
    const gap = h.collapsedBefore - prevEnd
    if (gap > 0) rows.push(<Sep key={`s${hi}`} n={gap} />)
    for (const l of h.lines) {
      // The file's numbers: both sides of one edit start on its line, so a row's place on its own side,
      // counted from that line, is its line in the file before or after the edit. Where the record did
      // not say where the edit was (TranscriptEdit.line unset), the gutter draws NO number: the row's
      // place inside the snippet reads as a file line and is not one (a Codex patch's hunks are even
      // concatenated), so a number here is the file's or nothing, and a comment sends the same.
      const oldLine = line !== undefined && l.oldLine !== null ? line + l.oldLine - 1 : undefined
      const newLine = line !== undefined && l.newLine !== null ? line + l.newLine - 1 : undefined
      const num = l.type === "del" ? oldLine : newLine
      const sign = l.type === "add" ? "+" : l.type === "del" ? "-" : " "
      const row = index++
      const pick = gutter?.picked(row)
      rows.push(
        <div
          key={`${hi}:${l.oldLine}:${l.newLine}`}
          className="frizz-diff-line"
          data-type={l.type}
          {...(gutter ? {
            [DIFF_ROW_ATTR]: row,
            "data-diff-sign": sign,
            "data-diff-num": num ?? undefined,
            "data-old-line": oldLine,
            "data-new-line": newLine,
            "data-comment": pick ? "active" : tints?.get(row),
          } : null)}
        >
          {gutter ? (
            <button
              type="button"
              {...{ [DIFF_GUTTER_ATTR]: "" }}
              className="frizz-diff-gutter frizz-diff-num"
              tabIndex={gutter.cursor === row ? 0 : -1}
              aria-label={num === undefined ? "Comment on this line" : `Comment on line ${num}`}
              title="Comment on this line · Shift-click to select a range"
              onMouseDown={gutter.onMouseDown}
              onClick={(event) => gutter.onClick(event, row)}
              onKeyDown={(event) => gutter.onKeyDown(event, row)}
              onBlur={gutter.onBlur}
            >
              <span className="frizz-diff-num-text">
                {num}
                <span aria-hidden className="frizz-diff-num-glyph"><MessageSquarePlus /></span>
              </span>
            </button>
          ) : (
            <span className="frizz-diff-gutter">{num}</span>
          )}
          <span className="frizz-diff-sign">{sign}</span>
          <span className="frizz-diff-code">
            {l.tokens.map((t, i) => (
              <span key={i} className={`ftk-${t.kind}`}>{t.text}</span>
            ))}
          </span>
        </div>,
      )
    }
    prevEnd = h.collapsedBefore + h.lines.length
  })
  if (collapsedAfter > 0) rows.push(<Sep key="safter" n={collapsedAfter} />)
  return <>{rows}</>
}

/**
 * THE LINE NUMBERS AS BUTTONS, for one edit's rows. A click opens the comment card on its row; a
 * shift-click while that card is open on this edit and still untouched widens it to the range from the
 * row first clicked, GitHub's gesture. One tab stop per edit, roving: ↑/↓ walk the numbers, Shift+↑/↓
 * widen a range from the number the walk started on (tinted while it is picked), and Enter opens the card
 * on it. Null where the rows take no comments.
 */
function useGutter(commenting: { comments: DiffComments; edit: number } | undefined) {
  const projectDir = useProjectDir()
  const [cursor, setCursor] = useState(0)
  const [range, setRange] = useState<[number, number] | null>(null)
  const anchor = useRef<number | null>(null)
  const clicked = useRef<number | null>(null)
  if (!commenting) return null
  const { controller, keys } = commenting.comments
  const { key, sourceId } = keys[commenting.edit]!
  const groupOf = (el: Element) => el.closest(`[${DIFF_EDIT_ATTR}]`)
  const open = (group: Element, start: number, end: number) => {
    const from = diffSelection(group, start, end, projectDir)
    if (from) controller.startDraft(from)
  }
  const focusRow = (group: Element, row: number) => {
    group.querySelector<HTMLElement>(`[${DIFF_ROW_ATTR}="${row}"] [${DIFF_GUTTER_ATTR}]`)?.focus()
  }
  const rowCount = (group: Element) => group.querySelectorAll(`[${DIFF_ROW_ATTR}]`).length
  return {
    cursor,
    picked: (row: number) => Boolean(range && row >= range[0] && row < range[1]),
    // A shift-press would otherwise extend the page's text selection to the number.
    onMouseDown: (event: ReactMouseEvent) => {
      if (event.shiftKey) event.preventDefault()
    },
    onClick: (event: ReactMouseEvent<HTMLButtonElement>, row: number) => {
      const group = groupOf(event.currentTarget)
      // A card whose words have changed keeps them: Cancel or Esc lets them go, never a stray click.
      if (!group || controller.dirty.current) return
      setCursor(row)
      setRange(null)
      anchor.current = null
      // Enter or Space on a number is the button's own click, with no pointer behind it (detail 0): it opens
      // the rows picked with ⇧↑/⇧↓ when there are some. Read here rather than as a key, so both keys do it.
      if (range && event.detail === 0) {
        open(group, range[0], range[1])
        return
      }
      const draft = controller.draft
      if (event.shiftKey && draft?.diff?.editKey === key && draft.sourceId === sourceId) {
        const from = clicked.current !== null && clicked.current >= draft.start && clicked.current < draft.end ? clicked.current : draft.start
        open(group, Math.min(from, row), Math.max(from, row) + 1)
        return
      }
      clicked.current = row
      open(group, row, row + 1)
    },
    onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>, row: number) => {
      const group = groupOf(event.currentTarget)
      if (!group) return
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        const to = Math.max(0, Math.min(rowCount(group) - 1, row + (event.key === "ArrowDown" ? 1 : -1)))
        if (event.shiftKey) {
          if (anchor.current === null) anchor.current = row
          setRange([Math.min(anchor.current, to), Math.max(anchor.current, to) + 1])
        } else {
          anchor.current = null
          setRange(null)
        }
        setCursor(to)
        focusRow(group, to)
      } else if (event.key === "Escape" && range) {
        event.preventDefault()
        event.stopPropagation()
        anchor.current = null
        setRange(null)
      }
    },
    // A range picked from the keyboard is let go when the focus leaves this edit's numbers.
    onBlur: (event: ReactFocusEvent<HTMLButtonElement>) => {
      const next = event.relatedTarget as Element | null
      if (next?.closest(`[${DIFF_GUTTER_ATTR}]`) && groupOf(next) === groupOf(event.currentTarget)) return
      anchor.current = null
      setRange(null)
    },
  }
}

function Sep({ n }: { n: number }) {
  return <div className="frizz-diff-sep">{n} unchanged line{n === 1 ? "" : "s"}</div>
}
