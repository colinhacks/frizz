// THE TWO READINGS OF A THREAD'S NEWEST ASSISTANT TEXT, AND HOW THE BOARD SENDS THEM ONCE.
//
// A thread's view carries the agent's newest text twice: `lastAssistant`, a preview with every run of
// whitespace collapsed to one space, and `lastAssistantLine`, its first non-empty line with the markdown
// intact (the handoff's verdict line, which the preview cannot give back because its newlines are spaces).
// The tailer sets both from the same message.
//
// For the message a running thread mostly writes, one paragraph of narration before a tool call, the two
// are the same text cut at different lengths: the line goes on 40 characters past where the preview stops.
// Every board update that brought a running thread's new text carried both, and the two were most of
// its JSON (measured on a stack of scripted workers, 2026-12-18: ~660 bytes, ~480 of them these two).
// So the board leaves the preview out whenever the line gives it back exactly (`boardAssistantText`),
// and everything that reads a view reads the preview through `assistantPreviewOf`, which puts it back.
// The rule and the derivation are one function, `previewFromLine`, so the server deciding to leave the
// preview out and the page filling it back cannot disagree: the server leaves it out only after checking
// that this function returns it, character for character.
//
// WHY THE PREVIEW, NOT THE LINE. The line holds more: past the preview's cap, or for a one-paragraph
// message, the preview is a prefix of it. And a page loaded before this change, which reads both fields
// directly, reads the line first and the preview only to look past a code fence's opener (web
// lib/mobileBoardRow.ts: `codeLedLine`, and the quiet park and the lone done fence it recognizes by the
// preview's opener). So the preview always goes beside a line that opens a fence, and such a page draws
// every other row the same from the line alone (web lib/assistantPreview.test.ts runs its reading over
// every message shape both ways).
//
// WHY A READER DERIVES, AND NO PAGE FILLS THE FIELD IN WHEN A VIEW ARRIVES. A patched board update edits
// the view the page holds (wire-patch.ts), and it is computed against the view the server sent. A page
// that had written the preview back into its copy would keep that stale preview when the next update
// changes only the line. So the view stays as sent, and the reading is a function of it.
//
// Changing either cap changes what a missing preview means to a page that is already open: raise them
// together with the knowledge that such a page derives the old preview until it reloads.

/** The longest preview, in UTF-16 units, before its "…". */
export const ASSISTANT_PREVIEW_MAX = 200
/** How long the first line may run. A verdict line is a sentence, not a paragraph; this only bounds the
 *  message that opens with one long unbroken paragraph. */
export const ASSISTANT_LINE_MAX = 240

const capped = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text)

/** The board's preview of an assistant text: whitespace collapsed to single spaces, trimmed, capped.
 *  Empty or whitespace-only text has none. */
export function assistantPreview(raw: string): string | undefined {
  const norm = raw.replace(/\s+/g, " ").trim()
  return norm ? capped(norm, ASSISTANT_PREVIEW_MAX) : undefined
}

/** The FIRST non-empty line of an assistant text, markdown intact. Runs of whitespace inside the line
 *  collapse, as the preview's do; nothing else is touched. */
export function assistantFirstLine(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined
  for (const line of raw.split("\n")) {
    const norm = line.replace(/\s+/g, " ").trim()
    if (norm) return capped(norm, ASSISTANT_LINE_MAX)
  }
  return undefined
}

/** The preview a message whose only non-empty line is `line` has. A line past its own cap ends in "…"
 *  after ASSISTANT_LINE_MAX characters, which is past the preview's, so the preview is still its head. */
export function previewFromLine(line: string | undefined): string | undefined {
  return line === undefined ? undefined : capped(line, ASSISTANT_PREVIEW_MAX)
}

type AssistantText = { lastAssistant?: string; lastAssistantLine?: string }

/** A line that opens a code fence: a page loaded before the preview could go missing reads past it only
 *  in the preview, so the preview always goes beside one. */
const OPENS_FENCE = /^`{3,}/

/** The two readings as a board view carries them: the preview left out when `previewFromLine` gives it
 *  back from the line and the line opens no fence. A view whose preview is absent has no line either
 *  (both come from one message, and a text with a line is never empty), so a missing preview beside a
 *  line always means "derive it". */
export function boardAssistantText(lastAssistant: string | undefined, lastAssistantLine: string | undefined): AssistantText {
  if (lastAssistant !== undefined && lastAssistant === previewFromLine(lastAssistantLine) && !OPENS_FENCE.test(lastAssistant)) {
    return { lastAssistantLine }
  }
  return { lastAssistant, lastAssistantLine }
}

/** A view's preview of its newest assistant text, whether the board sent it or left it out. Every reader
 *  of a view's `lastAssistant` goes through this. A view from a server older than this change carries
 *  the preview and is read as it is. */
export function assistantPreviewOf(t: AssistantText): string | undefined {
  return t.lastAssistant ?? previewFromLine(t.lastAssistantLine)
}
