import { execFile } from "node:child_process"

// WHICH APPS CAN OPEN A FILE, asked of the OS, for the reader's Open menu (web OpenWithButton.tsx). The
// same list is the opener's allowlist: `openLocalFile` hands `open -a` an app only when this list, asked
// again on the server, names it for that file. So the page picks among the apps the OS offers for the
// file, and never names an executable of its own (shared `LocalFileOpener`).
//
// macOS only. LaunchServices answers through NSWorkspace, which osascript's JavaScript bridge reaches
// with no compiled helper in about 100ms. Windows (SHAssocEnumHandlers) and Linux (each desktop's own
// MIME database) have no equivalent one call away, so there the menu offers the default app and the
// file manager alone.

/** One app the OS says can open a file. `path` is the bundle `open -a` is handed; `icon` a PNG data URI. */
export interface LocalFileApp {
  path: string
  name: string
  icon?: string
}

export interface LocalFileApps {
  /** The OS default first, then by name. Empty where Frizz cannot ask the OS. */
  apps: LocalFileApp[]
  /** The app a double-click would use, when it is one of `apps`. */
  defaultApp: string | null
  /** The file manager's own words for showing the file, and on macOS Finder's icon. */
  reveal: { label: string; icon?: string }
}

/** What the script reports, before Frizz filters it. Exported for the filter's test. */
export interface RawAppList {
  defaultApp: string | null
  apps: { path: string; id: string | null; name: string; icon?: string }[]
  /** Every app that opens plain text: the ones that SHOW a file rather than run it. */
  textApps: string[]
  finderIcon?: string
}

const FINDER = "/System/Library/CoreServices/Finder.app"

// argv: the file, then a JSON list of app paths whose icons the server already holds. Icons are drawn
// at 32px, the 2x of the menu's 16px.
const SCRIPT = String.raw`
ObjC.import("AppKit")
function png(ws, path) {
  const px = 32
  const image = ws.iconForFile(path)
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, px, px, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0)
  $.NSGraphicsContext.saveGraphicsState
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep))
  image.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, px, px), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1)
  $.NSGraphicsContext.restoreGraphicsState
  return rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).base64EncodedStringWithOptions(0).js
}
function paths(list) {
  const out = []
  if (!list || list.isNil()) return out
  for (let i = 0; i < list.count; i++) out.push(list.objectAtIndex(i).path.js)
  return out
}
function run(argv) {
  const ws = $.NSWorkspace.sharedWorkspace
  const fm = $.NSFileManager.defaultManager
  const known = new Set(JSON.parse(argv[1] || "[]"))
  const url = $.NSURL.fileURLWithPath(argv[0])
  const def = ws.URLForApplicationToOpenURL(url)
  const apps = paths(ws.URLsForApplicationsToOpenURL(url)).map((path) => {
    const bundle = $.NSBundle.bundleWithPath(path)
    const id = bundle.isNil() ? undefined : bundle.bundleIdentifier.js
    return { path, id: id || null, name: fm.displayNameAtPath(path).js, icon: known.has(path) ? undefined : png(ws, path) }
  })
  const UTType = $.NSClassFromString("UTType")
  const textApps = UTType.isNil() ? [] : paths(ws.URLsForApplicationsToOpenContentType(UTType.typeWithIdentifier("public.plain-text")))
  const finderIcon = known.has("${FINDER}") ? undefined : png(ws, "${FINDER}")
  return JSON.stringify({ defaultApp: def.isNil() ? null : def.path.js, apps, textApps, finderIcon })
}
`

/**
 * The apps worth offering, from LaunchServices' raw answer. LaunchServices registers every app bundle
 * it has ever seen, so its list for a Markdown file here also held two copies of Chrome for Testing out
 * of puppeteer's and Playwright's caches and Instruments from inside Xcode (2026-12-01). Dropped: a
 * bundle in a hidden folder or a cache, a bundle nested in another app, and a second copy of an app.
 *
 * `runs`: the system opener would RUN this file (`runsWhenOpened`). Then only the apps that also open
 * plain text are offered, which show it: for a `.command` that keeps TextEdit and the editors and drops
 * Terminal, which claims the type in order to execute it.
 */
export function offeredApps(raw: RawAppList, runs: boolean): Pick<LocalFileApps, "apps" | "defaultApp"> {
  const text = new Set(raw.textApps)
  const seen = new Set<string>()
  const apps: LocalFileApp[] = []
  for (const app of raw.apps) {
    if (!app.path.endsWith(".app")) continue
    const parent = app.path.slice(0, app.path.lastIndexOf("/"))
    if (parent.includes(".app/") || parent.endsWith(".app")) continue
    if (/\/\.[^/]/.test(app.path) || app.path.includes("/Library/Caches/")) continue
    if (runs && !text.has(app.path)) continue
    const key = app.id ?? app.path
    if (seen.has(key)) continue
    seen.add(key)
    apps.push({ path: app.path, name: app.name.replace(/\.app$/i, ""), ...(app.icon ? { icon: app.icon } : {}) })
  }
  const defaultApp = apps.some((app) => app.path === raw.defaultApp) ? raw.defaultApp : null
  apps.sort((a, b) => Number(b.path === defaultApp) - Number(a.path === defaultApp) || a.name.localeCompare(b.name))
  return { apps, defaultApp }
}

export function revealLabel(platform: NodeJS.Platform): string {
  return platform === "darwin" ? "Show in Finder" : platform === "win32" ? "Show in Explorer" : "Open containing folder"
}

export type RunAppScript = (file: string, knownIcons: readonly string[]) => Promise<RawAppList>

function runScript(file: string, knownIcons: readonly string[]): Promise<RawAppList> {
  return new Promise((resolve, reject) => {
    execFile("osascript", ["-l", "JavaScript", "-e", SCRIPT, file, JSON.stringify(knownIcons)], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) return reject(error)
      try {
        resolve(JSON.parse(stdout) as RawAppList)
      } catch (parse) {
        reject(parse as Error)
      }
    })
  })
}

// An app's icon does not change while it is installed, so each is drawn once per server.
const icons = new Map<string, string>()
// One answer per file for a minute: the menu asks when a reader opens, and the open that follows a pick
// asks again to check the app. A newly installed app shows up after that.
const answers = new Map<string, { at: number; value: LocalFileApps }>()
const ANSWER_TTL_MS = 60_000
const ANSWER_CAP = 200

/** The apps that can open `path`, which must already be canonical and allowed (`resolveLocalFile`). */
export async function listLocalFileApps(
  path: string,
  options: { runs: boolean; platform?: NodeJS.Platform; run?: RunAppScript; now?: number },
): Promise<LocalFileApps> {
  const platform = options.platform ?? process.platform
  const reveal = { label: revealLabel(platform) }
  if (platform !== "darwin") return { apps: [], defaultApp: null, reveal }
  const now = options.now ?? Date.now()
  const key = `${options.runs ? "runs" : "shows"}:${path}`
  const cached = options.run ? undefined : answers.get(key)
  if (cached && now - cached.at < ANSWER_TTL_MS) return cached.value
  const raw = await (options.run ?? runScript)(path, [...icons.keys()])
  for (const app of raw.apps) if (app.icon) icons.set(app.path, `data:image/png;base64,${app.icon}`)
  if (raw.finderIcon) icons.set(FINDER, `data:image/png;base64,${raw.finderIcon}`)
  const offered = offeredApps({ ...raw, apps: raw.apps.map(({ icon: _drawn, ...app }) => ({ ...app, icon: icons.get(app.path) })) }, options.runs)
  const value: LocalFileApps = { ...offered, reveal: { ...reveal, ...(icons.has(FINDER) ? { icon: icons.get(FINDER) } : {}) } }
  if (!options.run) {
    answers.delete(key)
    answers.set(key, { at: now, value })
    if (answers.size > ANSWER_CAP) answers.delete(answers.keys().next().value!)
  }
  return value
}
