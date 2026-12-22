import { innerPath } from "./base-path.ts"
import { standaloneThreadHref } from "./standaloneThreadRoute.ts"

// THE ADDRESS OF AN AGENT'S HTML PAGE, opened to be commented on: `/project/<p>/thread/<slug>/page?path=<file>`,
// a tab of its own (components/PageFeedbackPage.tsx). It sits under the thread because that is where what is
// said on it goes, and the file is in the query, whole, as `/local-file` takes it. A page opened from outside
// any thread has nowhere to send a comment, and keeps the plain `/local-file` tab (markdownTargets localFileHref).

/** `page` opened from `slug`'s thread. An anchor on the page rides as the address's own. */
export function threadPageHref(slug: string, path: string): string {
  return `${standaloneThreadHref(slug)}/page?path=${encodeURIComponent(path)}`
}

/** Is this document one of those tabs? It shows no board, so nothing writes a board's address over it (lib/router.ts). */
export function isThreadPageAddress(pathname: string): boolean {
  return /^\/thread\/[^/]+\/page\/?$/.test(innerPath(pathname))
}
