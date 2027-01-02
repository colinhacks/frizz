import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { test, type TestContext } from "node:test"
import { Worker } from "node:worker_threads"
import { detectProjectIcon, gitBlobHash, iconMediaType, projectIconCandidates, projectIconDataUri } from "./project-icon.ts"
import { iconComposerSvg, readIconBytes } from "./icon-composer.ts"
import { clearProjectIcon, registerProject, registryPath } from "./project-registry.ts"

// EVERY RULE HERE WAS DERIVED FROM REAL REPOSITORIES, not invented. The scan was run across 116 git
// checkouts on the author's machine (2026-08-06) and each of these tests pins a case it got WRONG on
// that pass — which repository, and what it picked instead, is named in the test. That is the only
// reason to believe the scoring means anything: nothing here is a rule the implementation and the
// test agreed on between themselves.

function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33)
  buffer.writeUInt32BE(0x89504e47, 0)
  buffer.writeUInt32BE(0x0d0a1a0a, 4)
  buffer.writeUInt32BE(13, 8)
  buffer.write("IHDR", 12, "ascii")
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

/**
 * A COLOURED svg — which is what a real logo is, and therefore the right default for these fixtures.
 * The fill matters: a colourless SVG is deliberately demoted (it is a tint-me glyph, not a logo), so a
 * helper that emitted no colour would quietly make every fixture below test the glyph path instead.
 */
const svg = (width: number, height = width) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><path fill="#e8b923" d="M0 0z"/></svg>`

/** The Simple-Icons shape: no fill anywhere, so it inherits — and through an `<img>` paints black. */
const glyph = (width: number, height = width) =>
  `<svg role="img" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><path d="M0 0z"/></svg>`

/** Build a throwaway project tree. Values are file contents; a Buffer is written as bytes. */
function project(t: TestContext, name: string, files: Record<string, Buffer | string>): string {
  const root = join(mkdtempSync(join(tmpdir(), "frizz-icon-")), name)
  t.after(() => rmSync(dirname(root), { recursive: true, force: true }))
  for (const [path, contents] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, contents)
  }
  return root
}

/** The winner's path, relative to the project root — what the assertions read most clearly. */
function picked(root: string): string | undefined {
  const best = detectProjectIcon(root)
  return best && relative(root, best.path)
}

test("the larger square sibling beats the favicon that led us to its directory", (t) => {
  // The whole premise: a favicon marks the directory, and the icon a person would have chosen is the
  // big one sitting beside it.
  const root = project(t, "app", {
    "public/favicon.ico": png(32, 32),
    "public/apple-touch-icon.png": png(180, 180),
  })
  assert.equal(picked(root), join("public", "apple-touch-icon.png"))
})

test("a favicon's directory lifts its neighbours over an icon from an unrelated folder", (t) => {
  const root = project(t, "app", {
    "public/favicon.ico": png(48, 48),
    "public/icon.png": png(192, 192),
    "docs/assets/icon.png": png(192, 192),
  })
  assert.equal(picked(root), join("public", "icon.png"))
})

test("a root logo.svg beats a bigger icon buried in a docs site (zod)", (t) => {
  // Measured wrong: zod's root `logo.svg` lost to `packages/docs-v3/static/android-chrome-512x512.png`
  // by one point. The root file is the logo; the deep PNG is a build artifact of it.
  const root = project(t, "zod", {
    "logo.svg": svg(200),
    "packages/docs-v3/static/favicon.ico": png(48, 48),
    "packages/docs-v3/static/android-chrome-512x512.png": png(512, 512),
  })
  assert.equal(picked(root), "logo.svg")
})

test("a project's own icon beats another project's logo sitting in the same folder (colinhacks)", (t) => {
  // Measured wrong: a personal site's `public/` holds `trpc-logo.svg` and `zod-logo.svg` beside its
  // own `icon.png`, and the scan handed the site trpc's logo.
  const root = project(t, "colinhacks", {
    "public/icon.png": png(387, 387),
    "public/trpc-logo.svg": svg(200),
    "public/zod-logo.svg": svg(200),
  })
  assert.equal(picked(root), join("public", "icon.png"))
})

test("the unqualified mark beats its light variant (opencode)", (t) => {
  // Measured wrong: `mark-light.svg` and `mark.svg` tied and alphabetical order handed the rail the
  // light-background mark, against dark chrome.
  const root = project(t, "opencode", {
    "packages/identity/mark.svg": svg(64),
    "packages/identity/mark-light.svg": svg(64),
    "packages/identity/mark-dark.svg": svg(64),
  })
  assert.equal(picked(root), join("packages", "identity", "mark.svg"))
})

test("the source copy beats the identical one in build output (dpclytics)", (t) => {
  const root = project(t, "site", {
    "public/favicon.ico": png(256, 256),
    "build/favicon.ico": png(256, 256),
  })
  assert.equal(picked(root), join("public", "favicon.ico"))
})

test("a file named after the project counts as its icon", (t) => {
  const root = project(t, "boron", { "assets/boron.png": png(256, 256) })
  assert.equal(picked(root), join("assets", "boron.png"))
})

test("a web manifest's icons[] are candidates, resolved against the manifest (virgil)", (t) => {
  // The only route by which `logo512.png` — a name no pattern matches — is found at all.
  const root = project(t, "virgil", {
    "packages/app/public/manifest.json": JSON.stringify({
      icons: [
        { src: "logo192.png", sizes: "192x192" },
        { src: "/logo512.png", sizes: "512x512" },
        { src: "https://cdn.example.com/remote.png" },
      ],
    }),
    "packages/app/public/logo192.png": png(192, 192),
    "packages/app/public/logo512.png": png(512, 512),
  })
  assert.equal(picked(root), join("packages", "app", "public", "logo512.png"))
})

test("a cache-busted manifest src still resolves (frizz's own manifest carries ?v=)", (t) => {
  // `/logo512.png?v=5` joined verbatim is a path that cannot exist, which would
  // drop every icon the manifest declares and leave the project with none.
  const root = project(t, "busted", {
    "public/manifest.webmanifest": JSON.stringify({
      icons: [
        { src: "/logo512.png?v=5", sizes: "512x512" },
        { src: "/logo192.png#hash", sizes: "192x192" },
      ],
    }),
    "public/logo512.png": png(512, 512),
    "public/logo192.png": png(192, 192),
  })
  assert.equal(picked(root), join("public", "logo512.png"))
})

test("a monorepo's web package is reached, though no fixed table could name it", (t) => {
  const root = project(t, "mono", { "apps/whatever-we-called-it/public/icon.png": png(512, 512) })
  assert.equal(picked(root), join("apps", "whatever-we-called-it", "public", "icon.png"))
})

test("a wordmark and a social card are not icons, however large", (t) => {
  const root = project(t, "app", {
    // 1200×630 in `public/` beside the favicon: the largest image in a great many repos.
    "public/og-image.png": png(1200, 630),
    "public/logo.svg": svg(320, 64), // a wide wordmark
    "public/favicon.ico": png(64, 64),
  })
  assert.equal(picked(root), join("public", "favicon.ico"))
})

test("a square og-image is refused by name, not left to the aspect gate", (t) => {
  const root = project(t, "app", { "public/og-image.png": png(1024, 1024) })
  assert.equal(picked(root), undefined)
})

test("an image too small to survive being drawn at 32px is not offered", (t) => {
  const root = project(t, "app", { "favicon.ico": png(16, 16) })
  assert.equal(picked(root), undefined)
})

test("a photo nobody named like an icon is not a candidate", (t) => {
  // Without the "something must vouch for this file" rule, every repo with a square image in
  // `public/` gets it as its icon.
  const root = project(t, "app", { "public/team-photo.png": png(600, 600) })
  assert.equal(picked(root), undefined)
})

test("a library that ships no images at all resolves to nothing, not to a guess", (t) => {
  const root = project(t, "nub", { "README.md": "# nub", "src/index.ts": "export {}" })
  assert.equal(detectProjectIcon(root), undefined)
})

test("node_modules is never walked, however many icons are in it", (t) => {
  const root = project(t, "app", {
    "node_modules/some-dep/public/icon.png": png(512, 512),
    "public/icon.png": png(64, 64),
  })
  assert.equal(picked(root), join("public", "icon.png"))
})

test("the reason names the size, the evidence and the place", (t) => {
  const root = project(t, "app", { "public/favicon.ico": png(48, 48), "public/logo.svg": svg(64) })
  const best = detectProjectIcon(root)
  assert.equal(best?.reason, "scalable, the project logo, in public")
  assert.match(projectIconCandidates(root)[1]!.reason, /^48×48, the favicon, in public$/u)
})

test("an SVG favicon is the mark itself and beats a raster cut of it (Frizz)", (t) => {
  // Measured wrong: Frizz's `packages/web/public/` holds `favicon.svg` beside `icon-512.png`, a raster
  // of the same mark, and the PNG won 75 to 62 because `favicon` scores as the 16px raster browsers ask
  // for. Scalable, it is the logo, and it outranks the PNG on format as any SVG of equal standing does.
  const root = project(t, "frizz", {
    "packages/web/public/favicon.svg": svg(512),
    "packages/web/public/favicon-32.png": png(32, 32),
    "packages/web/public/icon-512.png": png(512, 512),
    "packages/web/public/apple-touch-icon.png": png(180, 180),
  })
  assert.equal(picked(root), join("packages", "web", "public", "favicon.svg"))
})

test("a folder of ordinary images does not spend the scan's budget (Pullfrog, on #217)", (t) => {
  // 400 photos in a root `public/assets/images` used to fill the 400-file cap before the scan reached
  // the monorepo member holding the real favicon, and the picker offered nothing at all.
  const photos = Object.fromEntries(Array.from({ length: 420 }, (_, i) => [`public/assets/images/photo-${i}.svg`, svg(64)]))
  const root = project(t, "mono", { ...photos, "apps/site/public/favicon.svg": svg(64) })
  assert.equal(picked(root), join("apps", "site", "public", "favicon.svg"))
})

test("a favicon under public/assets/icons is found (a Starlight docs site)", (t) => {
  // Measured wrong: a docs site declares `web/public/assets/icons/favicon.svg` as its icon, and the
  // scan never entered `public/assets/icons`, so the picker offered the 48px `favicon.ico` alone.
  const root = project(t, "docs-site", {
    "web/public/favicon.ico": png(48, 48),
    "web/public/assets/icons/favicon.svg": svg(1024),
  })
  assert.equal(picked(root), join("web", "public", "assets", "icons", "favicon.svg"))
})

/** Mintlify's starter `favicon.svg` (a green leaf), byte for byte as `mintlify/starter` shipped it 2025-02 to 2026-03. */
const MINTLIFY_STARTER_FAVICON = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M9.06145 23.1079C5.26816 22.3769 -3.39077 20.6274 1.4173 5.06384C9.6344 6.09939 16.9728 14.0644 9.06145 23.1079Z" fill="url(#paint0_linear_17557_2021)"/>
<path d="M8.91928 23.0939C5.27642 21.2223 0.78371 4.20891 17.0071 0C20.7569 7.19341 19.6212 16.5452 8.91928 23.0939Z" fill="url(#paint1_linear_17557_2021)"/>
<path d="M8.91388 23.0788C8.73534 19.8817 10.1585 9.08525 23.5699 13.1107C23.1812 20.1229 18.984 26.4182 8.91388 23.0788Z" fill="url(#paint2_linear_17557_2021)"/>
<defs>
<linearGradient id="paint0_linear_17557_2021" x1="3.77557" y1="5.91571" x2="5.23185" y2="21.5589" gradientUnits="userSpaceOnUse">
<stop stop-color="#18E299"/>
<stop offset="1" stop-color="#15803D"/>
</linearGradient>
<linearGradient id="paint1_linear_17557_2021" x1="12.1711" y1="-0.718425" x2="10.1897" y2="22.9832" gradientUnits="userSpaceOnUse">
<stop stop-color="#16A34A"/>
<stop offset="1" stop-color="#4ADE80"/>
</linearGradient>
<linearGradient id="paint2_linear_17557_2021" x1="23.1327" y1="15.353" x2="9.33841" y2="18.5196" gradientUnits="userSpaceOnUse">
<stop stop-color="#4ADE80"/>
<stop offset="1" stop-color="#0D9373"/>
</linearGradient>
</defs>
</svg>
`

test("a docs starter's leftover favicon is never the project's icon (opencode)", (t) => {
  // Measured wrong: opencode's `packages/docs/` still holds Mintlify's leaf as `favicon.svg`, and once a
  // scalable favicon scored as a logo, the leaf took the rail from `packages/identity/mark.svg`.
  const root = project(t, "opencode", {
    "packages/identity/mark.svg": svg(512),
    "packages/docs/favicon.svg": MINTLIFY_STARTER_FAVICON,
  })
  assert.equal(gitBlobHash(Buffer.from(MINTLIFY_STARTER_FAVICON)), "b785c738bf178e7072e15ad6770e13ad1032d54b")
  assert.deepEqual(projectIconCandidates(root).map((candidate) => relative(root, candidate.path)), [join("packages", "identity", "mark.svg")])
})

test("the icon a site's page declares is the pick, under a name no rule reads as an icon (opencode)", (t) => {
  // opencode's app links `/favicon-v3.svg`. The name table reads `favicon-v3` as nothing, so the scan
  // passed over the mark the site itself names and wore the 192px raster beside it.
  const root = project(t, "opencode", {
    "packages/app/index.html": `<head>\n  <link rel="icon" type="image/svg+xml" href="/favicon-v3.svg?v=3" />\n</head>`,
    "packages/app/public/favicon-v3.svg": svg(64),
    "packages/app/public/icon-192.png": png(192, 192),
  })
  assert.equal(picked(root), join("packages", "app", "public", "favicon-v3.svg"))
})

test("each docs framework's favicon setting is read from where that framework serves it", (t) => {
  // Every file is named `k`, which vouches for nothing, and most sit in folders the table never lists:
  // only the declaration can find them. A Starlight docs site's config is the case that started this.
  const cases: [string, Record<string, string | Buffer>, string][] = [
    ["starlight", { "web/astro.config.mjs": `starlight({ favicon: '/brand-assets/k.svg' })`, "web/public/brand-assets/k.svg": svg(64) }, "web/public/brand-assets/k.svg"],
    ["docusaurus", { "website/docusaurus.config.ts": `export default { favicon: "img/brand/k.svg" }`, "website/static/img/brand/k.svg": svg(64) }, "website/static/img/brand/k.svg"],
    // knex's VitePress serves from `docs/src/`, so its public directory is `docs/src/public/`.
    ["vitepress", { "docs/.vitepress/config.mts": `head: [['link', { href: '/k.svg', rel: 'icon' }]]`, "docs/src/public/k.svg": svg(64) }, "docs/src/public/k.svg"],
    ["mintlify", { "docs/docs.json": JSON.stringify({ favicon: { light: "/k-missing.svg", dark: "/k.svg" } }), "docs/k.svg": svg(64) }, "docs/k.svg"],
    ["sveltekit", { "src/app.html": `<link rel="icon" href="%sveltekit.assets%/k.png" />`, "static/k.png": png(256, 256) }, "static/k.png"],
    ["create-react-app", { "public/index.html": `<link rel="apple-touch-icon" href="%PUBLIC_URL%/k.png" />`, "public/k.png": png(192, 192) }, "public/k.png"],
    // A plain site serves from its own directory: Frizz's `site/index.html` links `/favicon.svg` beside it.
    ["plain", { "site/index.html": `<link rel="shortcut icon" href="/media/k.svg">`, "site/media/k.svg": svg(64) }, "site/media/k.svg"],
  ]
  for (const [name, files, expected] of cases) assert.equal(picked(project(t, name, files)), expected, name)
})

test("a starter's declared framework mark is never vouched for by its declaration (Vite)", (t) => {
  // Every app `npm create vite` makes links `/vite.svg` from its `index.html` until someone replaces it.
  const app = project(t, "app", { "index.html": `<link rel="icon" type="image/svg+xml" href="/vite.svg" />`, "public/vite.svg": svg(64) })
  assert.deepEqual(projectIconCandidates(app), [])
  // Vite's own repo is still vouched for, by its name.
  const vite = project(t, "vite", { "index.html": `<link rel="icon" href="/vite.svg" />`, "public/vite.svg": svg(64) })
  assert.equal(picked(vite), join("public", "vite.svg"))
})

test("a declaration never leads out of the project, to a URL or to inline data", (t) => {
  const root = project(t, "site", {
    "../outside.svg": svg(64),
    "index.html": [
      `<link rel="icon" href="../outside.svg">`,
      `<link rel="icon" href="https://cdn.example.com/k.svg">`,
      `<link rel="icon" href="//cdn.example.com/k.svg">`,
      `<link rel="icon" href="data:image/svg+xml,%3Csvg%3E">`,
      `<link rel="mask-icon" href="/pin.svg">`,
    ].join("\n"),
    "public/pin.svg": svg(64),
  })
  assert.deepEqual(projectIconCandidates(root), [])
})

test("a site's declared SVG favicon beats the README's logo in the project root (scythe)", (t) => {
  // The favicon is the mark drawn for a small square; scythe's root `logo.svg` is the README's, with the
  // project's name set under the mark.
  const root = project(t, "scythe", {
    "logo.svg": svg(512),
    "website/index.html": `<link rel="icon" type="image/svg+xml" href="/favicon.svg" />`,
    "website/public/favicon.svg": svg(64),
  })
  assert.equal(picked(root), join("website", "public", "favicon.svg"))
})

test("a malformed manifest and an unreadable image are skipped, not thrown", (t) => {
  const root = project(t, "app", {
    "public/manifest.json": "{ this is not json",
    "public/icon.png": Buffer.from("not really a png"),
    "public/logo.svg": svg(64),
  })
  assert.equal(picked(root), join("public", "logo.svg"))
})

test("only formats a browser will render in an <img> are servable", () => {
  assert.equal(iconMediaType("/x/icon.svg"), "image/svg+xml")
  assert.equal(iconMediaType("/x/FAVICON.ICO"), "image/x-icon")
  assert.equal(iconMediaType("/x/icon.png"), "image/png")
  assert.equal(iconMediaType("/x/icon.bmp"), undefined)
  assert.equal(iconMediaType("/x/icon.pdf"), undefined)
})

test("a site in a SUBDIRECTORY is looked in — site/public, not just site (nub)", (t) => {
  // The real miss, and the reason the directory table became a cross product. nub keeps a complete
  // icon set at `site/public/`; the old table listed `site` and `public` separately but never their
  // combination, so the scan came back empty on a repo that plainly has a logo.
  const root = project(t, "nub", {
    "site/public/icon.svg": svg(512),
    "site/public/favicon.ico": png(48, 48),
    "site/public/icon-512.png": png(512, 512),
  })
  assert.equal(picked(root), join("site", "public", "icon.svg"))
})

test("every host directory gets its own asset directories", (t) => {
  // One case per family, so a future edit to HOST_DIRECTORIES cannot silently drop one.
  for (const [host, asset] of [
    ["web", "public"],
    ["www", "static/img"],
    ["docs", "public"],
    ["frontend", "assets"],
    ["client", "public"],
    ["website", "static"],
  ] as const) {
    const root = project(t, `host-${host}`, { [`${host}/${asset}/icon.png`]: png(512, 512) })
    assert.equal(picked(root), join(host, ...asset.split("/"), "icon.png"), `${host}/${asset}`)
  }
})

test("a host that does not exist costs nothing and finds nothing", (t) => {
  const root = project(t, "plain", { "README.md": "# plain", "src/index.ts": "export {}" })
  assert.equal(detectProjectIcon(root), undefined)
})

test("a colourless glyph loses to the coloured logo beside it (bun)", (t) => {
  // Measured: bun's `site/public/icon.svg` is a Simple Icons glyph with no fill — solid black through
  // an <img> — and `logo.svg` next to it carries the six brand colours. Both scored 76 and the tie
  // went alphabetically to the black one, so the rail wore a black tile for bun.
  const root = project(t, "bun", {
    "site/public/icon.svg": glyph(24),
    "site/public/logo.svg": `<svg viewBox="0 0 80 70"><path style="fill:#fbf0df" d="M0 0z"/><path style="fill:#f6dece" d="M1 1z"/></svg>`,
  })
  assert.equal(picked(root), join("site", "public", "logo.svg"))
})

test("...and the reason says why it lost", (t) => {
  const root = project(t, "bun", {
    "public/icon.svg": glyph(24),
  })
  assert.match(detectProjectIcon(root)?.reason ?? "", /no color of its own/u)
})

test("a colourless glyph is still better than nothing when it is all there is", (t) => {
  // A dark silhouette on the tile identifies a project; the monogram fallback does not. The penalty
  // orders candidates, it does not disqualify one.
  const root = project(t, "glyphy", {
    "public/icon.svg": glyph(24),
  })
  assert.equal(picked(root), join("public", "icon.svg"))
})

test("a brand kit's square cut beats the small touch icon the app ships (pullfrog)", (t) => {
  // Measured wrong: Pullfrog keeps its logo in `public/logos/`, which was never searched, under names
  // nothing recognised — so the rail wore `app/apple-icon.png`, a 180px disc inside a square tile,
  // while a 600px square of the same frog sat unread. The sizes and names are the real ones.
  const root = project(t, "app", {
    "app/favicon.ico": png(48, 48),
    "app/apple-icon.png": png(180, 180),
    "public/favicon.ico": png(48, 48),
    "public/favicon-96x96.png": png(96, 96),
    "public/logos/frog-green-square.png": png(600, 600),
    "public/logos/frog-white-square.png": png(600, 600),
    "public/logos/frog-green-square-border.png": png(600, 600),
    "public/logos/frog-green-circle.png": png(600, 600),
    "public/logos/green-wordmark.png": png(937, 219),
  })
  const candidates = projectIconCandidates(root).map((candidate) => relative(root, candidate.path))
  // The brand colour ahead of its white rendition, and neither the circle nor the bordered square
  // offered at all: the kit vouches for a file only where its name says which cut it is.
  assert.deepEqual(candidates.slice(0, 3), [
    join("public", "logos", "frog-green-square.png"),
    join("public", "logos", "frog-white-square.png"),
    join("app", "apple-icon.png"),
  ])
  assert.ok(!candidates.some((path) => /circle|border|wordmark/u.test(path)))
  assert.equal(detectProjectIcon(root)?.reason, "600×600, the square logo, in public/logos")
})

test("-square outside a brand kit is a crop, not a logo", (t) => {
  // The directory is half the evidence. `public/` holds any image a site serves, and plenty of them
  // are cut square.
  const root = project(t, "app", { "public/team-square.png": png(600, 600) })
  assert.equal(picked(root), undefined)
})

test("a name that already vouches for itself keeps its meaning when it says square", (t) => {
  // `logo-square` used to read as a QUALIFIED logo — the rule for `zod-logo`, somebody else's — and
  // lost to the favicon's 96px sibling.
  const root = project(t, "app", {
    "public/favicon.ico": png(48, 48),
    "public/favicon-96x96.png": png(96, 96),
    "assets/logo-square.png": png(96, 96),
    "assets/logo-square-dark.png": png(96, 96),
  })
  assert.equal(picked(root), join("assets", "logo-square.png"))
  assert.match(detectProjectIcon(root)?.reason ?? "", /the project logo/u)
})

test("a raster is never penalised for colour, because we cannot read it from the header", (t) => {
  const root = project(t, "app", { "public/icon.png": png(512, 512), "public/logo.svg": svg(24) })
  // Both are legitimate; the SVG wins on format as it always did, and the PNG is not demoted.
  assert.equal(picked(root), join("public", "logo.svg"))
  assert.ok(projectIconCandidates(root).some((c) => c.path.endsWith("icon.png")))
})

/** An `.appiconset`'s manifest, in the shape Xcode writes. */
function appIconContents(images: Record<string, unknown>[]): string {
  return JSON.stringify({ images, info: { author: "xcode", version: 1 } })
}

test("an iOS app's icon is found in its asset catalog, named by Contents.json", (t) => {
  // Measured wrong on 2026-12-03: an iOS app keeps a 1024px icon here and scanned clean, because nothing
  // entered `ios/`. The dark and tinted entries are the real file's, and carry no filename.
  const root = project(t, "ios-app", {
    "ios/project.yml": "name: Example",
    "ios/App/ExampleApp.swift": "",
    "ios/App/Assets.xcassets/Contents.json": "{}",
    "ios/App/Assets.xcassets/AppIcon.appiconset/Contents.json": appIconContents([
      { filename: "AppIcon.png", idiom: "universal", platform: "ios", size: "1024x1024" },
      { appearances: [{ appearance: "luminosity", value: "dark" }], idiom: "universal", platform: "ios", size: "1024x1024" },
    ]),
    "ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon.png": png(1024, 1024),
    // A stray image the set does not use: Xcode keeps whatever was dropped in the folder.
    "ios/App/Assets.xcassets/AppIcon.appiconset/old-draft.png": png(2048, 2048),
  })
  assert.equal(picked(root), join("ios", "App", "Assets.xcassets", "AppIcon.appiconset", "AppIcon.png"))
  assert.equal(
    detectProjectIcon(root)?.reason,
    "1024×1024, the app icon in its Xcode asset catalog, in ios/App/Assets.xcassets/AppIcon.appiconset",
  )
  assert.ok(!projectIconCandidates(root).some((candidate) => candidate.path.endsWith("old-draft.png")))
})

test("the catalog's largest slot wins, and its dark variant only when there is no plain one", (t) => {
  // Flutter's layout and file names; Capacitor's second `App/` sits beside `App.xcodeproj`, two levels
  // below `ios/`, and is reached through the project file rather than a walk.
  const flutter = project(t, "flutter_app", {
    "ios/Runner.xcodeproj/project.pbxproj": "",
    "ios/Runner/Assets.xcassets/AppIcon.appiconset/Contents.json": appIconContents([
      { size: "20x20", idiom: "iphone", filename: "Icon-App-20x20@2x.png", scale: "2x" },
      { size: "60x60", idiom: "iphone", filename: "Icon-App-60x60@3x.png", scale: "3x" },
      { size: "1024x1024", idiom: "ios-marketing", filename: "Icon-App-1024x1024@1x.png", scale: "1x" },
    ]),
    "ios/Runner/Assets.xcassets/AppIcon.appiconset/Icon-App-20x20@2x.png": png(40, 40),
    "ios/Runner/Assets.xcassets/AppIcon.appiconset/Icon-App-60x60@3x.png": png(180, 180),
    "ios/Runner/Assets.xcassets/AppIcon.appiconset/Icon-App-1024x1024@1x.png": png(1024, 1024),
  })
  assert.equal(picked(flutter), join("ios", "Runner", "Assets.xcassets", "AppIcon.appiconset", "Icon-App-1024x1024@1x.png"))

  const capacitor = project(t, "capacitor", {
    "ios/App/App.xcodeproj/project.pbxproj": "",
    "ios/App/Pods/Some/Assets.xcassets/AppIcon.appiconset/AppIcon.png": png(1024, 1024),
    "ios/App/App/Assets.xcassets/AppIcon.appiconset/Contents.json": appIconContents([
      { appearances: [{ appearance: "luminosity", value: "dark" }], filename: "AppIcon-dark.png", idiom: "universal", size: "1024x1024" },
    ]),
    "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-dark.png": png(1024, 1024),
  })
  assert.deepEqual(
    projectIconCandidates(capacitor).map((candidate) => relative(capacitor, candidate.path)),
    [join("ios", "App", "App", "Assets.xcassets", "AppIcon.appiconset", "AppIcon-dark.png")],
    "the dark-only set is still the icon, and nothing under Pods is",
  )
})

test("a plain Xcode project at the repo root is searched through its .xcodeproj, a web root is not descended", (t) => {
  const root = project(t, "Notes", {
    "Notes.xcodeproj/project.pbxproj": "",
    "Notes/Assets.xcassets/AppIcon.appiconset/Contents.json": appIconContents([
      { idiom: "mac", scale: "1x", size: "512x512", filename: "icon_512x512.png" },
      { idiom: "mac", scale: "2x", size: "512x512", filename: "icon_512x512@2x.png" },
    ]),
    "Notes/Assets.xcassets/AppIcon.appiconset/icon_512x512.png": png(512, 512),
    "Notes/Assets.xcassets/AppIcon.appiconset/icon_512x512@2x.png": png(1024, 1024),
    "Notes/Assets.xcassets/AppIcon-Beta.appiconset/Contents.json": appIconContents([{ filename: "beta.png", size: "1024x1024" }]),
    "Notes/Assets.xcassets/AppIcon-Beta.appiconset/beta.png": png(1024, 1024),
  })
  assert.equal(picked(root), join("Notes", "Assets.xcassets", "AppIcon.appiconset", "icon_512x512@2x.png"))
  const beta = projectIconCandidates(root).find((candidate) => candidate.path.endsWith("beta.png"))
  assert.ok(beta && beta.score < detectProjectIcon(root)!.score, "an alternate set ranks below AppIcon")

  // The same tree without the project file is not an Xcode project, and the root is not walked.
  const web = project(t, "web-only", {
    "Notes/Assets.xcassets/AppIcon.appiconset/icon.png": png(1024, 1024),
  })
  assert.equal(picked(web), undefined)
})

test("an Android app's launcher icon is found at its highest density, never a layer", (t) => {
  const root = project(t, "droid", {
    "android/app/src/main/res/mipmap-mdpi/ic_launcher.png": png(48, 48),
    "android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png": png(144, 144),
    "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png": png(192, 192),
    "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png": png(192, 192),
    // Adaptive-icon layers: a mark floating in a transparent square, and a flat fill.
    "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png": png(432, 432),
    "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_background.png": png(432, 432),
    "android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml": "<adaptive-icon/>",
    "android/app/build/intermediates/res/mipmap-xxxhdpi/ic_launcher.png": png(192, 192),
  })
  const candidates = projectIconCandidates(root).map((candidate) => relative(root, candidate.path))
  assert.equal(candidates[0], join("android", "app", "src", "main", "res", "mipmap-xxxhdpi", "ic_launcher.png"))
  assert.equal(detectProjectIcon(root)?.reason, "192×192, the Android launcher icon, in android/app/src/main/res/mipmap-xxxhdpi")
  // The disc sits below the square one even a density down: a circle on a square tile is the Pullfrog miss.
  assert.ok(candidates.indexOf(join("android", "app", "src", "main", "res", "mipmap-xxxhdpi", "ic_launcher_round.png"))
    > candidates.indexOf(join("android", "app", "src", "main", "res", "mipmap-xxhdpi", "ic_launcher.png")))
  assert.ok(!candidates.some((path) => /foreground|background|\.xml$|build/u.test(path)))
})

test("a bare Gradle app/ is searched too, and its Play Store icon beats the mipmaps", (t) => {
  const root = project(t, "gradle", {
    "app/src/main/res/mipmap-xxxhdpi/ic_launcher.webp": Buffer.from("RIFF\0\0\0\0WEBPVP8X\n\0\0\0\0\0\0\xbf\0\0\xbf\0\0", "latin1"),
    "app/src/main/ic_launcher-playstore.png": png(512, 512),
  })
  assert.equal(picked(root), join("app", "src", "main", "ic_launcher-playstore.png"))
  assert.match(detectProjectIcon(root)?.reason ?? "", /^512×512, the Play Store icon/u)
})

test("a native app's declared icon beats the web favicon set beside it (Capacitor, Expo)", (t) => {
  // WHICH SHOULD WIN, decided: the declared app icon. It is the icon the project ships as its face on
  // a device, already cut square at 1024px by someone who meant it. The web side of a hybrid app is
  // the opposite: its favicon is a 32px wayfinder, and its `public/` very often still holds the
  // framework's starter icons (Ionic's, Vite's) that nobody replaced because nobody sees them.
  // A hand-made SVG mark in the favicon's own directory scores just under it, and a root `logo.svg`
  // too, so the one case this gives up is a project whose web logo differs from its app icon on
  // purpose — rare enough that the operator's upload covers it. The native side has starter icons as
  // well: Capacitor writes its own logo into both platforms, and an app that never regenerated them
  // would wear it over its own web mark. Those are matched by hash and never offered
  // (`STARTER_ICON_BLOBS`; the hash itself is pinned to git's below).
  const root = project(t, "hybrid", {
    "public/favicon.ico": png(48, 48),
    "public/apple-touch-icon.png": png(180, 180),
    "public/icon-512.png": png(512, 512),
    "public/icon.svg": svg(512),
    "logo.svg": svg(200),
    "ios/App/App.xcodeproj/project.pbxproj": "",
    "ios/App/App/Assets.xcassets/AppIcon.appiconset/Contents.json": appIconContents([
      { filename: "AppIcon-512@2x.png", idiom: "universal", platform: "ios", size: "1024x1024" },
    ]),
    "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png": png(1024, 1024),
    "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png": png(192, 192),
  })
  assert.equal(picked(root), join("ios", "App", "App", "Assets.xcassets", "AppIcon.appiconset", "AppIcon-512@2x.png"))
})

test("a native app inside a monorepo member is found as a web app there is", (t) => {
  const root = project(t, "mono", {
    "apps/mobile/ios/Mobile.xcodeproj/project.pbxproj": "",
    "apps/mobile/ios/Mobile/Images.xcassets/AppIcon.appiconset/Contents.json": appIconContents([
      { filename: "App-Icon-1024x1024@1x.png", idiom: "ios-marketing", size: "1024x1024", scale: "1x" },
    ]),
    "apps/mobile/ios/Mobile/Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png": png(1024, 1024),
  })
  assert.equal(picked(root), join("apps", "mobile", "ios", "Mobile", "Images.xcassets", "AppIcon.appiconset", "App-Icon-1024x1024@1x.png"))
})

test("a native app in a large monorepo is found, however many members have no ios/ (pullfrog review)", (t) => {
  // Missing paths used to spend the directory budget: each member cost five probes whether or not
  // they existed, so past about 40 members the scan ran out before reaching the app. Then each
  // member's own listing did, past about 195. Only a native directory is charged now.
  const files: Record<string, string | Buffer> = {}
  for (let index = 0; index < 300; index++) files[`packages/lib-${String(index).padStart(3, "0")}/package.json`] = "{}"
  files["packages/zz-mobile/ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon.png"] = png(1024, 1024)
  files["packages/zz-mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png"] = png(192, 192)
  const root = project(t, "big", files)
  const found = projectIconCandidates(root).map((candidate) => relative(root, candidate.path))
  assert.equal(found[0], join("packages", "zz-mobile", "ios", "App", "Assets.xcassets", "AppIcon.appiconset", "AppIcon.png"))
  assert.ok(found.includes(join("packages", "zz-mobile", "android", "app", "src", "main", "res", "mipmap-xxxhdpi", "ic_launcher.png")))
})

test("an Xcode marker at the root does not hide the nested app under ios/ (pullfrog review)", (t) => {
  // Reached first as the root's ordinary child, `ios/` used to be marked visited and never searched
  // as the Apple root it is, so Capacitor's `ios/App/App/` was lost once a root `project.yml` existed.
  const root = project(t, "capacitor", {
    "project.yml": "name: Capacitor",
    "ios/App/App.xcodeproj/project.pbxproj": "",
    "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png": png(1024, 1024),
  })
  assert.equal(picked(root), join("ios", "App", "App", "Assets.xcassets", "AppIcon.appiconset", "AppIcon-512@2x.png"))
})

test("a starter icon is recognized by the hash git gives it", () => {
  // STARTER_ICON_BLOBS holds blob hashes read off GitHub, so the hash here must be git's exactly:
  // these two are what `git hash-object` prints for an empty file and for "hello\n".
  assert.equal(gitBlobHash(Buffer.alloc(0)), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391")
  assert.equal(gitBlobHash(Buffer.from("hello\n")), "ce013625030ba8dba906f756967f9e9ca394464a")
})

test("a FIFO where a manifest or Contents.json should be never hangs the scan", async (t) => {
  // The scan runs synchronously on the server's request path, and a repo is untrusted. On 2026-12-02 a
  // FIFO named `Contents.json`, or a `manifest.json` symlinked to one, blocked it in `open()` forever,
  // which is the whole server. Scanned in a worker, so a regression fails here instead of hanging the
  // suite: the main thread opens each FIFO for writing, which releases a reader stuck on it.
  const root = project(t, "fifo", {
    "ios/App/App.xcodeproj/project.pbxproj": "",
    "ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon.png": png(1024, 1024),
    "public/icon.png": png(512, 512),
  })
  const fifos = [join(root, "ios/App/Assets.xcassets/AppIcon.appiconset/Contents.json"), join(root, "pipe")]
  for (const fifo of fifos) execFileSync("mkfifo", [fifo])
  symlinkSync("../pipe", join(root, "public/manifest.json"))
  // And where a site declares its icon: a page, a docs config.
  for (const name of ["index.html", "astro.config.mjs", "docs.json"]) symlinkSync("pipe", join(root, name))

  const source = `
    const { parentPort, workerData } = require("node:worker_threads")
    import(workerData.module).then((m) => parentPort.postMessage(m.detectProjectIcon(workerData.root)?.path ?? null))`
  const worker = new Worker(source, { eval: true, workerData: { module: new URL("./project-icon.ts", import.meta.url).href, root } })
  const result = new Promise<string | null>((resolve, reject) => {
    worker.once("message", resolve)
    worker.once("error", reject)
  })
  const finished = await Promise.race([result.then(() => true), new Promise<false>((resolve) => setTimeout(resolve, 5000, false))])
  if (!finished) for (const fifo of fifos) closeSync(openSync(fifo, "w"))
  const path = await result
  await worker.terminate()
  assert.ok(finished, "the scan blocked on a FIFO")
  // The set with an unreadable manifest falls back to the images in its folder.
  assert.equal(path && relative(root, path), join("ios", "App", "Assets.xcassets", "AppIcon.appiconset", "AppIcon.png"))
})

/** An Icon Composer `icon.json`: a blue gradient and two groups, the frontmost listed first. */
const ICON_COMPOSER_MANIFEST = JSON.stringify({
  fill: { "linear-gradient": ["srgb:0.20000,0.40000,0.80000,1.00000", "srgb:0.10000,0.20000,0.40000,1.00000"] },
  groups: [
    {
      layers: [
        { "image-name": "needle.svg" },
        { "image-name": "dial.svg" },
        { "image-name": "draft.svg", hidden: true },
        // The shape a real manifest writes: shown by default, hidden in the light appearance.
        { "image-name": "glare.svg", hidden: false, "hidden-specializations": [{ appearance: "light", value: true }, { appearance: "dark", value: false }] },
      ],
    },
    { layers: [{ "image-name": "star.svg" }] },
  ],
  "supported-platforms": { squares: ["iOS"] },
})

const layer = (fill: string) =>
  `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><defs><linearGradient id="a"><stop stop-color="${fill}"/></linearGradient></defs><rect fill="url(#a)" width="10" height="10"/></svg>`

/** Each layer the drawn icon embeds, decoded, back to front. */
function drawnLayers(drawn: string): string[] {
  return [...drawn.matchAll(/href="data:image\/svg\+xml;base64,([^"]+)"/gu)].map((match) => Buffer.from(match[1]!, "base64").toString("utf8"))
}

/** An Xcode app at `ios/App/` holding the given Icon Composer bundles, each with one layer. */
function iconComposerApp(t: TestContext, files: Record<string, Buffer | string>): string {
  return project(t, "app", { "ios/App.xcodeproj/project.pbxproj": "", ...files })
}

const oneLayer = (color: string) => ({
  "icon.json": JSON.stringify({ groups: [{ layers: [{ "image-name": "mark.svg" }] }] }),
  "Assets/mark.svg": layer(color),
})

function bundleFiles(at: string, color: string): Record<string, string> {
  return Object.fromEntries(Object.entries(oneLayer(color)).map(([name, body]) => [`${at}/${name}`, body]))
}

test("an Xcode 26 app's Icon Composer bundle is its icon, drawn from its layers", (t) => {
  // Measured wrong on 2026-12-08 on a real iOS app: its only icon was `ios/<App>/AppIcon.icon/`, its
  // asset catalog held no `.appiconset`, and the scan found nothing.
  const root = project(t, "compass", {
    "ios/project.yml": "name: Compass",
    "ios/Compass.xcodeproj/project.pbxproj": "",
    "ios/Compass/Assets.xcassets/Contents.json": "{}",
    "ios/Compass/AppIcon.icon/icon.json": ICON_COMPOSER_MANIFEST,
    "ios/Compass/AppIcon.icon/Assets/needle.svg": layer("#cc3333"),
    "ios/Compass/AppIcon.icon/Assets/dial.svg": layer("#eeeeee"),
    "ios/Compass/AppIcon.icon/Assets/star.svg": layer("#ffcc00"),
    "ios/Compass/AppIcon.icon/Assets/draft.svg": layer("#ff0000"),
    "ios/Compass/AppIcon.icon/Assets/glare.svg": layer("#00ff00"),
  })
  assert.equal(picked(root), join("ios", "Compass", "AppIcon.icon"))
  assert.equal(detectProjectIcon(root)?.reason, "scalable, the app icon Xcode's Icon Composer made, in ios/Compass")
  assert.equal(iconMediaType(detectProjectIcon(root)!.path), "image/svg+xml")

  const drawn = readIconBytes(detectProjectIcon(root)!.path).toString("utf8")
  assert.match(drawn, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]* viewBox="0 0 1024 1024">/u)
  assert.match(drawn, /stop-color="rgba\(51,102,204,1\)"/u, "the background is the bundle's gradient")
  // Back to front: the star's group, then the dial under its needle. The hidden layer and the one the
  // light appearance hides are not drawn.
  assert.deepEqual(drawnLayers(drawn).map((svg) => /stop-color="([^"]+)"/u.exec(svg)?.[1]), ["#ffcc00", "#eeeeee", "#cc3333"])
})

test("each Icon Composer layer is its own image, so one layer's styles and ids cannot repaint another", (t) => {
  // Inline, two layers' `.cls-1` rules matched each other's shapes (pullfrog, colinhacks/frizz#266).
  const styled = (color: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><style>.cls-1{fill:${color}}</style><rect id="a" class="cls-1" width="512" height="1024"/></svg>`
  const root = iconComposerApp(t, {
    "ios/App/AppIcon.icon/icon.json": JSON.stringify({ groups: [{ layers: [{ "image-name": "front.svg" }, { "image-name": "back.svg" }] }] }),
    "ios/App/AppIcon.icon/Assets/front.svg": styled("#0000ff"),
    "ios/App/AppIcon.icon/Assets/back.svg": styled("#ff0000"),
  })
  const drawn = readIconBytes(join(root, "ios", "App", "AppIcon.icon")).toString("utf8")
  assert.ok(!drawn.includes("<style") && !drawn.includes("cls-1"), "no layer's markup is inline in the composed document")
  assert.deepEqual(drawnLayers(drawn), [styled("#ff0000"), styled("#0000ff")])
})

test("the Icon Composer file the Xcode target names is the app's icon, over AppIcon beside it", (t) => {
  // Apple selects among several `.icon` files by the target's App Icon setting (pullfrog, colinhacks/frizz#266).
  const pbxproj = iconComposerApp(t, {
    "ios/App.xcodeproj/project.pbxproj": "buildSettings = {\n\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = Production;\n\t\t\t};",
    ...bundleFiles("ios/App/AppIcon.icon", "#111111"),
    ...bundleFiles("ios/App/Production.icon", "#222222"),
  })
  assert.equal(picked(pbxproj), join("ios", "App", "Production.icon"))

  const xcodegen = project(t, "gen", {
    "ios/project.yml": "targets:\n  App:\n    settings:\n      base:\n        ASSETCATALOG_COMPILER_APPICON_NAME: \"Production\"\n",
    ...bundleFiles("ios/App/AppIcon.icon", "#111111"),
    ...bundleFiles("ios/App/Production.icon", "#222222"),
  })
  assert.equal(picked(xcodegen), join("ios", "App", "Production.icon"))

  // A declared name that matches no icon here (the target's icon lives where the search does not look)
  // leaves AppIcon the one, rather than every icon an alternate.
  const elsewhere = iconComposerApp(t, {
    "ios/App.xcodeproj/project.pbxproj": "ASSETCATALOG_COMPILER_APPICON_NAME = Elsewhere;",
    ...bundleFiles("ios/App/Alpha.icon", "#222222"),
    ...bundleFiles("ios/App/AppIcon.icon", "#111111"),
  })
  assert.equal(picked(elsewhere), join("ios", "App", "AppIcon.icon"))

  // With no declaration to read, AppIcon is still the one.
  const undeclared = iconComposerApp(t, {
    ...bundleFiles("ios/App/AppIcon.icon", "#111111"),
    ...bundleFiles("ios/App/Production.icon", "#222222"),
  })
  assert.equal(picked(undeclared), join("ios", "App", "AppIcon.icon"))
})

test("an Icon Composer layer that links out of its bundle is not drawn, and a bundle that draws nothing is no icon", (t) => {
  const root = iconComposerApp(t, {
    "ios/App/AppIcon.icon/icon.json": JSON.stringify({ groups: [{ layers: [{ "image-name": "secret.svg" }, { "image-name": "../../../../outside.svg" }] }] }),
    "ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon.png": png(1024, 1024),
    "outside.svg": layer("#123456"),
  })
  mkdirSync(join(root, "ios", "App", "AppIcon.icon", "Assets"))
  symlinkSync(join(root, "outside.svg"), join(root, "ios", "App", "AppIcon.icon", "Assets", "secret.svg"))
  assert.equal(iconComposerSvg(join(root, "ios", "App", "AppIcon.icon")), undefined)
  assert.throws(() => readIconBytes(join(root, "ios", "App", "AppIcon.icon")))
  // The bundle outscores a PNG when it draws; drawing nothing, it gives way to the one that does.
  assert.equal(picked(root), join("ios", "App", "Assets.xcassets", "AppIcon.appiconset", "AppIcon.png"))
})

test("a malformed Icon Composer file draws no NaN or Infinity", (t) => {
  const root = project(t, "odd", { "AppIcon.icon/Assets/mark.svg": layer("#abcdef") })
  // `1e999` is valid JSON, and JSON.parse reads it as Infinity.
  writeFileSync(join(root, "AppIcon.icon", "icon.json"), `{
    "fill": { "linear-gradient": ["srgb:1,0,0,1", "srgb:0,0,1,1"], "orientation": { "start": { "x": 1e999, "y": 0 }, "stop": { "x": 0.5, "y": 1 } } },
    "groups": [{ "opacity": 1e999, "position": { "scale": 1e999, "translation-in-points": [1e999, -1e999] },
      "layers": [{ "image-name": "mark.svg", "opacity": -1e999 }] }]
  }`)
  const drawn = iconComposerSvg(join(root, "AppIcon.icon"))!.toString("utf8")
  assert.ok(!/NaN|Infinity/u.test(drawn), drawn)
  assert.equal(drawnLayers(drawn).length, 1)
})

test("an Icon Composer layer is sized from its own bytes, whatever name its link points at", (t) => {
  // A 150×103 JPEG whose frame header sits past a 5 KB comment, linked from `mark.jpg` to a file with no
  // extension: measured by the link's target, it was read with a PNG's header budget and drawn 1024 square.
  const comment = Buffer.alloc(5000, 0x20)
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xfe, (comment.length + 2) >> 8, (comment.length + 2) & 0xff]),
    comment,
    Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 103, 0x00, 150, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
  ])
  const root = project(t, "linked-jpeg", {
    "AppIcon.icon/icon.json": JSON.stringify({ groups: [{ layers: [{ "image-name": "mark.jpg" }] }] }),
    "AppIcon.icon/Assets/artwork": jpeg,
  })
  symlinkSync("artwork", join(root, "AppIcon.icon", "Assets", "mark.jpg"))
  assert.match(iconComposerSvg(join(root, "AppIcon.icon"))!.toString("utf8"), /<image width="150" height="103" href="data:image\/jpeg;base64,/u)
})

/** A `project.pbxproj` with one project-level and one target-level Release configuration. */
function pbxproj(project: string, target: string): string {
  const config = (id: string, name: string) =>
    `\t\t${id} /* Release */ = {\n\t\t\tisa = XCBuildConfiguration;\n\t\t\tbuildSettings = {\n\t\t\t\tASSETCATALOG_COMPILER_APPICON_NAME = ${name};\n\t\t\t\tPRODUCT_NAME = App;\n\t\t\t};\n\t\t\tname = Release;\n\t\t};`
  return [
    "\t\tAAAAAAAAAAAAAAAAAAAAAAAA /* Project object */ = {\n\t\t\tisa = PBXProject;\n\t\t\tbuildConfigurationList = BBBBBBBBBBBBBBBBBBBBBBBB /* Build configuration list for PBXProject \"App\" */;\n\t\t};",
    config("CCCCCCCCCCCCCCCCCCCCCCCC", project),
    config("DDDDDDDDDDDDDDDDDDDDDDDD", target),
    "\t\tBBBBBBBBBBBBBBBBBBBBBBBB /* Build configuration list for PBXProject \"App\" */ = {\n\t\t\tisa = XCConfigurationList;\n\t\t\tbuildConfigurations = (\n\t\t\t\tCCCCCCCCCCCCCCCCCCCCCCCC /* Release */,\n\t\t\t);\n\t\t};",
    "\t\tEEEEEEEEEEEEEEEEEEEEEEEE /* Build configuration list for PBXNativeTarget \"App\" */ = {\n\t\t\tisa = XCConfigurationList;\n\t\t\tbuildConfigurations = (\n\t\t\t\tDDDDDDDDDDDDDDDDDDDDDDDD /* Release */,\n\t\t\t);\n\t\t};",
  ].join("\n")
}

test("the app target's icon setting outranks the project-level one Xcode falls back to", (t) => {
  // A project-level `AppIcon` tied a target's `Production` and the shorter path won (pullfrog, colinhacks/frizz#266).
  const files = { ...bundleFiles("ios/App/AppIcon.icon", "#111111"), ...bundleFiles("ios/App/Production.icon", "#222222") }
  const pbx = iconComposerApp(t, { "ios/App.xcodeproj/project.pbxproj": pbxproj("AppIcon", "Production"), ...files })
  assert.equal(picked(pbx), join("ios", "App", "Production.icon"))
  // The same file with the levels swapped: the target says AppIcon.
  const swapped = iconComposerApp(t, { "ios/App.xcodeproj/project.pbxproj": pbxproj("Production", "AppIcon"), ...files })
  assert.equal(picked(swapped), join("ios", "App", "AppIcon.icon"))

  const xcodegen = project(t, "gen-levels", {
    "ios/project.yml": [
      "settings:",
      "  base:",
      "    ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon",
      "targets:",
      "  App:",
      "    settings:",
      "      configs:",
      "        Release:",
      "          ASSETCATALOG_COMPILER_APPICON_NAME: Production",
      "        Debug:",
      "          ASSETCATALOG_COMPILER_APPICON_NAME: Development",
    ].join("\n"),
    ...files,
    ...bundleFiles("ios/App/Development.icon", "#333333"),
  })
  assert.equal(picked(xcodegen), join("ios", "App", "Production.icon"), "the target's Release setting wins")
})

test("a target's Debug-only icon never outranks the Release icon it inherits from the project", (t) => {
  // A target's `Development` for Debug beat the project's `AppIcon` for Release (pullfrog, colinhacks/frizz#266).
  const files = { ...bundleFiles("ios/App/AppIcon.icon", "#111111"), ...bundleFiles("ios/App/Development.icon", "#333333") }
  const debugOnly = pbxproj("AppIcon", "Development").replace(/(DDDDDDDDDDDDDDDDDDDDDDDD \/\* )Release( \*\/ = \{[\s\S]*?name = )Release;/u, "$1Debug$2Debug;")
  assert.match(debugOnly, /name = Debug;/u)
  assert.equal(picked(iconComposerApp(t, { "ios/App.xcodeproj/project.pbxproj": debugOnly, ...files })), join("ios", "App", "AppIcon.icon"))

  const xcodegen = project(t, "gen-debug", {
    "ios/project.yml": [
      "settings:",
      "  base:",
      "    ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon",
      "targets:",
      "  App:",
      "    settings:",
      "      configs:",
      "        Debug:",
      "          ASSETCATALOG_COMPILER_APPICON_NAME: Development",
    ].join("\n"),
    ...files,
  })
  assert.equal(picked(xcodegen), join("ios", "App", "AppIcon.icon"), "the project's base setting is Release's")
})

test("an Icon Composer bundle whose only layer is not an image draws nothing, and gives way", (t) => {
  // Counting a corrupt `.svg` as drawn let a background alone outrank a working sibling (pullfrog, colinhacks/frizz#266).
  const root = iconComposerApp(t, {
    "ios/App/AppIcon.icon/icon.json": JSON.stringify({ groups: [{ layers: [{ "image-name": "mark.svg" }] }] }),
    "ios/App/AppIcon.icon/Assets/mark.svg": "not an image",
    "ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon.png": png(1024, 1024),
  })
  assert.equal(iconComposerSvg(join(root, "ios", "App", "AppIcon.icon")), undefined)
  assert.equal(picked(root), join("ios", "App", "Assets.xcassets", "AppIcon.appiconset", "AppIcon.png"))
})

test("a page's tab wears the project's monogram, and nothing is thrown, when the scan cannot save what it found (Pullfrog, on #375)", (t) => {
  const home = project(t, "home", { "code/acme/logo.svg": svg(64) })
  const id = "5b0c9a52-6f0e-4f0e-9a51-1f2f3a4b5c6d"
  registerProject({ dir: join(home, "code", "acme"), id }, home)
  assert.equal(projectIconDataUri(id, { home }), `data:image/svg+xml;base64,${Buffer.from(svg(64)).toString("base64")}`)
  clearProjectIcon(id, home)
  mkdirSync(`${registryPath(home)}.${process.pid}.tmp`)
  const [type, monogram] = projectIconDataUri(id, { home })!.split(";base64,")
  assert.equal(type, "data:image/svg+xml")
  assert.match(Buffer.from(monogram!, "base64").toString(), />A<\/text>/u)
})
