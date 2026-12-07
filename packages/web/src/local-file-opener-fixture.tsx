import { createRoot } from "react-dom/client"
import "./styles.css"
import { DiffBlock } from "./components/DiffBlock.tsx"
import { mdToHtml } from "./lib/markdown.ts"
import { installLocalFileLinkInterceptor } from "./lib/local-file-links.ts"
import { store } from "./store.ts"

// Both destinations a local-file link can have on the board, on one page. A document Frizz renders
// itself — a `.md` file, or a PDF in the browser's own viewer — opens the reader (the interceptor pushes
// a `markdown` drawer and never calls the RPC); anything else is handed to the desktop opener through
// `openLocalFile`. The two readouts below are what the e2e test asserts, so a regression in EITHER
// direction — a Markdown link that launches an editor, a file opening a reader that cannot render it —
// fails loudly rather than looking fine in the markup.
//
// The page also carries the two destinations a worker WRITES rather than spells out: a project-relative
// path and a home-anchored one. Both used to stay relative hrefs, which the browser resolved against
// the thread page — clicking a handoff link navigated to `/thread/<slug>/.frizz/threads/<id>/HANDOFF.md`
// and out of the app. `baseDir`/`homeDir` are what useMarkdownHtml hands the renderer off the board.
const BASE_DIR = "/fixture"
const HOME_DIR = "/fixture/home"
type FixtureWindow = Window & {
  __localFileFixtureOpened?: string[]
  __localFileFixtureDrawers?: () => { kind: string; path?: string }[]
  __localFileFixturePanels?: () => string[]
  __localFileFixtureSplit?: (on: boolean) => void
}

const nativeFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href)
  if (url.pathname === "/_frizz/rpc/openLocalFile") {
    const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string }
    const w = window as FixtureWindow
    w.__localFileFixtureOpened = [...(w.__localFileFixtureOpened ?? []), body.path ?? ""]
    return new Response(JSON.stringify({ result: { action: "copy", path: body.path } }), {
      headers: { "content-type": "application/json", "x-frizz-boot": "local-file-fixture" },
    })
  }
  return nativeFetch(input, init)
}

;(window as FixtureWindow).__localFileFixtureDrawers = () =>
  store.drawers.map((d) => ({ kind: d.kind, path: d.path }))
// The /full page's split reader, which StandaloneThreadPage switches on at a wide window: a text file
// then opens beside the thread instead of in a drawer, and the e2e test asserts an HTML page does not.
;(window as FixtureWindow).__localFileFixturePanels = () => store.filePanels.map((p) => p.path)
;(window as FixtureWindow).__localFileFixtureSplit = (on) => { store.splitFileViewer = on }

installLocalFileLinkInterceptor()
createRoot(document.getElementById("root")!).render(
  <main className="mx-auto max-w-xl p-8">
    <p className="mb-4 text-sm text-muted">Local artifact link fixture</p>
    <div
      className="md-body"
      dangerouslySetInnerHTML={{
        __html: mdToHtml([
          "Read the [review report](/fixture/report.md).",
          "",
          "Open the [signed contract](/fixture/contract.pdf).",
          "",
          "![descriptive alt](/fixture/shot.png)",
          "",
          "The write-up is in [`HANDOFF.md`](.frizz/threads/6d56ea2f/HANDOFF.md).",
          "",
          "The rules are in [`CLAUDE.md`](~/.claude/CLAUDE.md).",
          "",
          // The THIRD destination a worker writes: an editor deep link (`cursor://file/…`), the shape
          // user-level "link every file" instructions prescribe for terminal rendering. It used to
          // survive as a raw anchor the OS resolved — always Cursor, whatever the opener setting said.
          // One `.md` and one not, so BOTH routes are asserted for the scheme form too.
          "The plan survives in [`plan.md`](cursor://file/fixture/plan.md).",
          "",
          "The raw capture is [`trace.json`](vscode://file//fixture/trace.json).",
          "",
          // A self-contained page, linked the way the worker contract tells a worker to link one. It goes
          // to the desktop opener (the browser) at every width — never the source reader beside the
          // thread on a wide /full window — and on a phone opens as source (lib/local-file-links.ts).
          "The options are on [this page](file:///fixture/options.html).",
          "",
          // Both drive separators, a file URL pathname, and an inline Windows screenshot.
          "The Windows write-up is in [`win-report.md`](D:/fixture/win-report.md).",
          "",
          "The Windows capture is [`win-trace.json`](D:%5Cfixture%5Cwin-trace.json).",
          "",
          "The Windows plan is [`win-plan.md`](file:///D:/fixture/win-plan.md).",
          "",
          "![windows alt](D:/fixture/win-shot.png)",
          "",
          // A Windows path through a dot-directory, in the destination AND in prose. CommonMark reads
          // `\.` as an escaped dot, so `fixture\.frizz` used to fuse into `fixture.frizz` in both — a
          // label the reader could not trust and a path the opener could not find (lib/windowsPathEscapes.ts).
          "The scratch note is [`build-gap.md`](D:\\fixture\\.frizz\\threads\\8e51437e\\build-gap.md).",
          "",
          "It also lives at D:\\fixture\\.frizz\\threads\\8e51437e\\build-gap.md in prose.",
        ].join("\n"), { baseDir: BASE_DIR, homeDir: HOME_DIR }),
      }}
    />
    {/* The OTHER producer of a local-file link: a tool card's header path (PathLink), here in its diff
        form. It used to be an `<a href="cursor://file/…">` the OS resolved, so it ignored the opener
        setting entirely and always landed in Cursor. It now takes the same route as everything above —
        including the `.md` split — so both destinations are asserted for it too. The header is also a
        disclosure control, so the click must open the file WITHOUT toggling the block. */}
    <div className="mt-6">
      <DiffBlock edits={[{ file: "/fixture/src/app.ts", old: "a\n", new: "b\n" }]} />
    </div>
    <div className="mt-4">
      <DiffBlock edits={[{ file: "/fixture/notes.md", old: "a\n", new: "b\n" }]} />
    </div>
    {/* A local-file link too long for its line, the way a worker cites code at phone width. It must
        wrap like the prose around it: it was a `<button>`, which a browser always lays out as one
        unbreakable, centered box, so the path dropped whole onto its own centered lines and left its
        parentheses stranded. The heading's code must keep its case under the uppercase `h4`. */}
    <div
      className="md-body mt-6"
      data-case="wrap"
      dangerouslySetInnerHTML={{
        __html: mdToHtml([
          "#### Already in Rust (`packages/engine/crates/typescript-zod` + `crates/typescript-validator`)",
          "",
          "- [`packages/engine/crates/typescript-zod/src/lib.rs`](/fixture/engine/crates/typescript-zod/src/lib.rs) (lines 1–28, 130–337) and its sibling modules already build the AST.",
          "- JavaScript fills only that hole through `nodeToDsl` ([`zod/runtime/emit/const.ts:106, 146–156`](/fixture/zod/runtime/emit/const.ts)). Two rare shapes stay in TypeScript ([`code-red.md:200`](/fixture/code-red.md), [`crates/typescript-zod/src/lib.rs:57, 299–309`](/fixture/engine/crates/typescript-zod/src/lib.rs)):",
        ].join("\n"), { baseDir: BASE_DIR, homeDir: HOME_DIR }),
      }}
    />
  </main>,
)
