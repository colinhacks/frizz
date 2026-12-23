import { useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react"
import { mdToHtml, mdInlineToHtml } from "./markdown.ts"
import { githubRepoFor, subscribeGithubRepo } from "./githubAutolink.ts"
import { githubRefsInHtml, noteGithubRefs } from "./githubHovercards.ts"
import { localPathBaseFor, subscribeLocalPathBase, type LocalPathBase } from "./localPathBase.ts"
import { usePageComments } from "./pageRoute.ts"
import { useProjectScope } from "./projectScope.tsx"
import { ThreadSlugContext } from "./threadContexts.ts"
import { messageProseText } from "./transcriptComments.ts"

// Memoized markdown rendering, for every surface that drops agent prose into `dangerouslySetInnerHTML`.
//
// It exists because the HTML depends on more than the markdown: the GitHub autolinker links against
// the surface's repo (githubAutolink.ts `githubRepoFor` — the page's, or on the Console the surface's own
// project's), and that repo arrives from the board, or the project's keyframe, a beat after a thread's
// own transcript query resolves. Every call site used to memoize on the markdown STRING alone, so the
// HTML built during that beat — with no repo, hence no links — was the HTML the reader kept for the life
// of the page. Making the repo a subscribed render input, passed to mdToHtml, is what fixes it, and
// putting it in one hook is what stops the next markdown surface from reintroducing the bug.
//
// useSyncExternalStore over a SCALAR rather than useSnapshot, matching lib/deliverQueuedNow.ts: this
// runs in every prose block on screen, and the value changes at most once per project.

/**
 * The repo GitHub-style references link to, as a render input.
 *
 * On the Console it is the SURFACE's project's, not the page's — the page names none, and a card's
 * `#123` means an issue in the repo of the project that card belongs to (githubRepoFor).
 */
export function useGithubRepoForLinks(): string | null {
  const project = useProjectScope()
  const read = useCallback(() => githubRepoFor(project), [project])
  return useSyncExternalStore(subscribeGithubRepo, read, read)
}

/**
 * The project root a relative path in prose resolves against, as a render input.
 *
 * Same subscription shape, and the same reason, as the repo above: the board arrives after a thread's
 * own transcript query, so prose memoized on its markdown string alone renders its file links while
 * this is still empty and never rebuilds them.
 *
 * On the Console it is the SURFACE's project, not the page's — the page names none, and a card's
 * `.frizz/…/HANDOFF.md` means the directory of the project that card belongs to (localPathBaseFor).
 */
export function useLocalPathBase(): LocalPathBase {
  const project = useProjectScope()
  const read = useCallback(() => localPathBaseFor(project), [project])
  return useSyncExternalStore(subscribeLocalPathBase, read, read)
}

/** The thread this prose is in, when a page it links opens to be commented on there (lib/pageRoute.ts), else null. */
function useCommentedThread(): string | null {
  const thread = useContext(ThreadSlugContext)
  return usePageComments() ? thread : null
}

/**
 * Block prose → sanitized HTML. `asDocument` is the built-in file reader's (see mdToHtml), and so is an
 * explicit `baseDir` — the DOCUMENT's own directory, which outranks the project root a relative link
 * resolves against on every other surface.
 */
export function useMarkdownHtml(md: string, opts?: { baseDir?: string; asDocument?: boolean }): string {
  const repo = useGithubRepoForLinks()
  const base = useLocalPathBase()
  // The project a worker's `/thread/<slug>` link names on the Console (lib/base-path.ts prefixedAppRoute).
  const project = useProjectScope()
  const thread = useCommentedThread()
  const { baseDir, asDocument } = opts ?? {}
  const dir = baseDir ?? base.dir
  const html = useMemo(
    () => mdToHtml(md, { baseDir: dir, homeDir: base.home, document: asDocument, project, thread, githubRepo: repo }),
    [md, dir, base.home, asDocument, project, thread, repo],
  )
  useGithubHovercardRefs(html)
  return html
}

/**
 * How many characters of comment text a block of prose holds once set as useMarkdownHtml sets it: the count
 * a passage's offsets and an edit's `DiffAnchor.at` are taken in (lib/transcriptComments commentTextNodes,
 * less the controls the render mints). For an edit drawn outside its message, where the message's own prose
 * is not on the page to count (lib/turnChanges leadOffset). Set in an inert `<template>`, so nothing in it
 * loads.
 */
export function useProseLength(): (md: string) => number {
  const repo = useGithubRepoForLinks()
  const base = useLocalPathBase()
  const project = useProjectScope()
  return useCallback((md: string) => {
    const html = mdToHtml(md, { baseDir: base.dir, homeDir: base.home, project, githubRepo: repo })
    if (!html) return 0
    const template = document.createElement("template")
    template.innerHTML = `<div><div class="md-body">${html}</div></div>`
    const root = template.content.firstElementChild
    return root ? messageProseText(root).length : 0
  }, [base.dir, base.home, project, repo])
}

/**
 * Queue every GitHub reference this prose contains for the batched hovercard fetch.
 *
 * IT LIVES IN THE RENDER HOOK, not in a component, so a hovercard is available on EVERY surface that
 * renders agent prose — the transcript, the signal cards, the question blocks, the plan and file
 * drawers — without each of them remembering to opt in. The scan is a string match guarded by an
 * `includes` (lib/githubHovercards.ts), and registration is idempotent, so prose with no references
 * costs one substring search per render.
 */
function useGithubHovercardRefs(html: string): void {
  const refs = useMemo(() => githubRefsInHtml(html), [html])
  useEffect(() => {
    if (refs.length > 0) noteGithubRefs(refs)
  }, [refs])
}

/** Inline-only prose → sanitized HTML, for hosts that are one line tall (see mdInlineToHtml). */
export function useInlineMarkdownHtml(md: string): string {
  const repo = useGithubRepoForLinks()
  const base = useLocalPathBase()
  const project = useProjectScope()
  const thread = useCommentedThread()
  const html = useMemo(
    () => mdInlineToHtml(md, { baseDir: base.dir, homeDir: base.home, project, thread, githubRepo: repo }),
    [md, base.dir, base.home, project, thread, repo],
  )
  useGithubHovercardRefs(html)
  return html
}
