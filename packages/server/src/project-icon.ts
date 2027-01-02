import { createHash } from "node:crypto"
import { readFileSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, extname, join, relative, sep } from "node:path"
import { HOME_MARK, monogram, monogramColors } from "@frizz/shared"
import { imageDimensions, MEASURABLE_IMAGE_EXTENSIONS, svgDeclaresColour, type ImageDimensions } from "./image-header.ts"
import { projectStateDir } from "./frizz-paths.ts"
import { findById, iconContentHash, readRegistry, recordProjectIconHash, registryDisplayName, resolveProjectIcon, type RegistryEntry } from "./project-registry.ts"
import { isHomeDirectory } from "./project-root.ts"
import { projectIconRendition, RENDITION_VERSION } from "./icon-renditions.ts"
import { iconComposerSvg, isIconComposerBundle, isIconSource, readIconBytes } from "./icon-composer.ts"

// FINDING A PROJECT'S OWN ICON, in the project.
//
// The rail draws one square per project, and a machine with forty of them is unreadable as forty
// identical monograms. Almost every project already ships the picture it wants to be known by — a
// favicon, an apple-touch-icon, a logo in `public/` — so the icon is nearly always THERE, sitting in
// a handful of conventional places, and the only reason it isn't on screen is that nobody looked.
//
// NOTHING ON NPM DOES THIS. Searched 2026-08-06: every "favicon" package is one of two other things —
// a fetcher that takes a URL and hits the live site (`favicon-fetch`, `get-website-favicon`,
// `parse-favicon`) or a generator that takes one source image and produces an icon set (`favicons`).
// Neither knows a thing about where a checkout keeps its logo, which is the entire question here.
//
// TWO PROPERTIES SHAPE THE WHOLE FILE, and both come from the scale:
//
//   · It must be CHEAP. Forty projects × a recursive walk is not a thing to do while someone waits,
//     so this never recurses. It reads a fixed table of directories one level deep (plus one level of
//     monorepo expansion) and stops after a bounded number of files. A repo with 200k files under
//     `node_modules` costs exactly as much as an empty one.
//   · It must PREFER THE BIG SQUARE ONE. `favicon.ico` is usually 16px and looks like mud at 32; the
//     512px `apple-touch-icon.png` sitting beside it is the icon a person would have picked. So the
//     favicon is a WAYFINDER rather than the answer — finding one marks its directory as this
//     project's icon home and lifts everything in it, which is how the larger sibling wins.
//
// A NATIVE app is the exception to "a handful of conventional places": its icon is declared, not
// dropped in a folder — an Xcode asset catalog's `.appiconset`, Xcode 26's Icon Composer `.icon`
// bundle (drawn into one picture by icon-composer.ts), or Android's launcher mipmaps — and
// it sits in a directory named after the app. `nativeIcons` finds those by reading the project's own
// structure (an `.xcodeproj` beside its source, an `android/` module) instead of walking for them.
//
// The output is a path. Serving it, caching it, and letting the operator override it belong to
// project-registry.ts and the `/_frizz/project-icon` route.

/** Bounded work: a pathological tree must not turn a rail render into a filesystem crawl. */
const MAX_CANDIDATES = 400

/**
 * Directories that may CONTAIN a web app, and therefore its icons.
 *
 * The gap this closes was real and common: a tool's marketing or docs site lives in a subdirectory
 * with its OWN `public/`, so the icons sit at `site/public/icon.svg`. The old table listed `site` and
 * `public` separately but never their combination, so a repo whose only icons were in `site/public/`
 * scanned clean — measured on nub, which has a complete icon set there (2026-08-06).
 *
 * Crossed with ASSET_DIRECTORIES below rather than hand-listing every pair, because hand-listing is
 * exactly how `site/public` came to be missing while `docs/public` was present.
 */
const HOST_DIRECTORIES = [
  "site", "sites", "website", "web", "www", "docs", "doc", "documentation",
  "frontend", "client", "ui", "app", "src", "landing", "marketing", "homepage",
  "extension", "electron", "desktop", "mobile", "www-root", "public-site",
]

/**
 * A project's BRAND KIT: the directory it keeps its logo in, cut every way it needs it.
 *
 * Only a bare `brand/` was searched until 2026-10-11, and the miss was Pullfrog. Its `public/logos/`
 * holds the frog as a 600px square, a circle, a bordered square and a wordmark, each in two
 * colourways, and none of it was looked at — so the rail wore `app/apple-icon.png`, a 180px disc,
 * which draws as a circle inside a square tile.
 *
 * Named apart from the other asset directories because the name is EVIDENCE, not just a place: see
 * `squareCut` in the scoring.
 */
const BRAND_KIT_DIRECTORIES = ["logos", "logo", "brand", "branding"]

/**
 * Where icons sit INSIDE a host, including the one nested level real toolchains use.
 *
 * `static/img` is Docusaurus, `public/icons` is most PWA generators — nesting one level is what
 * catches those without walking the tree.
 */
const ASSET_DIRECTORIES = [
  "",
  "public", "static", "assets", "resources", "images", "img", "icons", "media", "design",
  "public/images", "public/img", "public/icons", "public/assets", "public/static",
  "static/img", "static/images", "static/icons",
  "assets/images", "assets/img", "assets/icons",
  // `public/assets/` is what Astro and Vite sites put their assets under, and one docs site's favicon is
  // `web/public/assets/icons/favicon.svg`: the site's `<link rel="icon">` and its build both point there,
  // and the scan offered only the 48px `favicon.ico` until 2026-12-04.
  "public/assets/images", "public/assets/img", "public/assets/icons",
  "resources/icons", "src/app", "src/assets",
  ...["", "public/", "static/", "assets/", "public/assets/"].flatMap((parent) => BRAND_KIT_DIRECTORIES.map((kit) => parent + kit)),
]

/** Places that are not "a host with assets" and so cannot come out of the cross product. */
const EXTRA_DIRECTORIES = [".github", "build", "build/icons", "extension/icons"]

/** Monorepo containers. One level of children each, then the usual asset dirs inside them. */
const WORKSPACE_CONTAINERS = ["apps", "packages", "sites", "services", "libs", "workspaces"]

/**
 * Where a NATIVE app keeps its Xcode project, inside a project, a host or a monorepo member.
 *
 * A native app's icon is not in any web directory. One iOS app keeps a 1024px icon at
 * `ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon.png` and scanned clean until 2026-12-03, because
 * nothing here ever entered `ios/`. Flutter and Capacitor put a second app directory under these
 * (`ios/Runner/`, `ios/App/App/`), which `appleIconSets` reaches through the project file beside it.
 */
const APPLE_ROOTS = ["ios", "macos", "apple", "osx"]

/** An Android build's module directories sit here; `app/` at a project's top is the bare-Gradle case. */
const ANDROID_ROOT = "android"

/** Never an app directory: dependencies and build output a Pods or Gradle run fills with images. */
const NATIVE_SKIP = new Set(["Pods", "Carthage", "DerivedData", "build", "node_modules", "fastlane", ".build"])

/** Bounded work, as for the web scan: the most directories the native search may list. */
const MAX_NATIVE_DIRECTORIES = 200

/** Android's launcher densities. The adaptive `mipmap-anydpi-*` holds XML, never a picture. */
const MIPMAP_DIRECTORY = /^mipmap-(ldpi|mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi)$/u

/**
 * The launcher icon's own names. `_foreground`, `_background` and `_monochrome` are LAYERS of an
 * adaptive icon, not an icon: the foreground alone is a mark floating in a transparent square with a
 * third of its edge as safe zone, so they are left out by name rather than penalised.
 */
const LAUNCHER_NAME = /^ic_launcher(_round)?$/u

/** Why a native file is a candidate, and how sure of it the scan is. */
interface NativeIcon {
  reason: string
  /** Points off for a second cut of the same icon: an `AppIcon-Beta` set, or the round launcher. */
  penalty: number
}

/**
 * Starter icons a framework writes into a new native project, by git blob hash (`git hash-object`).
 *
 * A declared icon is vouched for by being declared, and a template declares one too. `npx cap add ios`
 * and `add android` write Capacitor's logo into the appiconset and every launcher mipmap, and a hybrid
 * app whose author made their own favicon and `logo.svg` but never regenerated the native assets
 * would wear Capacitor's logo, since a declared icon outranks the web side. A starter icon is
 * therefore never a candidate. Capacitor is listed because it is the template whose web side competes:
 * the hashes are `ionic-team/capacitor`'s `ios-pods-template`, `ios-spm-template` and
 * `android-template` icons, unchanged since 2018 (read 2026-12-03). Blob hashes rather than content
 * hashes so the next check is one `gh api …/contents/<path>` away, with no download.
 *
 * A web starter's favicon is the same trap once a scalable favicon scores as a logo: opencode's
 * `packages/docs/` still holds Mintlify's leaf as `favicon.svg` beside the `favicon-v3.svg` its
 * `docs.json` names, and the leaf took the rail from opencode's own mark. The Mintlify hashes are
 * every `favicon.svg` `mintlify/starter` has shipped (read 2026-12-03).
 *
 * A site's DECLARED favicon is vouched for by being declared, and a starter declares its own: Docusaurus
 * names `img/favicon.ico` in the config it writes, Create React App and SvelteKit link theirs from the
 * page. Docusaurus's dinosaur `logo.svg` was already the rail's pick for three local sites that never
 * replaced it (bob, sqlgg, webda.io). These are every blob each template path has held, from
 * `create-docusaurus`, `cra-template`, `create-svelte`, `sveltejs/cli` and Astro's `basics` example
 * (read 2026-12-04).
 */
const STARTER_ICON_BLOBS = new Set([
  "c01d54bcd39a5f853428f3cd5aa0f383d963c484", // create-docusaurus static/img/favicon.ico
  "9db6d0d066e3df092350a71e4c4ec5a90190b7c3", // create-docusaurus static/img/logo.svg (the dinosaur)
  "bcd5dfd67cd0361b78123e95c2dd96031f27f743", // cra-template public/favicon.ico, 2019-12
  "a11777cc471a4344702741ab1c8a588998b1311a", // cra-template public/favicon.ico, 2020-04
  "fc44b0a3796c0e0a64c3d858ca038bd4570465d9", // cra-template public/logo192.png
  "a4e47a6545bc15971f8f63fba70e4013df88a664", // cra-template public/logo512.png
  "825b9e65af7c104cfb07089bb28659393b4f2097", // create-svelte and sveltejs/cli static/favicon.png
  "cc5dc66a3a524f4167cc097452cbe3c3883a684c", // sveltejs/cli src/lib/assets/favicon.svg
  "0f3906297879f1533cd9b05eb7864ead4362506c", // astro examples/basics public/favicon.svg, 2022-08
  "f157bd1c5e287c70a508a98a13f538491aa4dafc", // astro examples/basics public/favicon.svg, 2023-03
  "6a3233265c1f787e19c4adaab8554241b5526766", // mintlify/starter favicon.svg, 2023-10
  "b785c738bf178e7072e15ad6770e13ad1032d54b", // mintlify/starter favicon.svg, 2025-02 (the leaf)
  "9b64609e5d469fdfb9aa39b4828c7ea3c734d0fb", // mintlify/starter favicon.svg, 2026-03
  "d50ceedd083237a802fb6501277de1f03e7ad07f", // mintlify/starter favicon.svg, 2026-03
  "adf6ba01dbe256605c5152ac1fd78ae99aaa2a8d", // ios AppIcon-512@2x.png
  "72905b854cb4d39e8717090424302e370239a08e", // mipmap-mdpi ic_launcher.png
  "9502e47a2c575c50c925b987f397bc5244c57b90", // mipmap-mdpi ic_launcher_round.png
  "c023e50595074292c7361183a64de08cf9686c9c", // mipmap-hdpi ic_launcher.png
  "b441f37d6a2a58cfdda841fbc8148a474a4ece3f", // mipmap-hdpi ic_launcher_round.png
  "4d1e077104cd61e6a4c3707e87363b523077245a", // mipmap-xhdpi ic_launcher.png
  "853db043d8a21a3f2429bb521e373e8b1d39cacd", // mipmap-xhdpi ic_launcher_round.png
  "6cdf97c1196d48e9833487ff6de7c4cfc4e1232d", // mipmap-xxhdpi ic_launcher.png
  "8e3093a86fffb4d02383785a46189822142d5607", // mipmap-xxhdpi ic_launcher_round.png
  "46de6e255a95abb68a915d7cb45776d890768922", // mipmap-xxxhdpi ic_launcher.png
  "a40d73e9c68ea638c28c7b13e4bcd1e179a3a102", // mipmap-xxxhdpi ic_launcher_round.png
])

/** What `git hash-object` prints for these bytes. Exported for the test that pins it to git's answer. */
export function gitBlobHash(body: Buffer): string {
  return createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex")
}

/** The largest starter icon is Capacitor's 110,522-byte `AppIcon-512@2x.png`; a bigger file is not one. */
const STARTER_ICON_MAX_BYTES = 256 * 1024

/** Whether this file is byte-for-byte a framework's starter icon. Unreadable is simply "no". */
function isStarterIcon(path: string): boolean {
  const body = readRepoFile(path, STARTER_ICON_MAX_BYTES)
  return !!body && STARTER_ICON_BLOBS.has(gitBlobHash(body))
}

/** Generous for a web manifest or an `.appiconset`'s `Contents.json`, both a few hundred bytes. */
const MANIFEST_MAX_BYTES = 1024 * 1024

/** A large app's `project.pbxproj` runs to a few megabytes; the icon name is read from it. */
const PROJECT_FILE_MAX_BYTES = 16 * 1024 * 1024

/** `ASSETCATALOG_COMPILER_APPICON_NAME = Production;` in a `project.pbxproj`, quoted or not. */
const PBXPROJ_ICON_NAME = /\bASSETCATALOG_COMPILER_APPICON_NAME\s*=\s*"?([^";\n$]+?)"?\s*;/gu

/** `ASSETCATALOG_COMPILER_APPICON_NAME: Production` in an XcodeGen `project.yml`. */
const XCODEGEN_ICON_NAME = /\bASSETCATALOG_COMPILER_APPICON_NAME\s*:\s*["']?([^"'\s#$]+)/gu

/**
 * A whole file out of the project, or undefined. EVERY whole-file read in the scan goes through here.
 *
 * A repo is untrusted, the scan runs on the server's request path synchronously, and a name is no
 * promise of what sits behind it: a `manifest.json` that was a symlink to a FIFO hung the scan, and so
 * the whole server, forever (2026-12-02), and a multi-gigabyte `AppIcon.png` would be read into memory
 * just to be hashed. So a read is of a regular file only, after a `stat` that follows the link, and
 * only up to `maxBytes`.
 */
function readRepoFile(path: string, maxBytes: number): Buffer | undefined {
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > maxBytes) return undefined
    return readFileSync(path)
  } catch {
    return undefined
  }
}

/**
 * What a declared native icon earns on top of its size and format.
 *
 * It is scored as an app icon whatever its filename says, plus this for being DECLARED, and it pays
 * no depth penalty: `ios/App/Assets.xcassets/AppIcon.appiconset/` is four levels down because that is
 * where Xcode puts it, not because it is buried. Set so a full-size native icon (82 at 1024px)
 * outranks the favicon, touch icons and SVG logo a hybrid app's web side ships beside it: the mixed-repo
 * test says why the app icon is the right winner there.
 */
const NATIVE_DECLARED = 12

/** Web app manifests, whose `icons[]` is a project stating its icons outright. */
const MANIFEST_NAMES = ["manifest.json", "site.webmanifest", "manifest.webmanifest", "manifest.json5"]

/** What `favicon` is worth as a name, and what a declared icon's name is worth when the table knows it not. */
const FAVICON_NAME_SCORE = 6

/**
 * Name → how much it looks like an app icon.
 *
 * `favicon` scores LOW on purpose. It is the most reliable signal that a directory holds icons and
 * the least reliable icon itself — the 16px one browsers ask for — so it earns its keep through the
 * directory bonus below, not by winning outright.
 */
const NAME_SCORES: [RegExp, number, string][] = [
  // `icon-square` reaches here as `icon` (the shape is stripped and scored on its own); only the
  // unseparated `iconsquare` still needs naming.
  [/^logomark$|^logo-?mark$|^app-?icon$|^iconsquare$/u, 20, "an app icon"],
  [/^logo$|^icon$|^mark$|^brand$|^symbol$/u, 18, "the project logo"],
  [/^apple-?touch-?icon$|^apple-?icon$|^maskable(-?icon)?$/u, 16, "the touch icon"],
  [/^android-?chrome$|^mstile$|^ms-?icon$|^web-?app-?icon$|^pwa-?icon$/u, 14, "the web app icon"],
  // Qualified rather than bare, and the qualifier is usually somebody ELSE's name: a personal site's
  // `public/` holds `trpc-logo.svg` and `zod-logo.svg` next to its own `icon.png`, and scoring these
  // level with a bare `logo` handed that site a logo it does not own. Low enough that any unqualified
  // icon in the same directory beats it.
  [/^logo-|^icon-|-logo$|-icon$/u, 6, "a logo file"],
  [/^favicon$/u, FAVICON_NAME_SCORE, "the favicon"],
]

/** What a SCALABLE favicon's name is worth: the project logo's, since nothing about it is 16px. */
const SCALABLE_FAVICON = 18

/**
 * How far a colourless SVG falls.
 *
 * Enough that ANY coloured sibling beats it outright, and not so far that a project whose only icon is
 * a glyph loses it altogether — a dark silhouette on the tile still identifies a project, where the
 * monogram fallback would not. bun is the measured case: `site/public/icon.svg` (a Simple Icons glyph
 * with no fill, so solid black through an `<img>`) and `logo.svg` (six brand colours) both scored 76,
 * and the tie went alphabetically to the black one.
 */
const COLOURLESS_SVG_PENALTY = 26

/** Build output. The same icon is in the source tree, and that copy is the one that survives a clean. */
const GENERATED_DIRECTORIES = new Set(["build", "dist", "out", ".next", ".output", "coverage", "target"])

/**
 * Names that are images a project ships but never its icon.
 *
 * A social card is the trap worth naming: `og-image.png` is 1200×630, lives in `public/` beside the
 * favicon, and is the largest image in most repos — so without this it would beat the real icon on
 * size alone in a very large number of projects. The aspect gate catches most of them; this catches
 * the square ones and saves measuring the rest.
 */
const NEVER_AN_ICON = /^(og|twitter|social|banner|hero|cover|preview|screenshot|sprite|placeholder|avatar-default|background|bg)([-_.]|$)/u

/** A wordmark is not a square. Anything outside this band is a banner, not an icon. */
const MIN_ASPECT = 0.8
const MAX_ASPECT = 1.25
/** Below this the image cannot survive being drawn at 32px, whatever else it has going for it. */
const MIN_EDGE = 24

export interface ProjectIconCandidate {
  /** Absolute path to the image. */
  path: string
  score: number
  dimensions: ImageDimensions
  /** Plain-language account of why this one, shown to the operator so the scan is not a black box. */
  reason: string
}

/** Theme and weight suffixes. Stripping them is what lets `mark-light` be recognised as a mark. */
const VARIANT_SUFFIX = /[-_](light|dark|white|black|inverse|inverted|mono|color|colour|full|solid|outline|small|large|sm|lg|md)$/u

/** The one SHAPE a filename states that matters here: the rail's tile is a square. */
const SQUARE_SUFFIX = /[-_]square$/u

/**
 * The comparable form of a filename stem, whether it was a VARIANT of one, and whether it says it is
 * the SQUARE cut.
 *
 * Three kinds of suffix get stripped, for the same reason — they describe a rendition, not a
 * different picture. Sizes (`icon-192x192`, `logo@2x`, `mstile-150`) are how every icon toolchain
 * writes its output, themes (`mark-light`) are how a project ships one mark twice, and `-square` is
 * how a brand kit tells its square cut from its circle and its wordmark. Without stripping them none
 * of those names matches anything and a project's entire icon set scores zero.
 *
 * The variant flag exists because stripping alone would then TIE `mark-light.svg` with `mark.svg`,
 * and alphabetical order handed the rail the light-background mark — the wrong one against dark
 * chrome. Where a project ships both, the unqualified file is the one it means.
 *
 * A theme can sit on either side of the shape (`logo-square-dark`, `frog-white-square`), so it is
 * looked for again once the shape comes off — and only then, so a name with no shape in it normalises
 * exactly as it always did. That second look is what ranks Pullfrog's `frog-green-square` above its
 * `frog-white-square`: `white` is a rendition, the brand colour is not.
 */
function normalizeStem(stem: string): { normalized: string; variant: boolean; square: boolean } {
  const sized = stem
    .toLowerCase()
    .replace(/[@-]\d+(\.\d+)?x(\d+)?$/u, "")
    .replace(/[-_]\d{2,4}$/u, "")
  const themed = sized.replace(VARIANT_SUFFIX, "")
  const unshaped = themed.replace(SQUARE_SUFFIX, "")
  const square = unshaped !== themed
  const normalized = square && themed === sized ? unshaped.replace(VARIANT_SUFFIX, "") : unshaped
  return { normalized, variant: themed !== sized || normalized !== unshaped, square }
}

function nameScore(normalized: string): { score: number; reason: string } | undefined {
  for (const [pattern, score, reason] of NAME_SCORES) {
    if (pattern.test(normalized)) return { score, reason }
  }
  return undefined
}

/**
 * Size, on a log scale, saturating at 512.
 *
 * Linear would make a 1024px PNG twice the icon a 512px one is, which is not how any of this reads on
 * a 32px square — past a couple of hundred pixels the extra resolution is invisible and what matters
 * is that it is not the 16px favicon. Doubling from 24px is worth 8 points each time until it stops
 * mattering: 24→0, 48→8, 96→16, 192→24, 384→32, 512+→40.
 */
function sizeScore(dimensions: ImageDimensions): number {
  // A scalable mark is worth the top of the scale at any nominal box: it is sharp at every size the
  // rail could ever draw it, which is the property the whole scale is a proxy for.
  if (dimensions.scalable) return 40
  const edge = Math.max(dimensions.width, dimensions.height)
  return Math.max(0, Math.min(40, Math.round((Math.log2(edge / 24)) * 8)))
}

const FORMAT_SCORES: Record<string, number> = {
  ".svg": 12, // scales, and is what a designer handed the project
  ".icon": 12, // an Icon Composer bundle, served as the SVG drawn from its layers
  ".png": 10, // transparency, universally decodable
  ".webp": 8,
  ".ico": 4, // a container of small images, and the only one browsers demand
  ".gif": 2,
  ".jpg": 1, // no transparency: a square photo on the rail's background
  ".jpeg": 1,
}

/** `~/code/nub` + `public` → `~/code/nub/public`, with `""` meaning the root itself. */
function under(root: string, relativeDirectory: string): string {
  return relativeDirectory ? join(root, relativeDirectory) : root
}

function listFiles(directory: string): string[] {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() || entry.isSymbolicLink())
      .map((entry) => entry.name)
  } catch {
    return [] // absent, unreadable, or not a directory — all mean "no icons here"
  }
}

/**
 * The directories to look in: the repo root and every host that actually exists, each crossed with
 * the asset directories, plus one level inside each monorepo container.
 *
 * PRUNED BEFORE CROSSING. The root is read once and only hosts that are really there are expanded,
 * so the cross product costs a handful of stats on a typical repo rather than several hundred — and
 * a repo with no `site/` never pays for the `site/*` half of the table at all.
 *
 * The expansion is what makes this work on the repos it is most needed for. A monorepo's web app
 * keeps its favicon in `apps/web/public/`, which no fixed table can name in advance because the
 * package is called whatever it is called.
 */
export function iconDirectories(root: string): string[] {
  const layout = projectLayout(root)
  if (!layout) return [root] // unreadable root — the root itself is still worth a look

  const directories: string[] = []
  // The repo root itself, and its own asset directories.
  for (const asset of ASSET_DIRECTORIES) directories.push(under(root, asset))
  // Each host that is really present, crossed with the same asset directories.
  for (const host of layout.hosts) {
    for (const asset of ASSET_DIRECTORIES) directories.push(under(host, asset))
  }
  for (const extra of EXTRA_DIRECTORIES) directories.push(under(root, extra))
  for (const member of layout.members) {
    for (const asset of ASSET_DIRECTORIES) directories.push(under(member, asset))
  }
  return [...new Set(directories)]
}

/**
 * The places an app can live in this project: the hosts that are really present, and one level of
 * members inside each monorepo container. Both scans start from here, so a web app and a native app
 * in `apps/mobile/` are found by the same rule. Undefined when the root cannot be read.
 */
function projectLayout(root: string): { hosts: string[]; members: string[] } | undefined {
  let children: Set<string>
  try {
    children = new Set(
      readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
    )
  } catch {
    return undefined
  }
  const hosts = HOST_DIRECTORIES.filter((host) => children.has(host)).map((host) => join(root, host))
  const members: string[] = []
  for (const container of WORKSPACE_CONTAINERS) {
    if (!children.has(container)) continue
    try {
      for (const entry of readdirSync(join(root, container), { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.name.startsWith(".")) members.push(join(root, container, entry.name))
      }
    } catch {
      continue
    }
  }
  return { hosts, members }
}

/** A directory's subdirectories and files, or nothing when it is absent or unreadable. */
function listEntries(directory: string): { directories: string[]; files: string[] } {
  try {
    const entries = readdirSync(directory, { withFileTypes: true })
    return {
      directories: entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
      files: entries.filter((entry) => entry.isFile() || entry.isSymbolicLink()).map((entry) => entry.name),
    }
  } catch {
    return { directories: [], files: [] }
  }
}

/**
 * Every `.appiconset` an Xcode project in this tree declares, and every Icon Composer `.icon` bundle
 * beside its source, found WITHOUT walking it.
 *
 * Xcode 26 keeps an app's icon as `<App>/AppIcon.icon/` (Icon Composer's layers and `icon.json`)
 * instead of a set in the asset catalog. An app made that way can have nothing else: its
 * `Assets.xcassets` holds no `.appiconset` at all, so the scan found nothing until 2026-12-08. The
 * bundle sits in the same app directory the catalog would, so the same listing finds it.
 *
 * Also the icon NAMES the project's targets declare (`ASSETCATALOG_COMPILER_APPICON_NAME`, in a
 * `.xcodeproj`'s `project.pbxproj` or an XcodeGen `project.yml`), read from the project files the search
 * already passes. A project can hold several icons and the target names the one it builds with:
 * `Production.icon` beside `AppIcon.icon` is the app's icon when the target says `Production`.
 *
 * An asset catalog sits in the app's own source directory, whose name is the app's: `ios/App/`
 * (XcodeGen), `ios/Runner/` (Flutter), `ios/<Name>/` (React Native), `ios/App/App/` (Capacitor),
 * `<Name>/` at the top of a plain Xcode repo. None of those can be named in advance, so the search
 * reads a directory and descends into its children only where it is an Apple root (`ios/` and its
 * family) or an Xcode PROJECT directory: one holding a `.xcodeproj`, a `.xcworkspace`, or an XcodeGen
 * `project.yml`. That is what reaches Capacitor's second `App/` (beside `App.xcodeproj`) while a web
 * repo's root, which holds none of them, costs one listing and is never descended. Two levels at most
 * below where it starts, and never into dependency or build output.
 */
function appleIconSets(bases: string[]): { sets: string[]; declared: Set<string> } {
  const sets = new Set<string>()
  const declarations: IconDeclaration[] = []
  const readDeclared = (path: string, read: (source: string) => IconDeclaration[]) => {
    const source = readRepoFile(path, PROJECT_FILE_MAX_BYTES)?.toString("utf8")
    if (source) declarations.push(...read(source))
  }
  /**
   * How each directory was reached. A directory is listed again only when a later route reaches it
   * with MORE licence to descend — shallower, or as an Apple root — so the answer does not depend on
   * which base came first: a root `project.yml` reaching `ios/` as an ordinary child must not stop
   * `ios/` being searched as the Apple root it is.
   */
  const reached = new Map<string, { depth: number; appleRoot: boolean }>()
  /**
   * NATIVE directories listed: an Apple root, an Xcode project directory, or one holding a catalog.
   * A path that does not exist costs a failed `readdir`, and an ordinary directory one listing, and
   * neither spends budget, so a monorepo of 500 web packages cannot run the search dry before it
   * reaches the one that is an app. What else gets listed is bounded anyway: the bases come from the
   * layout, and only a native directory is descended.
   */
  let listed = 0
  const visit = (directory: string, depth: number, appleRoot: boolean) => {
    const before = reached.get(directory)
    if (before && before.depth <= depth && (before.appleRoot || !appleRoot)) return
    if (listed >= MAX_NATIVE_DIRECTORIES) return
    let entries: Dirent[]
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    reached.set(directory, { depth: Math.min(depth, before?.depth ?? depth), appleRoot: appleRoot || !!before?.appleRoot })
    const directories = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    const xcodeProject = directories.some((name) => /\.(xcodeproj|xcworkspace)$/u.test(name))
      || entries.some((entry) => entry.name === "project.yml" && !entry.isDirectory())
    if (appleRoot || xcodeProject || directories.some((name) => name.endsWith(".xcassets"))) listed++
    for (const name of directories) {
      if (name.endsWith(".xcodeproj")) readDeclared(join(directory, name, "project.pbxproj"), pbxprojIconDeclarations)
    }
    if (entries.some((entry) => entry.name === "project.yml" && !entry.isDirectory())) readDeclared(join(directory, "project.yml"), xcodegenIconDeclarations)
    for (const name of directories) {
      if (name.endsWith(".icon") && isIconComposerBundle(join(directory, name))) sets.add(join(directory, name))
      if (!name.endsWith(".xcassets")) continue
      for (const set of listEntries(join(directory, name)).directories) {
        if (set.endsWith(".appiconset")) sets.add(join(directory, name, set))
      }
    }
    if (!(appleRoot || xcodeProject) || depth >= 2) return
    for (const name of directories) {
      if (name.startsWith(".") || NATIVE_SKIP.has(name) || /\.(xcassets|xcodeproj|xcworkspace|lproj|icon)$/u.test(name)) continue
      visit(join(directory, name), depth + 1, false)
    }
  }
  for (const base of bases) {
    for (const name of APPLE_ROOTS) visit(join(base, name), 0, true)
    visit(base, 0, false)
  }
  return { sets: [...sets], declared: effectiveIconNames(declarations) }
}

/** One `ASSETCATALOG_COMPILER_APPICON_NAME` a project file sets, and where it sets it. */
interface IconDeclaration {
  name: string
  /** A target's own setting overrides the project-level one Xcode falls back to. */
  level: "target" | "project"
  /**
   * The build configuration it is set for: `release`, the one an app ships with; `all`, a setting no
   * configuration narrows (XcodeGen's `base`); `debug`; or `other`, a configuration with its own name.
   */
  configuration: "release" | "all" | "debug" | "other"
}

/** The order Release resolves a name in: a target's own setting before the project's it inherits. */
const ICON_DECLARATION_TIERS: [IconDeclaration["level"], IconDeclaration["configuration"][]][] = [
  ["target", ["release"]],
  ["target", ["all"]],
  ["project", ["release"]],
  ["project", ["all"]],
  // Nothing set for Release: a named configuration is likelier the shipping one than Debug.
  ["target", ["other"]],
  ["project", ["other"]],
  ["target", ["debug"]],
  ["project", ["debug"]],
]

/**
 * The icon names the shipping build takes, by Xcode's precedence: Release's value, from the target if
 * it sets one and otherwise from the project it inherits. A project-level `AppIcon` beside a target's
 * `Production` would otherwise tie the two and hand the square to the shorter path, and a target's
 * Debug-only `Development` must not outrank the `AppIcon` its Release inherits (pullfrog,
 * colinhacks/frizz#266). Empty when nothing declares a name, and then the scan keeps its `AppIcon`
 * convention.
 */
function effectiveIconNames(declarations: IconDeclaration[]): Set<string> {
  for (const [level, configurations] of ICON_DECLARATION_TIERS) {
    const tier = declarations.filter((declaration) => declaration.level === level && configurations.includes(declaration.configuration))
    if (tier.length > 0) return new Set(tier.map((declaration) => declaration.name))
  }
  return new Set()
}

function configurationKind(name: string): IconDeclaration["configuration"] {
  const lower = name.toLowerCase()
  return lower === "release" ? "release" : lower === "debug" ? "debug" : "other"
}

/**
 * Every icon name a `project.pbxproj` declares. Its build configurations are flat objects, so which
 * level each one is comes from the project object: its `buildConfigurationList` names the project-level
 * configurations, and every other configuration belongs to a target. When that list cannot be found,
 * every declaration reads as a target's, and so does every name in a file with no configuration
 * objects at all.
 */
function pbxprojIconDeclarations(source: string): IconDeclaration[] {
  const projectList = /\bisa = PBXProject;[\s\S]*?\bbuildConfigurationList = ([0-9A-Za-z]+)/u.exec(source)?.[1]
  const projectConfigurations = new Set<string>()
  if (projectList) {
    const list = new RegExp(`\\b${projectList}\\b[^=\\n]*=\\s*\\{\\s*isa = XCConfigurationList;\\s*buildConfigurations = \\(([^)]*)\\)`, "u").exec(source)?.[1]
    for (const [id] of list?.matchAll(/\b[0-9A-Za-z]{16,}\b/gu) ?? []) projectConfigurations.add(id)
  }
  const declarations: IconDeclaration[] = []
  const CONFIGURATION = /\b([0-9A-Za-z]{16,})\b[^=\n]*=\s*\{\s*isa = XCBuildConfiguration;([\s\S]*?)\n\s*name = "?([^";\n]+)"?;/gu
  for (const [, id, settings, name] of source.matchAll(CONFIGURATION)) {
    for (const match of settings!.matchAll(PBXPROJ_ICON_NAME)) {
      declarations.push({ name: match[1]!.trim().toLowerCase(), level: projectConfigurations.has(id!) ? "project" : "target", configuration: configurationKind(name!) })
    }
  }
  if (declarations.length > 0) return declarations
  // A file whose configurations are not in the shape Xcode writes still names its icon.
  return [...source.matchAll(PBXPROJ_ICON_NAME)].map((match) => ({ name: match[1]!.trim().toLowerCase(), level: "target" as const, configuration: "all" as const }))
}

/**
 * Every icon name an XcodeGen `project.yml` declares: under `targets:` a target's, anywhere else the
 * project's. Under `configs:` it is set for the configuration named by the key below it, and anywhere
 * else (`base:`, or `settings:` itself) for all of them. Read by indentation, which is all YAML's nesting is.
 */
function xcodegenIconDeclarations(source: string): IconDeclaration[] {
  const declarations: IconDeclaration[] = []
  const enclosing: { indent: number; key: string }[] = []
  for (const line of source.split("\n")) {
    const key = /^(\s*)(?:-\s+)?["']?([^"':#\s][^"':#]*?)["']?\s*:/u.exec(line)
    if (!key) continue
    const indent = key[1]!.length
    while (enclosing.length > 0 && enclosing.at(-1)!.indent >= indent) enclosing.pop()
    for (const match of line.matchAll(XCODEGEN_ICON_NAME)) {
      declarations.push({
        name: match[1]!.trim().toLowerCase(),
        level: enclosing[0]?.indent === 0 && enclosing[0].key === "targets" ? "target" : "project",
        configuration: xcodegenConfiguration(enclosing.map((parent) => parent.key)),
      })
    }
    enclosing.push({ indent, key: key[2]! })
  }
  return declarations
}

/** The configuration an XcodeGen setting is under, from the keys enclosing it. */
function xcodegenConfiguration(keys: string[]): IconDeclaration["configuration"] {
  const configs = keys.findIndex((key) => key.toLowerCase() === "configs")
  if (configs >= 0 && keys[configs + 1] !== undefined) return configurationKind(keys[configs + 1]!)
  return keys.some((key) => key.toLowerCase() === "release") ? "release" : "all"
}

/**
 * The images an `.appiconset` declares, from its `Contents.json`.
 *
 * Reading the manifest rather than the folder matters twice: Xcode keeps whatever was dropped in the
 * folder whether or not a slot uses it, and an icon with dark and tinted variants lists them under
 * `appearances`. Those are alternate renderings of the same icon for a home screen in dark mode, not
 * the icon itself, so they are skipped while a plain entry exists. A set with no readable manifest
 * falls back to its images, which the folder's name still vouches for.
 */
function appIconSetImages(set: string): string[] {
  type Image = { filename?: unknown; appearances?: unknown }
  let images: Image[] | undefined
  try {
    const parsed = JSON.parse(readRepoFile(join(set, "Contents.json"), MANIFEST_MAX_BYTES)?.toString("utf8") ?? "") as { images?: unknown }
    if (Array.isArray(parsed?.images)) images = parsed.images as Image[]
  } catch {
    images = undefined
  }
  if (!images) {
    return listFiles(set)
      .filter((name) => MEASURABLE_IMAGE_EXTENSIONS.has(extname(name).toLowerCase()))
      .map((name) => join(set, name))
  }
  const named = images.filter((image): image is Image & { filename: string } => typeof image?.filename === "string")
  const plain = named.filter((image) => !Array.isArray(image.appearances) || image.appearances.length === 0)
  return [...new Set((plain.length > 0 ? plain : named).map((image) => join(set, basename(image.filename))))]
}

/**
 * Android launcher icons: `<module>/src/main/res/mipmap-<density>/ic_launcher[_round].{png,webp}`,
 * plus the 512px `ic_launcher-playstore.png` Android Studio's Image Asset wizard leaves in
 * `src/main/`. Every density is offered and the size score picks the largest, which is the highest
 * density present. Modules are the children of `android/` (React Native, Flutter, Capacitor) and a
 * bare `app/` (a plain Gradle project), never a walk.
 */
function androidLauncherIcons(bases: string[]): { path: string; round: boolean; store: boolean }[] {
  const icons: { path: string; round: boolean; store: boolean }[] = []
  const modules = new Set<string>()
  for (const base of bases) {
    modules.add(join(base, "app"))
    for (const name of listEntries(join(base, ANDROID_ROOT)).directories) {
      if (!name.startsWith(".") && !NATIVE_SKIP.has(name)) modules.add(join(base, ANDROID_ROOT, name))
    }
  }
  // As for the Xcode search, only a module that really has a `src/main/` counts against the budget:
  // every monorepo member is probed for an `app/`, and most have none.
  let listed = 0
  for (const module of modules) {
    if (listed >= MAX_NATIVE_DIRECTORIES) break
    const main = join(module, "src", "main")
    const mainFiles = listEntries(main)
    if (mainFiles.directories.length === 0 && mainFiles.files.length === 0) continue
    listed++
    for (const name of mainFiles.files) {
      if (/^ic_launcher-playstore\.(png|webp)$/u.test(name)) icons.push({ path: join(main, name), round: false, store: true })
    }
    const res = join(main, "res")
    for (const density of listEntries(res).directories) {
      if (!MIPMAP_DIRECTORY.test(density)) continue
      for (const name of listFiles(join(res, density))) {
        const extension = extname(name).toLowerCase()
        const stem = name.slice(0, name.length - extension.length)
        if (![".png", ".webp"].includes(extension) || !LAUNCHER_NAME.test(stem)) continue
        icons.push({ path: join(res, density, name), round: stem.endsWith("_round"), store: false })
      }
    }
  }
  return icons
}

/**
 * The icons a native app DECLARES, each with the reason it counts. Its being listed is what vouches
 * for it, the way a web manifest's `icons[]` does: `AppIcon.png`, `Icon-App-1024x1024@1x.png`,
 * `icon_512x512@2x.png` and `ic_launcher.png` are what these files are called, and only some of
 * those names mean anything to the name table.
 */
function nativeIcons(root: string): Map<string, NativeIcon> {
  const layout = projectLayout(root)
  const bases = [root, ...(layout?.hosts ?? []), ...(layout?.members ?? [])]
  const icons = new Map<string, NativeIcon>()
  const apple = appleIconSets(bases)
  const declaredHere = apple.sets.some((set) => apple.declared.has(basename(set, extname(set)).toLowerCase()))
  for (const set of apple.sets) {
    // The icon a target declares is the app's; any other is an alternate. With no declaration that names
    // an icon found here (none, or one for an app the search does not reach), `AppIcon` is the one Xcode
    // creates and the target points at, and `AppIcon-Beta`, `AppIcon-Dev` and the like are alternates a
    // build configuration switches to.
    const name = basename(set, extname(set)).toLowerCase()
    const variant = (declaredHere ? apple.declared.has(name) : name === "appicon") ? 0 : 3
    // An Icon Composer bundle is ONE icon, the bundle itself: the route draws it into an SVG.
    if (set.endsWith(".icon")) {
      if (!icons.has(set)) icons.set(set, { reason: "the app icon Xcode's Icon Composer made", penalty: variant })
      continue
    }
    for (const path of appIconSetImages(set)) {
      if (!icons.has(path) && !isStarterIcon(path)) icons.set(path, { reason: "the app icon in its Xcode asset catalog", penalty: variant })
    }
  }
  for (const { path, round, store } of androidLauncherIcons(bases)) {
    if (icons.has(path) || isStarterIcon(path)) continue
    // The round launcher is the same icon cut to a disc, and a disc in a square tile is the Pullfrog
    // miss again: offered, but below the square one at any density.
    icons.set(path, {
      reason: store ? "the Play Store icon" : "the Android launcher icon",
      penalty: round ? 12 : 0,
    })
  }
  return icons
}

/** `icons[]` out of a web app manifest, as absolute paths. Bad JSON is simply no icons. */
function manifestIcons(manifestPath: string): string[] {
  let parsed: { icons?: { src?: unknown }[] }
  try {
    parsed = JSON.parse(readRepoFile(manifestPath, MANIFEST_MAX_BYTES)?.toString("utf8") ?? "") as typeof parsed
  } catch {
    return []
  }
  if (!Array.isArray(parsed?.icons)) return []
  const directory = dirname(manifestPath)
  return parsed.icons
    .map((icon) => (typeof icon?.src === "string" ? icon.src : undefined))
    .filter((src): src is string => !!src && !/^(https?:)?\/\//u.test(src) && !src.startsWith("data:"))
    // A manifest's src is relative to the manifest, and a leading `/` means the site root — which for
    // a static site is the directory the manifest itself sits in. Strip any query or fragment first:
    // cache-busted srcs like `/icon-192.png?v=5` are ordinary, and joining one verbatim yields a path
    // that cannot exist, so the project silently loses every icon its manifest declares.
    .map((src) => join(directory, src.replace(/[?#].*$/u, "").replace(/^\//u, "")))
}

/**
 * What a declared web icon earns on top of its size and format, the same as a manifest's listing.
 *
 * Enough to lift a declared icon over the undeclared files around it, and not so much that a site's
 * 32px favicon beats the 512px icon beside it. A declared SVG favicon a level or two down does now edge
 * out a root `logo.svg` (84 to 78), and that is the right way round: the favicon is the mark drawn for
 * a small square, while a root logo can include an entire wordmark.
 */
const DECLARED_WEB = 8

/** The largest config or HTML file the declaration reader opens. A page's `<head>` is near the top. */
const DECLARATION_MAX_BYTES = 256 * 1024

/**
 * A framework's own mark, by name: what a starter declares until somebody replaces it. Vite's
 * `index.html` declares `/vite.svg` in every app it creates, and a declaration vouches for a file the
 * name table never would, so these names are never vouched for by being declared. A project named
 * after one (Vite's own repo) is still vouched for by its own name.
 */
const FRAMEWORK_MARK = /^(vite|vitejs|react|vue|nuxt|svelte|sveltekit|astro|next|nextjs|vercel|docusaurus|vitepress|starlight|mintlify|remix|solid|qwik|angular|tauri|electron)$/u

/** A `<link>`'s rel tokens that name the page's icon. `mask-icon` is Safari's one-colour pin, not one. */
const ICON_RELS = new Set(["icon", "apple-touch-icon"])

/**
 * Every `href` a page's `<link rel="icon">` (or `apple-touch-icon`) names, in order. Not a parser: a
 * `<link>` is a void tag whose attributes are all this needs, and a template's markup inside the
 * attribute (`%PUBLIC_URL%`, `%sveltekit.assets%`) is stripped by the resolver.
 */
function htmlIconHrefs(html: string): string[] {
  const hrefs: string[] = []
  for (const [tag] of html.matchAll(/<link\b[^>]*>/giu)) {
    const rel = /\brel\s*=\s*["']([^"']*)["']/iu.exec(tag)?.[1]
    const href = /\bhref\s*=\s*["']([^"']*)["']/iu.exec(tag)?.[1]
    if (rel && href && rel.toLowerCase().split(/\s+/u).some((token) => ICON_RELS.has(token))) hrefs.push(href)
  }
  return hrefs
}

/** Every `favicon: '…'` in a JavaScript config, as Starlight and Docusaurus write it. */
function configFavicons(source: string): string[] {
  return [...source.matchAll(/\bfavicon\s*:\s*(["'`])([^"'`\n]+)\1/gu)].map((match) => match[2]!)
}

/**
 * VitePress's `head: [['link', { rel: 'icon', href: '/logo.svg' }]]`: each object literal holding an
 * icon `rel`, whichever order its keys come in.
 */
function vitepressIconHrefs(source: string): string[] {
  const hrefs: string[] = []
  for (const [object] of source.matchAll(/\{[^{}]*\}/gu)) {
    const rel = /\brel\s*:\s*(["'`])([^"'`]*)\1/u.exec(object)?.[2]
    const href = /\bhref\s*:\s*(["'`])([^"'`]*)\1/u.exec(object)?.[2]
    if (rel && href && rel.toLowerCase().split(/\s+/u).some((token) => ICON_RELS.has(token))) hrefs.push(href)
  }
  return hrefs
}

/** Mintlify's `"favicon"`: a path, or one per colour scheme. */
function mintlifyFavicons(source: string): string[] {
  let parsed: { favicon?: unknown }
  try {
    parsed = JSON.parse(source) as typeof parsed
  } catch {
    return []
  }
  const favicon = parsed?.favicon
  if (typeof favicon === "string") return [favicon]
  if (favicon && typeof favicon === "object") return Object.values(favicon).filter((value): value is string => typeof value === "string")
  return []
}

/**
 * A declared `href` as a file in the project, or undefined. A root-relative `/favicon.svg` is served
 * from the site's static directory, which each framework names (`public/` for Vite and Astro, `static/`
 * for Docusaurus and SvelteKit, the page's own directory for a plain site), so each candidate base is
 * tried in turn and the first file that exists wins. A relative href is the page's own neighbour.
 */
function resolveDeclared(href: string, declaredIn: string, bases: string[]): string | undefined {
  const cleaned = href
    .replace(/%PUBLIC_URL%|%sveltekit\.assets%/gu, "")
    .replace(/[?#].*$/u, "")
    .trim()
  if (!cleaned || /^([a-z][a-z0-9+.-]*:|\/\/)/iu.test(cleaned) || cleaned.includes("${") || cleaned.includes("{{")) return undefined
  if (!MEASURABLE_IMAGE_EXTENSIONS.has(extname(cleaned).toLowerCase())) return undefined
  const tries = cleaned.startsWith("/")
    ? bases.map((base) => join(base, cleaned.slice(1)))
    : [join(declaredIn, cleaned), ...bases.map((base) => join(base, cleaned))]
  for (const path of tries) {
    try {
      if (statSync(path).isFile()) return path
    } catch {
      continue
    }
  }
  return undefined
}

/**
 * The icons a site DECLARES: `<link rel="icon">` in a Vite or plain site's `index.html`, a Create React
 * App's `public/index.html` or SvelteKit's `src/app.html`, and the favicon setting of Mintlify,
 * Starlight, Docusaurus and VitePress.
 *
 * The folder table finds an icon by where projects USUALLY keep one, and every miss it has had was a
 * site that keeps it somewhere else: one docs site's under `web/public/assets/icons/`, until a seventh scan
 * version added the folder. The site already says where its icon is, so reading that ends the misses
 * the table cannot see coming, and names the table cannot read (opencode's `favicon-v3.svg`).
 *
 * The same places as both other scans (the root, each host, each monorepo member), one listing each,
 * and a file is opened only where its listing shows it: kubb's scan went from 4.7ms to 5.3ms.
 */
function declaredWebIcons(root: string): Set<string> {
  const layout = projectLayout(root)
  const sites = [root, ...(layout?.hosts ?? []), ...(layout?.members ?? [])]
  const icons = new Set<string>()
  const read = (path: string) => readRepoFile(path, DECLARATION_MAX_BYTES)?.toString("utf8")
  const add = (hrefs: string[], declaredIn: string, bases: string[]) => {
    for (const href of hrefs) {
      const path = resolveDeclared(href, declaredIn, bases)
      if (path) icons.add(path)
    }
  }
  // One listing per site, and a file is opened only where the listing shows it: most monorepo members
  // declare nothing, and a dozen failed opens each was a measurable share of kubb's scan.
  const CONFIG = /^(astro|docusaurus)\.config\.(mjs|ts|mts|js|cjs)$/u
  for (const site of sites) {
    const { directories, files } = listEntries(site)
    const publicDir = join(site, "public")
    const staticDir = join(site, "static")
    for (const name of files) {
      const source = name === "index.html" || name === "docs.json" || name === "mint.json" || CONFIG.test(name) ? read(join(site, name)) : undefined
      if (!source) continue
      if (name === "index.html") add(htmlIconHrefs(source), site, [publicDir, site])
      else if (name.startsWith("astro.")) add(configFavicons(source), site, [publicDir])
      else if (name.startsWith("docusaurus.")) add(configFavicons(source), site, [staticDir])
      else add(mintlifyFavicons(source), site, [site])
    }
    if (directories.includes("public")) {
      const html = read(join(publicDir, "index.html"))
      if (html) add(htmlIconHrefs(html), publicDir, [publicDir])
    }
    if (directories.includes("src")) {
      const html = read(join(site, "src", "app.html"))
      if (html) add(htmlIconHrefs(html), join(site, "src"), [staticDir])
    }
    if (directories.includes(".vitepress")) {
      for (const name of listFiles(join(site, ".vitepress"))) {
        if (!/^config\.(mjs|ts|mts|js|cjs)$/u.test(name)) continue
        const source = read(join(site, ".vitepress", name))
        if (source) add(vitepressIconHrefs(source), site, [publicDir, join(site, "src", "public"), join(site, "docs", "public")])
      }
    }
  }
  return icons
}

/**
 * Every icon this project might be represented by, best first.
 *
 * Exported for the test and for the "why did it pick that" affordance; callers who just want the
 * answer use `detectProjectIcon`.
 */
export function projectIconCandidates(root: string): ProjectIconCandidate[] {
  const projectStem = normalizeStem(basename(root)).normalized
  const candidates: ProjectIconCandidate[] = []
  const seen = new Set<string>()
  /** Directories that hold a favicon: this project's icon home, per the wayfinder rule up top. */
  const iconHomes = new Set<string>()
  const measured = new Map<string, ImageDimensions | undefined>()
  const measure = (path: string) => {
    // An Icon Composer bundle is drawn on its 1024pt canvas, as an SVG, and is a candidate only if it
    // draws: one whose layers are all gone or unreadable would win the square and then serve nothing,
    // over a runner-up that works.
    if (!measured.has(path)) {
      measured.set(path, !path.endsWith(".icon") ? imageDimensions(path) : iconComposerSvg(path) ? { width: 1024, height: 1024, scalable: true } : undefined)
    }
    return measured.get(path)
  }
  let realRoot = root
  try {
    realRoot = realpathSync(root)
  } catch {
    // An unreadable root lists nothing below, so nothing is asked of it.
  }
  const insideProject = (path: string) => {
    try {
      return realpathSync(path).startsWith(realRoot + sep)
    } catch {
      return false
    }
  }

  const files: { path: string; directory: string }[] = []
  const fromManifest = new Set<string>()
  // First, so the web scan's cap can never crowd them out: there are a handful per app at most.
  const declaredNative = nativeIcons(root)
  for (const path of declaredNative.keys()) files.push({ path, directory: dirname(path) })
  const declaredWeb = declaredWebIcons(root)
  for (const path of declaredWeb) files.push({ path, directory: dirname(path) })

  for (const directory of iconDirectories(root)) {
    if (files.length >= MAX_CANDIDATES) break
    for (const name of listFiles(directory)) {
      const extension = extname(name).toLowerCase()
      if (MANIFEST_NAMES.includes(name.toLowerCase())) {
        for (const icon of manifestIcons(join(directory, name))) {
          if (MEASURABLE_IMAGE_EXTENSIONS.has(extname(icon).toLowerCase())) {
            fromManifest.add(icon)
            files.push({ path: icon, directory: dirname(icon) })
          }
        }
        continue
      }
      if (!MEASURABLE_IMAGE_EXTENSIONS.has(extension)) continue
      const stem = normalizeStem(name.slice(0, name.length - extension.length))
      if (stem.normalized === "favicon") iconHomes.add(directory)
      // ONLY A FILE ITS NAME COULD VOUCH FOR SPENDS THE BUDGET. The scoring below drops the rest anyway,
      // and counting them let 400 photos in a root `public/assets/images` end the scan before it reached
      // `apps/site/public/favicon.svg` (Pullfrog, on colinhacks/frizz#217). A file only a manifest vouches
      // for is pushed from the manifest itself.
      const squareCut = stem.square && BRAND_KIT_DIRECTORIES.includes(basename(directory))
      if (NEVER_AN_ICON.test(stem.normalized)) continue
      if (!nameScore(stem.normalized) && !(stem.normalized === projectStem && projectStem.length > 1) && !squareCut) continue
      files.push({ path: join(directory, name), directory })
      if (files.length >= MAX_CANDIDATES) break
    }
  }

  for (const { path, directory } of files) {
    if (seen.has(path)) continue
    seen.add(path)
    const extension = extname(path).toLowerCase()
    const { normalized, variant, square } = normalizeStem(basename(path, extname(path)))
    if (NEVER_AN_ICON.test(normalized)) continue

    const native = declaredNative.get(path)
    const named = nameScore(normalized)
    const isProjectNamed = normalized === projectStem && projectStem.length > 1
    const viaManifest = fromManifest.has(path)
    // The site's own `<link rel="icon">` or favicon setting names it, unless it is the framework's mark
    // a starter declares (FRAMEWORK_MARK).
    const declared = declaredWeb.has(path) && !FRAMEWORK_MARK.test(normalized)
    // In a brand kit the DIRECTORY says the file is a logo, so all its name has left to say is which
    // cut — and `-square` is the cut the tile wants. Both halves are needed: `frog-green-square.png`
    // is unrecognisable by name alone, and outside a kit `-square` is how any image at all gets
    // cropped (`public/team-square.png`).
    const squareCut = square && BRAND_KIT_DIRECTORIES.includes(basename(directory))
    // Something has to vouch for the file: its name, the project's name, a manifest listing it, a
    // brand kit holding it as the square cut, or a native app or a site declaring it as its icon.
    // Without this, `public/team-photo.png` is a candidate in every repo that has one.
    if (!named && !isProjectNamed && !viaManifest && !squareCut && !native && !declared) continue
    // INSIDE THE PROJECT, past any link. A directory listing keeps symlinks beside files and a manifest
    // can name `../`, so `public/logo.png` could lead anywhere on the disk. The icon route refuses to
    // serve such a file, so one picked here drew the monogram, and the picker would have offered it.
    if (!insideProject(path)) continue
    // A starter icon is never a candidate, wherever it sits (STARTER_ICON_BLOBS).
    if (isStarterIcon(path)) continue

    const dimensions = measure(path)
    if (!dimensions) continue
    const edge = Math.max(dimensions.width, dimensions.height)
    if (edge < MIN_EDGE) continue
    const aspect = dimensions.width / dimensions.height
    if (aspect < MIN_ASPECT || aspect > MAX_ASPECT) continue

    const home = iconHomes.has(directory)
    const segments = directory === root ? [] : relative(root, directory).split(sep)
    const generated = segments.some((segment) => GENERATED_DIRECTORIES.has(segment))
    // A declared native icon is an app icon whatever it is called, so its name scores as one. An SVG
    // favicon scores as the logo it is: `favicon` is low for the 16px raster browsers ask for, and a
    // scalable one is the mark itself. Frizz's own `favicon.svg` lost to `icon-512.png`, a raster of it.
    // A declared web icon the name table cannot read (opencode's `favicon-v3.svg`) is the site's favicon,
    // and scores as one.
    const faviconLike = named ? normalized === "favicon" : declared
    const nameValue = native
      ? NAME_SCORES[0]![1]
      : faviconLike && dimensions.scalable ? SCALABLE_FAVICON : named?.score ?? (declared ? FAVICON_NAME_SCORE : 0)
    const score =
      sizeScore(dimensions)
      + (FORMAT_SCORES[extension] ?? 0)
      + nameValue
      + (native ? NATIVE_DECLARED - native.penalty : 0)
      // A name that vouches for itself and ALSO says square is worth a little more than the same
      // name without it (`icon-square` over `icon`). A kit's square cut has no other name score, so
      // it gets an app icon's — which is what it is.
      + (!square ? 0 : named || isProjectNamed ? 2 : squareCut ? 20 : 0)
      + (isProjectNamed ? 16 : 0)
      + (viaManifest ? 8 : 0)
      + (declared ? DECLARED_WEB : 0)
      // The wayfinder payoff: everything sharing a directory with a favicon is lifted, so the big
      // sibling beats the favicon itself while both still beat an icon from some unrelated folder.
      + (home ? 10 : 0)
      // A `logo.svg` sitting in the project root is the most deliberate identity statement a repo
      // makes — it is there for the README, which is to say for people. Without this, zod's root
      // `logo.svg` lost to an `android-chrome-512x512.png` three levels down in a docs site, which is
      // a build artifact of the logo rather than the logo.
      + (segments.length === 0 ? 8 : 0)
      // A GLYPH is not a logo. `svgDeclaresColour` returns undefined for rasters and unreadable files,
      // so only a definite "this SVG paints no colour of its own" is penalised.
      + (svgDeclaresColour(path) === false ? -COLOURLESS_SVG_PENALTY : 0)
      - (variant ? 3 : 0)
      - (generated ? 6 : 0)
      - (native ? 0 : Math.min(8, segments.length * 2))

    const where = directory === root ? "the project root" : relative(root, directory)
    const size = dimensions.scalable
      ? "scalable"
      : `${Math.round(dimensions.width)}×${Math.round(dimensions.height)}`
    const why = native
      ? native.reason
      : declared
      ? "the icon its site declares"
      : isProjectNamed && !named
      ? "named after the project"
      : named?.reason ?? (squareCut ? "the square logo" : "listed in the web manifest")
    const colourless = svgDeclaresColour(path) === false ? ", no color of its own" : ""
    candidates.push({ path, score, dimensions, reason: `${size}, ${why}${colourless}, in ${where}` })
  }

  // Ties break towards the SHORTER path, which in practice means the less qualified filename: where
  // `.github/` holds both `logo.webp` and `logo-original.png` at the same score, `logo` is the one the
  // project maintains and `logo-original` is the artwork it was cut from.
  return candidates.sort(
    (a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path),
  )
}

/** The one icon to represent this project, or undefined if it does not ship anything usable. */
export function detectProjectIcon(root: string): ProjectIconCandidate | undefined {
  return projectIconCandidates(root)[0]
}

/** How many of the scan's candidates the icon picker offers. */
export const ICON_CHOICE_LIMIT = 8

/** One of the picker's choices, with the hash of its bytes (the tile's URL carries it as `v`) and their count. */
export interface ProjectIconChoice extends ProjectIconCandidate {
  hash: string
  bytes: number
}

/**
 * The picker's list as it was last made, per project root, so its tiles are served from it: one picker
 * opening is the list's query and then a request per tile, and each tile ran the whole scan again
 * (up to nine scans per opening, every one on the main thread). A path stays servable for a minute after
 * the scan offered it; what is served is still checked against the project's tree as it is now.
 */
const offered = new Map<string, { at: number; choices: ProjectIconChoice[] }>()
const OFFERED_FOR_MS = 60_000

/** A size in a file's name (`icon-192`, `favicon-32x32`, `logo@2x`), so one directory's sizes of one picture share a key. */
const SIZE_SUFFIX = /(?:[-_@]?\d+(?:x\d+)?|@\d+x)$/u

/**
 * The candidates the icon picker offers, best first: the scan's own pick, then its runners-up.
 *
 * The scan picks one of these and used to throw the rest away, so a wrong pick left the operator one
 * way out, uploading the right file by hand from wherever it lived. Showing the runners-up turns that
 * into a tap.
 *
 * ONE PICTURE, ONE CHOICE. A repo commonly carries the same logo in two or three places (a docs site's
 * `public/` and the root's `logo.svg` copied from it), and at two or three sizes in one place
 * (`icon-192.png` and `icon-512.png`), and a list of the same picture over and over reads as broken.
 * Identical bytes collapse into the best-ranked copy, and so do one directory's sizes of one name.
 */
export function projectIconChoices(root: string, limit = ICON_CHOICE_LIMIT): ProjectIconChoice[] {
  const seen = new Set<string>()
  const choices: ProjectIconChoice[] = []
  for (const candidate of projectIconCandidates(root)) {
    let body: Buffer
    try {
      body = readIconBytes(candidate.path)
    } catch {
      continue
    }
    const hash = iconContentHash(body)
    const sized = join(dirname(candidate.path), basename(candidate.path, extname(candidate.path)).toLowerCase().replace(SIZE_SUFFIX, ""))
    if (seen.has(hash) || seen.has(sized)) continue
    seen.add(hash)
    seen.add(sized)
    choices.push({ ...candidate, hash, bytes: body.length })
    if (choices.length >= limit) break
  }
  offered.set(root, { at: Date.now(), choices })
  return choices
}

/**
 * Serve one of the picker's choices by its path RELATIVE to the project — what the picker's tiles
 * draw. Only a path the scan offered is served (the list just made, or a fresh scan), so this route
 * cannot be aimed at any other file in the project. The file is read past any link, must still be an
 * image inside the project's tree, and is typed by what it really is rather than by the name it was
 * offered under: a link swapped in since the scan cannot hand out a source file as `image/png`.
 */
export function resolveProjectIconChoiceResponse(
  id: string | undefined,
  choice: string,
  options: { home?: string; size?: number } = {},
): ProjectIconResult {
  if (!id) return { status: 400 }
  const home = options.home ?? homedir()
  const entry = readRegistry(home).projects.find((project) => project.id === id)
  if (!entry) return { status: 404 }
  const wanted = join(entry.path, choice)
  const memo = offered.get(entry.path)
  const choices = memo && Date.now() - memo.at < OFFERED_FOR_MS ? memo.choices : projectIconChoices(entry.path)
  const found = choices.find((candidate) => candidate.path === wanted)
  if (!found) return { status: 404 }
  try {
    const real = realpathSync(found.path)
    const root = realpathSync(entry.path)
    const contentType = iconMediaType(real)
    if (!contentType || !real.startsWith(root + sep) || !isIconSource(real)) return { status: 404 }
    const body = readIconBytes(real)
    const hash = iconContentHash(body)
    // A tile's own size, as the square asks for its icon's: a 512px logo drawn in a 36px tile.
    const rendition = options.size ? projectIconRendition(id, body, hash, options.size, { home, keep: false }) : undefined
    if (rendition) return { status: 200, contentType: "image/png", body: rendition, hash, etag: `W/"${hash}-${options.size}.v${RENDITION_VERSION}"` }
    return { status: 200, contentType, body, hash, etag: `W/"${hash}"` }
  } catch {
    return { status: 404 }
  }
}

const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  // An Icon Composer bundle, served as the SVG icon-composer.ts draws from it.
  ".icon": "image/svg+xml",
}

/** The content type to serve a detected or uploaded icon as, or undefined if we would not serve it. */
export function iconMediaType(path: string): string | undefined {
  return MEDIA_TYPES[extname(path).toLowerCase()]
}

export type ProjectIconResult =
  | { status: 204 | 400 | 404 }
  | {
      status: 200
      contentType: string
      body: Buffer
      /** The ORIGINAL file's `iconContentHash` — what a current URL carries as `v`. */
      hash: string
      /** Names these exact bytes: the original, or one rendition of it. */
      etag: string
    }

/**
 * Serve a project's icon by project id — the whole of what `/_frizz/project-icon` does.
 *
 * SVG IS SERVED HERE AND REFUSED BY `/local-image`, which is worth being explicit about because it
 * looks like an inconsistency. The two routes trust different inputs. `/local-image` takes an
 * arbitrary absolute path out of agent-authored markdown, so an SVG there is a script the agent chose
 * the contents of. This route takes a project id and answers with a file inside that project — and
 * the rail renders it through `<img src>`, where every browser disables scripting outright. The
 * `default-src 'none'` CSP applied at the route is the belt to that braces. Refusing SVG here instead
 * would throw away the single best icon format, and the one a favicon scan finds most often.
 *
 * CONFINED to the project's own tree or its state dir. `/local-image` is deliberately unconfined and
 * says so; this one has no reason to be, since it only ever answers with a file it found itself.
 *
 * `size` asks for a rendition (icon-renditions.ts) — a PNG that many device pixels across.
 * Where there is none to give (an SVG, a JPEG, an original already that small) the original is the
 * answer, which a square draws exactly as it did before renditions existed.
 */
export function resolveProjectIconResponse(
  id: string | undefined,
  options: { home?: string; size?: number } = {},
): ProjectIconResult {
  if (!id) return { status: 400 }
  const home = options.home ?? homedir()
  const entry = readRegistry(home).projects.find((project) => project.id === id)
  if (!entry) return { status: 404 }

  const path = resolveProjectIcon(id, (root) => detectProjectIcon(root)?.path, { home })
  // A project with no icon is an ANSWER, not a missing resource: 204, and 404 stays for an id nobody
  // registered. The square falls back to its monogram either way (the <img> errors on an empty body),
  // but Chrome logs every 4xx an <img> gets as a console error, so a 404 here put one in devtools for
  // each iconless project on a page drawing the project rail, which is every desktop page since the
  // rail went on by default (2026-11-30), and failed every e2e that asserts a clean console.
  if (!path) return { status: 204 }
  const contentType = iconMediaType(path)
  if (!contentType) return { status: 404 }

  let real: string
  try {
    real = realpathSync(path)
    if (!isIconSource(real)) return { status: 404 }
  } catch {
    return { status: 404 }
  }
  const roots = [entry.path, projectStateDir(id, home)].map((root) => {
    try {
      return realpathSync(root)
    } catch {
      return root
    }
  })
  if (!roots.some((root) => real === root || real.startsWith(root + sep))) return { status: 404 }

  let body: Buffer
  try {
    body = readIconBytes(real)
  } catch {
    return { status: 404 }
  }
  const hash = iconContentHash(body)
  if (entry.iconHash !== hash) recordProjectIconHash(id, path, hash, home)
  const rendition = options.size ? projectIconRendition(id, body, hash, options.size, { home }) : undefined
  if (rendition) {
    return { status: 200, contentType: "image/png", body: rendition, hash, etag: `W/"${hash}-${options.size}.v${RENDITION_VERSION}"` }
  }
  return { status: 200, contentType, body, hash, etag: `W/"${hash}"` }
}

/** A browser tab draws its icon at 16 CSS px, and this is that at 4x. */
const TAB_ICON_PX = 64
/** The most an icon may add to every page it is sent in. A rendition at 64px is a few KB; an SVG or a JPEG has none. */
const TAB_ICON_MAX_BYTES = 64 * 1024

/**
 * A project's square for the browser tab of an agent's page (page-sandbox.ts), as a `data:` URI because the page can
 * fetch nothing: its icon, or where there is none to send, what the rail draws in its place. Undefined only for a
 * project nobody registered, and never an error: a page opens whatever became of its project's icon.
 */
export function projectIconDataUri(id: string, options: { home?: string } = {}): string | undefined {
  const dataUri = (type: string, body: Buffer) => `data:${type};base64,${body.toString("base64")}`
  try {
    const r = resolveProjectIconResponse(id, { ...options, size: TAB_ICON_PX })
    if (r.status === 200 && r.body.length <= TAB_ICON_MAX_BYTES) return dataUri(r.contentType, r.body)
  } catch {
    // A lookup also writes what it found, and a registry it cannot write must not cost the page.
  }
  const entry = findById(id, options.home)
  return entry && dataUri("image/svg+xml", Buffer.from(monogramSvg(entry, options.home)))
}

/** The rail's square at 16px (web ProjectRail.tsx ProjectSquare), drawn as a picture: a tab has no stylesheet. */
function monogramSvg(entry: RegistryEntry, home?: string): string {
  const tile = (fill: string, mark: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4.8" fill="${fill}"/>${mark}</svg>`
  // Home's tile is lighter than the rail's, which a dark tab strip swallowed.
  if (isHomeDirectory(entry.path, home)) return tile("#3a3f4a", `<path transform="translate(2.5 2.5) scale(.4583)" fill="none" stroke="#e6e7e9" stroke-width="2.5" stroke-linecap="round" d="${HOME_MARK}"/>`)
  const { tile: fill, letter } = monogramColors(entry.id)
  const text = monogram(registryDisplayName(entry), true).replace(/[<&]/g, (c) => `&#${c.charCodeAt(0)};`)
  // Centered by its capitals: half a cap height (0.7em in the system fonts) below the middle.
  return tile(fill, `<text x="8" y="11.1" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="600" font-size="9" fill="${letter}">${text}</text>`)
}
