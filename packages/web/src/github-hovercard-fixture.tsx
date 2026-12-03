import { createRoot } from "react-dom/client"
import "./styles.css"
import type { GithubRefCard } from "@frizz/shared"
import { GithubHovercards } from "./components/GithubHovercards.tsx"
import { GithubRefCardBody } from "./components/GithubRefCardBody.tsx"
import { setGithubRepo } from "./lib/githubAutolink.ts"
import { useMarkdownHtml } from "./lib/useMarkdown.ts"
import { OPAQUE_SURFACE_BASE } from "./lib/overlaySurface.ts"

// TWO halves, because they answer two different questions.
//
// THE GALLERY is the hovercard's CONTENTS, every state at once, with no network and no pointer — so
// the card can be looked at, measured and cropped.
//
// THE LIVE half below it drives the WHOLE client path in one go: real prose through the real
// `useMarkdownHtml` → the sanitizer's `data-gh-ref` stamp → the batched `githubRefPreview` request →
// the store → the delegated pointer listener → the anchored card. Only `fetch` is stubbed, so
// everything between the markdown and the picture is the shipped code.
//
// THE FONT IS SET FROM THE QUERY STRING (`?font=mono`), because this app ships in two and a fixture
// that sets neither silently renders the MONO default — which is exactly how a glyph measured at a
// 0.00px residual once shipped riding high in the maintainer's sans window (CLAUDE.md).

const NOW = Date.parse("2026-08-14T12:00:00Z")

const base = {
  repo: "nubjs/nub",
  url: "https://github.com/nubjs/nub/issues/660",
  labels: [] as { name: string; color: string }[],
  fetchedAt: NOW,
} as const

const CARDS: { id: string; caption: string; card: GithubRefCard }[] = [
  {
    id: "issue-open",
    caption: "Open issue — the maintainer's reference shot",
    card: {
      ...base,
      ref: "nubjs/nub#660",
      kind: "issue",
      title: "A failing optionalDependency build fails the whole install; npm and pnpm exit 0",
      body: "When an `optionalDependencies` entry has a lifecycle script that exits non-zero, `nub install` fails. npm and pnpm complete the install.",
      state: "OPEN",
      at: "2026-08-02T03:52:56Z",
      authorLogin: "colinhacks",
      labels: [{ name: "bug", color: "d73a4a" }],
      comments: 4,
    },
  },
  {
    id: "issue-closed",
    caption: "Closed issue, several labels",
    card: {
      ...base,
      ref: "nubjs/nub#412",
      kind: "issue",
      title: "Workspace protocol resolution drops the version range",
      body: "A `workspace:^` dependency resolves to the raw folder rather than the published range, so a publish emits an unusable manifest.",
      state: "CLOSED",
      at: "2026-06-11T09:14:00Z",
      authorLogin: "colinhacks",
      labels: [
        { name: "bug", color: "d73a4a" },
        { name: "resolver", color: "0e8a16" },
        { name: "good first issue", color: "7057ff" },
        { name: "pale yellow", color: "fff5b1" },
        { name: "white", color: "ffffff" },
        { name: "near black", color: "010101" },
        { name: "malformed", color: "not-a-color" },
      ],
    },
  },
  {
    id: "issue-not-planned",
    caption: "Closed as not planned — a different answer wearing the same word",
    card: {
      ...base,
      ref: "nubjs/nub#288",
      kind: "issue",
      title: "Add a --legacy-peer-deps alias",
      body: "npm accepts it, so nub should too.",
      state: "CLOSED",
      stateReason: "NOT_PLANNED",
      at: "2026-03-02T16:40:00Z",
      authorLogin: "octocat",
      labels: [{ name: "wontfix", color: "ffffff" }],
    },
  },
  {
    id: "pr-open",
    caption: "Open pull request, ready: into the default branch, checks green, approved",
    card: {
      ...base,
      ref: "nubjs/nub#701",
      kind: "pr",
      url: "https://github.com/nubjs/nub/pull/701",
      title: "resolver: keep an optional-only path optional through the whole graph",
      body: "A package is optional only when every path to it is optional, so one fully-required path keeps it required and its failure still fails the install.",
      state: "OPEN",
      at: "2026-08-12T20:02:00Z",
      authorLogin: "colinhacks",
      labels: [{ name: "enhancement", color: "a2eeef" }],
      additions: 254,
      deletions: 19,
      changedFiles: 4,
      comments: 6,
      baseRef: "main",
      headRef: "optional-paths",
      defaultBranch: "main",
      checks: { total: 18, passing: 18, failing: 0, pending: 0 },
      reviewDecision: "APPROVED",
      mergeStateStatus: "CLEAN",
    },
  },
  {
    id: "pr-stacked",
    caption: "Draft stacked on another branch — the base is amber because it is not main",
    card: {
      ...base,
      ref: "nubjs/nub#712",
      kind: "pr",
      url: "https://github.com/nubjs/nub/pull/712",
      title: "lockfile: record optionality per edge",
      body: "Stacked on #701. Persists the per-edge optional bit so a frozen install reproduces the same skip decisions.",
      state: "DRAFT",
      at: "2026-08-13T15:10:00Z",
      authorLogin: "colinhacks",
      additions: 412,
      deletions: 38,
      changedFiles: 9,
      baseRef: "optional-paths",
      headRef: "lockfile-optional-edges",
      defaultBranch: "main",
      checks: { total: 18, passing: 5, failing: 0, pending: 13 },
      reviewDecision: "REVIEW_REQUIRED",
      mergeStateStatus: "DRAFT",
    },
  },
  {
    id: "pr-blocked",
    caption: "Open but blocked — failing checks, changes requested, conflicts with its base",
    card: {
      ...base,
      ref: "nubjs/nub#698",
      kind: "pr",
      url: "https://github.com/nubjs/nub/pull/698",
      title: "install: retry a failed tarball fetch with backoff",
      body: "Three attempts at 250ms, 1s and 4s before the install fails, with the registry error kept from the last one.",
      state: "OPEN",
      at: "2026-08-09T09:00:00Z",
      authorLogin: "octocat",
      additions: 188,
      deletions: 64,
      changedFiles: 7,
      comments: 14,
      baseRef: "main",
      headRef: "fetch-retry-backoff-with-a-much-longer-branch-name",
      defaultBranch: "main",
      checks: { total: 18, passing: 14, failing: 2, pending: 2 },
      reviewDecision: "CHANGES_REQUESTED",
      mergeStateStatus: "DIRTY",
    },
  },
  {
    id: "pr-fork-queue",
    caption: "From a fork, in the merge queue — the head reads owner:branch",
    card: {
      ...base,
      ref: "nubjs/nub#703",
      kind: "pr",
      url: "https://github.com/nubjs/nub/pull/703",
      title: "docs: explain how optional dependencies are skipped",
      body: "Adds a section to the install guide on what a skipped optional build prints and how to make it fatal.",
      state: "OPEN",
      at: "2026-08-12T08:00:00Z",
      authorLogin: "octocat",
      labels: [{ name: "docs", color: "0075ca" }],
      additions: 42,
      deletions: 3,
      changedFiles: 1,
      comments: 2,
      baseRef: "main",
      headRef: "docs-optional",
      headOwner: "octocat",
      defaultBranch: "main",
      checks: { total: 6, passing: 6, failing: 0, pending: 0 },
      reviewDecision: "APPROVED",
      mergeStateStatus: "CLEAN",
      inMergeQueue: true,
    },
  },
  {
    id: "pr-gated",
    caption: "A first-time contributor's fork PR whose workflows wait for a maintainer's approval",
    card: {
      ...base,
      ref: "nubjs/nub#706",
      kind: "pr",
      url: "https://github.com/nubjs/nub/pull/706",
      title: "cli: accept --frozen as an alias of --frozen-lockfile",
      body: "Matches what pnpm and yarn accept, so a CI script ported from either keeps working.",
      state: "OPEN",
      at: "2026-08-13T18:00:00Z",
      authorLogin: "octocat",
      additions: 14,
      deletions: 2,
      changedFiles: 2,
      baseRef: "main",
      headRef: "frozen-alias",
      headOwner: "octocat",
      defaultBranch: "main",
      checks: { total: 3, passing: 3, failing: 0, pending: 0, gated: 4 },
      reviewDecision: "REVIEW_REQUIRED",
      mergeStateStatus: "BLOCKED",
    },
  },
  {
    id: "pr-legacy",
    caption: "A card from a server without the new fields — draws exactly as before",
    card: {
      ...base,
      ref: "nubjs/nub#699",
      kind: "pr",
      url: "https://github.com/nubjs/nub/pull/699",
      title: "resolver: dedupe peer ranges before solving",
      body: "",
      state: "OPEN",
      at: "2026-08-10T08:00:00Z",
      authorLogin: "colinhacks",
      additions: 31,
      deletions: 12,
    },
  },
  {
    id: "pr-draft",
    caption: "Draft — not ready for you, and the pill is the only thing that says so",
    card: {
      ...base,
      ref: "nubjs/nub#705",
      kind: "pr",
      url: "https://github.com/nubjs/nub/pull/705",
      title: "wip: teach the lockfile reader about optionality",
      body: "",
      state: "DRAFT",
      at: "2026-08-13T11:30:00Z",
      authorLogin: "colinhacks",
    },
  },
  {
    id: "pr-merged",
    caption: "Merged — the byline names who merged it; no status row",
    card: {
      ...base,
      ref: "nubjs/nub#690",
      kind: "pr",
      url: "https://github.com/nubjs/nub/pull/690",
      title: "install: warn rather than fail when an optional build exits non-zero",
      body: "Skip-and-record, not skip-and-hide: each skipped package is warned with the build error.",
      state: "MERGED",
      at: "2026-07-30T08:00:00Z",
      authorLogin: "octocat",
      additions: 76,
      deletions: 12,
      changedFiles: 3,
      comments: 5,
      baseRef: "main",
      headRef: "warn-optional-builds",
      defaultBranch: "main",
      checks: { total: 18, passing: 18, failing: 0, pending: 0 },
      mergeStateStatus: "UNKNOWN",
      mergedAt: "2026-07-31T10:00:00Z",
      mergedBy: "colinhacks",
    },
  },
  {
    id: "pr-closed",
    caption: "Closed without merging",
    card: {
      ...base,
      ref: "nubjs/nub#655",
      kind: "pr",
      url: "https://github.com/nubjs/nub/pull/655",
      title: "Try treating every failed build as non-fatal",
      body: "Superseded — this made a required dependency's failure invisible too.",
      state: "CLOSED",
      at: "2026-07-20T08:00:00Z",
      authorLogin: "octocat",
      additions: 3,
      deletions: 41,
      changedFiles: 2,
      baseRef: "main",
      headRef: "all-builds-non-fatal",
      defaultBranch: "main",
    },
  },
  {
    id: "commit",
    caption: "Commit — the maintainer's second reference shot",
    card: {
      ...base,
      ref: "nubjs/nub@92ed4cc",
      kind: "commit",
      url: "https://github.com/nubjs/nub/commit/92ed4cc",
      title: "aube: an optional dependency's build failure no longer fails the install",
      body: "A package reachable only through `optionalDependencies` is one the project declared it can live without, so npm and pnpm both treat a failed build for it as non-fatal. aube failed the whole install: `run_dep_lifecycle_scripts` never consulted optionality at all.",
      state: "",
      at: "2026-07-31T10:55:44Z",
      authorName: "Colin McDonnell",
      additions: 254,
      deletions: 19,
      changedFiles: 4,
    },
  },
  {
    id: "commit-tiny",
    caption: "A one-line commit — no body, no diffstat to draw",
    card: {
      ...base,
      ref: "nubjs/nub@af3901b",
      kind: "commit",
      url: "https://github.com/nubjs/nub/commit/af3901b",
      title: "docs: fix a typo in the install guide",
      body: "",
      state: "",
      at: "2026-08-14T10:30:00Z",
      authorName: "Colin McDonnell",
      additions: 1,
      deletions: 1,
    },
  },
]

// The batched request the store makes, answered locally. It is the ONLY thing stubbed here: the
// request is still built, sent and parsed by lib/githubHovercards.ts, so a regression in the batching
// or the ref harvesting still fails this fixture.
const BY_REF = new Map(CARDS.map(({ card }) => [card.ref, card]))
// What a REFRESH (the hover's revalidation) answers for a PR whose state moved since the page loaded:
// the stacked draft's checks finished. A plain batch still gets the original card, so a refresh is the
// only way this newer one reaches the screen.
const AFTER_REFRESH = new Map<string, GithubRefCard>([
  ["nubjs/nub#712", { ...BY_REF.get("nubjs/nub#712")!, checks: { total: 18, passing: 18, failing: 0, pending: 0 } }],
])
const originalFetch = globalThis.fetch.bind(globalThis)
let requestLog: string[][] = []

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  if (!url.includes("githubRefPreview")) return originalFetch(input as RequestInfo, init)
  const request = JSON.parse(new URL(url, location.origin).searchParams.get("input") ?? "{}") as { refs?: string[]; refresh?: boolean }
  const refs: string[] = request.refs ?? []
  requestLog.push(refs)
  ;(window as unknown as { __ghRefRequests: string[][] }).__ghRefRequests = requestLog
  // Stamp the fetch time the way the SERVER does, so the client's own staleness rule is exercised
  // against a real clock. `?stale=1` back-dates it past the TTL, which is the only way to drive the
  // hover's stale-while-revalidate branch deterministically.
  // `?age=<seconds>` back-dates it by exactly that much, which is how the SHORTER life of a PR whose
  // checks are still running is driven: at `?age=20` a settled card is fresh and a running one is stale.
  const params = new URLSearchParams(location.search)
  const stampedAt = request.refresh ? Date.now() : params.has("stale") ? Date.now() - 10 * 60_000 : Date.now() - Number(params.get("age") ?? 0) * 1000
  const cards = refs
    .map((ref) => (request.refresh ? (AFTER_REFRESH.get(ref) ?? BY_REF.get(ref)) : BY_REF.get(ref)))
    .filter(Boolean)
    .map((card) => ({ ...card!, fetchedAt: stampedAt }))
  const missing = refs.filter((ref) => !BY_REF.has(ref))
  // A beat of latency, so a hover that lands before the batch returns is exercised rather than
  // accidentally always racing ahead of it.
  await new Promise((r) => setTimeout(r, 120))
  return new Response(JSON.stringify({ result: { cards, missing } }), { status: 200, headers: { "content-type": "application/json" } })
}) as typeof globalThis.fetch

const PROSE = `An open issue #660, a merged pull request #690, a draft #705 and the commit
nubjs/nub@92ed4cc. A ready pull request #701 and a stacked draft #712 whose checks are still running. A number that names nothing: #4242. The author's literal bytes stay literal:
\`#660\`.`

function LiveProse() {
  return <div className="md-body" data-live-prose dangerouslySetInnerHTML={{ __html: useMarkdownHtml(PROSE) }} />
}

function Fixture() {
  return (
    <main className="mx-auto max-w-5xl p-8">
      <p className="mb-6 text-sm text-muted">
        GitHub hovercard contents — font: <code>{document.documentElement.dataset.font}</code>
      </p>
      <div className="flex flex-wrap items-start gap-6">
        {CARDS.map(({ id, caption, card }) => (
          <section key={id} data-case={id} className="flex flex-col gap-2">
            <div className="max-w-[362px] text-xs text-muted">{caption}</div>
            {/* The same surface + radius PopoverContent gives it in the app, so what is measured here
                is what ships rather than a bare panel. */}
            <div data-card className={`${OPAQUE_SURFACE_BASE} self-start overflow-hidden rounded-lg`}>
              <GithubRefCardBody card={card} nowMs={NOW} />
            </div>
          </section>
        ))}
      </div>

      <section data-live className="mt-10 flex flex-col gap-2 border-t border-border pt-6">
        <div className="text-xs text-muted">
          Live: real markdown → real anchors → the batched request → hover. Point at any reference.
        </div>
        <LiveProse />
      </section>
      <GithubHovercards />
    </main>
  )
}

const font = new URLSearchParams(location.search).get("font")
document.documentElement.dataset.font = font === "mono" ? "mono" : "sans"
const theme = new URLSearchParams(location.search).get("theme")
document.documentElement.dataset.theme = theme === "light" ? "light" : "dark"
// The autolinker is inert until the board hands it a repo, exactly as in the app.
setGithubRepo("nubjs/nub")
createRoot(document.getElementById("root")!).render(<Fixture />)
