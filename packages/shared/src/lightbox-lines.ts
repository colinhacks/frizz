// The LINE GRAMMAR of a ```lightbox fence: which part of a line is the picture's path and which is its
// caption. Shared because two readers have to agree on it exactly. The board draws each line as a tile
// (web lib/lightbox.ts, which re-exports this), and the server sizes the same files before the board
// asks for them (server image-size.ts), keyed by the path this parse finds. A second copy of the grammar
// on the server split `Screen Shot … at 1.23.45 PM.png` at its spaces, so the commonest macOS screenshot
// name was never sized.
//
// A line is a path and, optionally, a caption after it. The grammar is deliberately FORGIVING, because a
// worker writes it from memory and the shapes it reaches for are all unambiguous: a bare path, a
// backticked path, a list item, and the Markdown image the worker contract already teaches
// (`![caption](/abs/shot.png)`). A caption may lead with a separator (`—`, `-`, `|`, `:`) and may be
// quoted; both are stripped. Paths with spaces work because the path ends at the first image or video
// extension, not at the first space.
//
// Pure string logic.

export interface LightboxEntry {
  /** The path as the worker wrote it: absolute, `~/…`, project-relative, a `file:` or editor URL. */
  target: string
  /** The worker's label for the picture, when the line carried one. */
  caption?: string
  /**
   * What the viewer calls an uncaptioned picture whose file name means nothing — a delivered picture is
   * a hash-named cache copy. It names the picture in the viewer only; the tile stays unlabelled.
   */
  title?: string
}

// `- /a.png`, `* /a.png`, `1. /a.png`, `2) /a.png`.
const LIST_MARKER = /^(?:[-*+]|\d{1,3}[.)])\s+/
// `![caption](dest)` or `[caption](dest)`. The destination is taken whole and cleaned below rather than
// held to CommonMark's no-spaces rule, which would reject the screenshot paths workers actually write.
const MARKDOWN_IMAGE = /^!?\[([^\]]*)\]\((.+)\)$/
// A destination's optional `"title"` tail.
const DESTINATION_TITLE = /\s+"[^"]*"$/
// Where a bare path ends: the first image or video extension followed by the end of the line, whitespace,
// or a caption separator. Extensions mirror the proxy's allowlist (web markdownTargets PROXIED_IMAGE_PATH
// and PROXIED_VIDEO_PATH).
const PATH_END = /\.(?:png|jpe?g|gif|webp|mp4|m4v|webm|mov)(?=$|[\s:|,;—–])/i
const CAPTION_LEAD = /^[\s:|,;—–-]+/
const QUOTED = /^(["'“‘])(.*)(["'”’])$/

function cleanCaption(raw: string): string | undefined {
  let caption = raw.replace(CAPTION_LEAD, "").trim()
  const quoted = QUOTED.exec(caption)
  if (quoted) caption = quoted[2].trim()
  return caption || undefined
}

/** One line of a ```lightbox fence body as an entry, or null for a blank one. */
export function parseLightboxLine(raw: string): LightboxEntry | null {
  const line = raw.trim().replace(LIST_MARKER, "")
  if (!line) return null

  const markdown = MARKDOWN_IMAGE.exec(line)
  if (markdown) {
    let target = markdown[2].trim()
    if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1).trim()
    else target = target.replace(DESTINATION_TITLE, "")
    return { target, caption: cleanCaption(markdown[1]) }
  }

  const backticked = /^`([^`]+)`(.*)$/.exec(line)
  if (backticked) return { target: backticked[1].trim(), caption: cleanCaption(backticked[2]) }

  const end = PATH_END.exec(line)
  // No image or video extension at all (an `.svg`, a URL with a query, a stray note): keep the whole line as the
  // target. It will not resolve, and the gallery lists it under the pictures as plain text rather than
  // dropping it.
  if (!end) return { target: line }
  const cut = end.index + end[0].length
  return { target: line.slice(0, cut), caption: cleanCaption(line.slice(cut)) }
}

/** Every non-blank line of a ```lightbox fence body, in order. */
export function parseLightboxBody(body: string): LightboxEntry[] {
  const entries: LightboxEntry[] = []
  for (const line of body.split("\n")) {
    const entry = parseLightboxLine(line)
    if (entry) entries.push(entry)
  }
  return entries
}
