// What kind of local file a path names, for the `/local-file` route and the clicks that lead to it: the
// ONE copy of each rule, read by the server (server/local-file.ts, which decides how each kind is served)
// and by the web (web/lib/markdownTargets.ts, which lib/local-file-links.ts and lib/markdown.ts call to
// decide where a click goes). Until 2026-11-30 each was a pair, one regex per side kept equal by a "must
// match" comment, and the comments drifted: the web went on saying an HTML page is served as a download
// after the server began serving it as a sandboxed page (colinhacks/frizz#110).

/**
 * Markdown, the one text kind Frizz's own reader renders. `.mdx` counts: an MDX doc is Markdown prose
 * first, its imports and JSX shown as inert text.
 */
export const MARKDOWN_FILE_EXT = /\.(?:md|mdx|markdown)$/i

/** A PDF, the one binary document the reader shows, in the browser's own PDF viewer. */
export const PDF_FILE_EXT = /\.pdf$/i

/**
 * An HTML page, whose viewer is the browser: a click opens it in a new tab, where `/local-file` serves it
 * sandboxed (server/local-file.ts HTML_PAGE_CSP).
 */
export const HTML_FILE_EXT = /\.html?$/i
