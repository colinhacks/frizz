import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { CHANGELOG_REPO, type ChangelogEntry, type ChangelogResult } from "@frizz/shared"
import { frizzGithubToken, githubSignedIn } from "./github-credential.ts"
import { frizzRoots } from "./frizz-paths.ts"

/**
 * THE CHANGELOG, READ FROM THE PROJECT'S GITHUB RELEASES.
 *
 * Release notes are written AFTER npm serves a version (CLAUDE.md § Cutting a release, step 7), so a
 * version can never carry its own notes in its tarball: GitHub is the only place they live, and the
 * server fetches them. One machine-wide cache, not a project's: every board asks the same question.
 *
 * - Two tag families: `frizz-server-vX.Y.Z` is the server the Update button installs, `vX.Y.Z` the
 *   `npx frizz` command. Anything else (a draft, a prerelease, a tag of another shape) is skipped.
 * - The first fetch walks every page; each later one reads page 1 only, with the stored ETag, and merges
 *   it in. A 304 is free against the rate limit only when the request is authorized, so a signed-out
 *   machine pays for every look. The throttles below keep that to about 13 an hour (the hourly look, plus
 *   one `want` look every five minutes), under the 60 GitHub allows it.
 * - Fresh for an hour. A caller that names a version the cache lacks (`want`: the update the launcher
 *   just found) refetches sooner, at most once every five minutes.
 * - Offline or refused, it answers with what the cache holds and says why in `error`. Nothing throws.
 */

const FRESH_MS = 60 * 60_000
const WANT_RETRY_MS = 5 * 60_000
const MAX_PAGES = 5
const REQUEST_TIMEOUT_MS = 10_000

interface CacheFile {
  etag?: string
  fetchedAt?: number
  /** When we last asked, answered or not: what `want` is throttled on. */
  askedAt?: number
  entries: ChangelogEntry[]
}

export interface ChangelogDeps {
  request?: typeof globalThis.fetch
  now?: () => number
  /** The cache file. Defaults to `changelog.json` under Frizz's cache root. */
  cachePath?: string
  /** A token to raise the rate limit, or undefined to read signed out. */
  token?: () => Promise<string | undefined>
}

interface GithubRelease {
  tag_name?: unknown
  html_url?: unknown
  body?: unknown
  published_at?: unknown
  draft?: unknown
  prerelease?: unknown
}

/** `frizz-server-v0.15.68` → server 0.15.68, `v0.13.27` → shell 0.13.27, anything else → undefined. */
export function parseReleaseTag(tag: string): { package: ChangelogEntry["package"]; version: string } | undefined {
  const server = /^frizz-server-v(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/u.exec(tag)
  if (server) return { package: "server", version: server[1]! }
  const shell = /^v(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/u.exec(tag)
  if (shell) return { package: "shell", version: shell[1]! }
  return undefined
}

/**
 * The notes' opening paragraph, when they open with prose: what the update popover shows beside the
 * version it would install. A heading, list, table, quote, fence or HTML first is not a summary.
 */
export function releaseSummary(body: string): string | undefined {
  const first = body.replace(/\r\n/gu, "\n").trim().split(/\n\s*\n/u)[0]?.trim()
  if (!first || /^(#|[-*+]\s|\d+\.\s|\||>|```|~~~|<)/u.test(first)) return undefined
  return first.replace(/\s*\n\s*/gu, " ")
}

export function releaseEntry(release: GithubRelease): ChangelogEntry | undefined {
  if (release.draft === true || release.prerelease === true) return undefined
  if (typeof release.tag_name !== "string" || typeof release.published_at !== "string") return undefined
  const tag = parseReleaseTag(release.tag_name)
  if (!tag) return undefined
  const body = typeof release.body === "string" ? release.body.replace(/\r\n/gu, "\n").trim() : ""
  const summary = releaseSummary(body)
  return {
    ...tag,
    publishedAt: release.published_at,
    url: typeof release.html_url === "string" ? release.html_url : `https://github.com/${CHANGELOG_REPO}/releases/tag/${release.tag_name}`,
    body,
    ...(summary ? { summary } : {}),
  }
}

const entryKey = (entry: ChangelogEntry) => `${entry.package}@${entry.version}`

/** Newer entries replace older copies of the same release (notes are re-published to fix them). */
export function mergeEntries(old: readonly ChangelogEntry[], fresh: readonly ChangelogEntry[]): ChangelogEntry[] {
  const byKey = new Map(old.map((entry) => [entryKey(entry), entry]))
  for (const entry of fresh) byKey.set(entryKey(entry), entry)
  return [...byKey.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
}

/** The `rel="next"` URL of a GitHub `Link` header. */
function nextPage(link: string | null): string | undefined {
  return link?.split(",").map((part) => /<([^>]+)>;\s*rel="next"/u.exec(part)?.[1]).find(Boolean)
}

function readCache(path: string): CacheFile {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<CacheFile>
    return Array.isArray(raw.entries) ? { ...raw, entries: raw.entries } : { entries: [] }
  } catch {
    return { entries: [] }
  }
}

function writeCache(path: string, cache: CacheFile): void {
  try {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(cache))
    renameSync(tmp, path)
  } catch {
    // A cache that cannot be written is refetched next time; the answer in hand is still right.
  }
}

async function defaultToken(): Promise<string | undefined> {
  if (!githubSignedIn()) return undefined
  try {
    return await frizzGithubToken()
  } catch {
    return undefined
  }
}

export function createChangelogReader(deps: ChangelogDeps = {}) {
  const request = deps.request ?? globalThis.fetch
  const now = deps.now ?? Date.now
  const token = deps.token ?? defaultToken
  const cachePath = () => deps.cachePath ?? join(frizzRoots().cache, "changelog.json")
  let memo: CacheFile | undefined
  let inflight: Promise<ChangelogResult> | undefined
  // Why the last look failed, kept until a look succeeds. Every answer carries it, the throttled ones that
  // follow a failure included: they serve the same cache the failure left, and without it a sheet reopened
  // within five minutes read "No releases yet." after a first fetch that never landed. Not written to disk.
  let lastError: string | undefined

  const load = (): CacheFile => (memo ??= readCache(cachePath()))
  const answer = (cache: CacheFile): ChangelogResult => ({
    entries: cache.entries,
    ...(cache.fetchedAt !== undefined ? { fetchedAt: cache.fetchedAt } : {}),
    ...(lastError ? { error: lastError } : {}),
  })

  const get = async (url: string, headers: Record<string, string>): Promise<Response> => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    timeout.unref?.()
    try {
      return await request(url, { headers, signal: controller.signal })
    } finally {
      clearTimeout(timeout)
    }
  }

  const fetchFresh = async (): Promise<ChangelogResult> => {
    const cache = load()
    const asked = now()
    const auth = await token()
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      "user-agent": "frizz-changelog",
      "x-github-api-version": "2022-11-28",
      ...(auth ? { authorization: `Bearer ${auth}` } : {}),
    }
    // Only page 1 is conditional: its ETag says nothing about the pages behind it.
    const first = cache.entries.length > 0
    try {
      let url: string | undefined = `https://api.github.com/repos/${CHANGELOG_REPO}/releases?per_page=100`
      let response = await get(url, first && cache.etag ? { ...headers, "if-none-match": cache.etag } : headers)
      if (response.status === 304) {
        memo = { ...cache, fetchedAt: asked, askedAt: asked }
        lastError = undefined
        writeCache(cachePath(), memo)
        return answer(memo)
      }
      const etag = response.headers.get("etag") ?? undefined
      const fresh: ChangelogEntry[] = []
      for (let page = 0; ; page++) {
        if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}`)
        const body = (await response.json()) as unknown
        if (!Array.isArray(body)) throw new Error("GitHub answered with something other than a list of releases")
        for (const release of body) {
          const entry = releaseEntry(release as GithubRelease)
          if (entry) fresh.push(entry)
        }
        url = first ? undefined : nextPage(response.headers.get("link"))
        if (!url || page + 1 >= MAX_PAGES) break
        response = await get(url, headers)
      }
      memo = { ...(etag ? { etag } : {}), fetchedAt: asked, askedAt: asked, entries: mergeEntries(cache.entries, fresh) }
      lastError = undefined
      writeCache(cachePath(), memo)
      return answer(memo)
    } catch (error) {
      memo = { ...cache, askedAt: asked }
      const reason = error instanceof Error && error.name === "AbortError" ? "GitHub did not answer in time" : error instanceof Error ? error.message : String(error)
      lastError = `Couldn't reach GitHub: ${reason}`
      return answer(memo)
    }
  }

  return {
    /**
     * The changelog, fetched when the cache is older than an hour, or when `want` names a server version
     * the cache does not hold yet (throttled). Nothing a caller passes skips the throttles: the RPC is open
     * to remote sessions, and GitHub's budget is the machine's.
     */
    async read(options: { want?: string } = {}): Promise<ChangelogResult> {
      const cache = load()
      const age = cache.fetchedAt === undefined ? Number.POSITIVE_INFINITY : now() - cache.fetchedAt
      const sinceAsked = cache.askedAt === undefined ? Number.POSITIVE_INFINITY : now() - cache.askedAt
      const missing = options.want !== undefined && !cache.entries.some((entry) => entry.package === "server" && entry.version === options.want)
      if (age < FRESH_MS && !missing) return answer(cache)
      // Stale or missing, but asked within five minutes: a failed look is not retried on every render.
      if (sinceAsked < WANT_RETRY_MS) return answer(cache)
      return await (inflight ??= fetchFresh().finally(() => { inflight = undefined }))
    },
  }
}

let shared: ReturnType<typeof createChangelogReader> | undefined
/** The server's one reader: every project's router asks it, so they share its cache and its requests. */
export function sharedChangelogReader(): ReturnType<typeof createChangelogReader> {
  return (shared ??= createChangelogReader())
}
