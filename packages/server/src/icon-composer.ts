import { readFileSync, realpathSync, statSync } from "node:fs"
import { basename, extname, join, sep } from "node:path"
import { imageBytesDimensions } from "./image-header.ts"

// AN ICON COMPOSER FILE, flattened into one picture.
//
// Xcode 26 replaced the asset catalog's `.appiconset` with the `.icon` bundle Icon Composer writes: a
// DIRECTORY holding `icon.json` and an `Assets/` folder of layers. There is no finished picture in it
// anywhere. The background is a fill named in `icon.json`, and each layer is a separate image (one
// shape each) on a transparent 1024pt canvas; Xcode draws them into the app icon at build time, with
// Liquid Glass on top. So an app that has moved to it ships no file the scan could pick, and its
// square drew a monogram (measured on a real iOS app, 2026-12-08).
//
// This draws the bundle the way Icon Composer lays it out, minus the glass: the fill, then each visible
// layer back to front, each placed and scaled as `icon.json` says. The result is an SVG, which the icon
// route serves as it serves any SVG icon (through `<img>`, under a sandboxing CSP). Shadows,
// translucency, blur and the dark and tinted appearances are left out: on a 32px tile the light
// appearance's colors and shapes are what identify the app.
//
// The bundle comes out of somebody's repository, so it is read the way the icon scan reads files: a
// regular file only, size-capped, and never past the bundle's own directory.

/** Icon Composer's canvas for an iOS or macOS icon, in points. Layers are drawn against it. */
const CANVAS = 1024

/** Generous for `icon.json`, which is a couple of kilobytes. */
const MANIFEST_MAX_BYTES = 256 * 1024
/** One layer. Icon Composer layers are SVG or PNG artwork at the canvas size. */
const LAYER_MAX_BYTES = 2 * 1024 * 1024
/** The whole flattened icon, so a bundle of many large layers cannot grow a response without bound. */
const TOTAL_MAX_BYTES = 8 * 1024 * 1024
const MAX_LAYERS = 64

type Json = Record<string, unknown>

/** Whether `path` is an Icon Composer bundle: a `.icon` directory with an `icon.json` in it. */
export function isIconComposerBundle(path: string): boolean {
  if (extname(path).toLowerCase() !== ".icon") return false
  try {
    return statSync(path).isDirectory() && statSync(join(path, "icon.json")).isFile()
  } catch {
    return false
  }
}

/**
 * The bytes an icon path stands for: the file's own, or for an Icon Composer bundle the SVG drawn from
 * it. Throws as `readFileSync` does when there is nothing to read, so callers keep their error paths.
 */
export function readIconBytes(path: string): Buffer {
  if (extname(path).toLowerCase() !== ".icon") return readFileSync(path)
  const svg = isIconComposerBundle(path) ? iconComposerSvg(path) : undefined
  if (!svg) throw new Error(`Not an Icon Composer file: ${path}`)
  return svg
}

/** Whether an icon path can be served: a regular file, or an Icon Composer bundle. */
export function isIconSource(path: string): boolean {
  try {
    return statSync(path).isFile() || isIconComposerBundle(path)
  } catch {
    return false
  }
}

/** A bundle's file, or undefined: a regular file inside the bundle, past any link, under `maxBytes`. */
function readBundleFile(bundle: string, name: string, maxBytes: number): Buffer | undefined {
  try {
    const real = realpathSync(join(bundle, name))
    if (!real.startsWith(realpathSync(bundle) + sep)) return undefined
    const stat = statSync(real)
    if (!stat.isFile() || stat.size > maxBytes) return undefined
    return readFileSync(real)
  } catch {
    return undefined
  }
}

/**
 * A property's value for the default (light) appearance. Icon Composer writes a plain key when one
 * value holds everywhere, and `<key>-specializations` when it differs by appearance or platform.
 *
 * An entry for `light` overrides the base key, which is the fallback for every appearance: a real
 * manifest sets a layer's `hidden` to false and its light entry to true, so the base value alone draws
 * a layer the light icon hides. Platform-specific (`idiom`) entries are not this tile's and are skipped.
 */
function plain(owner: Json, key: string): unknown {
  const specializations = Array.isArray(owner[`${key}-specializations`]) ? (owner[`${key}-specializations`] as unknown[]) : []
  const general = specializations.filter((entry): entry is Json => isObject(entry) && entry.idiom === undefined && "value" in entry)
  const light = general.find((entry) => entry.appearance === "light")
  if (light) return light.value
  if (owner[key] !== undefined) return owner[key]
  return general.find((entry) => entry.appearance === undefined)?.value
}

/** A finite number. `JSON.parse` reads `1e999` as Infinity, which must never reach an SVG attribute. */
function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * `srgb:0.20000,0.40000,0.80000,1.00000` → `rgba(51,102,204,1)`. Display P3 and extended sRGB are drawn
 * as sRGB (clamped), which is close enough for a tile; `gray:` takes one channel and alpha.
 */
export function iconComposerColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const match = /^([a-z0-9-]+):\s*([-\d.,\s]+)$/iu.exec(value.trim())
  if (!match) return undefined
  const numbers = match[2]!.split(",").map((part) => Number(part.trim()))
  if (numbers.some((n) => !Number.isFinite(n))) return undefined
  const [r, g, b, a] = match[1]!.toLowerCase().includes("gray")
    ? [numbers[0], numbers[0], numbers[0], numbers[1]]
    : numbers
  if (r === undefined || g === undefined || b === undefined) return undefined
  const channel = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 255)
  const alpha = Math.min(1, Math.max(0, a ?? 1))
  return `rgba(${channel(r)},${channel(g)},${channel(b)},${Number(alpha.toFixed(3))})`
}

/** A point given as `{x, y}` fractions of the canvas, or undefined. */
function fraction(value: unknown): { x: number; y: number } | undefined {
  if (!isObject(value) || !finite(value.x) || !finite(value.y)) return undefined
  return { x: value.x, y: value.y }
}

/**
 * The SVG for a fill: a solid color, or a two-stop linear gradient (top to bottom unless the file gives
 * an `orientation`). `automatic-gradient` is a gradient the system derives from one color, drawn here as
 * that color. Absent or `automatic`, Icon Composer's default light background is white.
 */
function fillPaint(fill: unknown, id: string): { defs: string; paint: string } | undefined {
  if (isObject(fill)) {
    const solid = iconComposerColor(fill.solid ?? fill["automatic-gradient"])
    if (solid) return { defs: "", paint: solid }
    const stops = Array.isArray(fill["linear-gradient"]) ? fill["linear-gradient"].map(iconComposerColor) : []
    if (stops.length > 0 && stops.every(Boolean)) {
      const orientation = isObject(fill.orientation) ? fill.orientation : {}
      const start = fraction(orientation.start) ?? { x: 0.5, y: 0 }
      const stop = fraction(orientation.stop) ?? { x: 0.5, y: 1 }
      const offsets = stops.map((color, index) =>
        `<stop offset="${stops.length === 1 ? 0 : index / (stops.length - 1)}" stop-color="${color}"/>`).join("")
      return {
        defs: `<linearGradient id="${id}" x1="${start.x}" y1="${start.y}" x2="${stop.x}" y2="${stop.y}">${offsets}</linearGradient>`,
        paint: `url(#${id})`,
      }
    }
  }
  return undefined
}

/**
 * `translate(...) scale(...)` placing something of size `width`×`height` at the canvas center, moved
 * and scaled by Icon Composer's `position` (`scale`, `translation-in-points`).
 */
function placement(position: unknown, width: number, height: number): string {
  const scale = isObject(position) && finite(position.scale) && position.scale > 0 ? position.scale : 1
  const translation = isObject(position) && Array.isArray(position["translation-in-points"]) ? position["translation-in-points"] : []
  const dx = finite(translation[0]) ? translation[0] : 0
  const dy = finite(translation[1]) ? translation[1] : 0
  return `translate(${CANVAS / 2 + dx} ${CANVAS / 2 + dy}) scale(${scale}) translate(${-width / 2} ${-height / 2})`
}

/**
 * The media type each layer is embedded as. Every layer, an SVG one included, goes in as its own
 * `data:` image rather than inline markup: an inline SVG's `<style>` matches elements across the whole
 * composed document (two layers' `.cls-1` rules repainted each other) and its ids collide with the
 * other layers', where an image is a document of its own. The icon route's CSP still draws them.
 */
const LAYER_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
}

/** The SVG drawn from an Icon Composer bundle, or undefined when it holds nothing drawable. */
export function iconComposerSvg(bundle: string): Buffer | undefined {
  let manifest: Json
  try {
    const parsed: unknown = JSON.parse(readBundleFile(bundle, "icon.json", MANIFEST_MAX_BYTES)?.toString("utf8") ?? "")
    if (!isObject(parsed)) return undefined
    manifest = parsed
  } catch {
    return undefined
  }

  const defs: string[] = []
  const drawn: string[] = []
  let total = 0
  let layerCount = 0
  const background = fillPaint(plain(manifest, "fill"), "icon-fill") ?? { defs: "", paint: "#ffffff" }
  if (background.defs) defs.push(background.defs)

  // `groups` and each group's `layers` list the FRONTMOST first, as Icon Composer's sidebar does, so
  // they are drawn in reverse.
  const groups = Array.isArray(manifest.groups) ? manifest.groups.filter(isObject).reverse() : []
  groups.forEach((group, groupIndex) => {
    if (plain(group, "hidden") === true) return
    const layers = Array.isArray(group.layers) ? group.layers.filter(isObject).reverse() : []
    const parts: string[] = []
    layers.forEach((layer, layerIndex) => {
      if (plain(layer, "hidden") === true || layerCount >= MAX_LAYERS) return
      const name = typeof layer["image-name"] === "string" ? basename(layer["image-name"]) : undefined
      if (!name) return
      const relativePath = join("Assets", name)
      const bytes = readBundleFile(bundle, relativePath, LAYER_MAX_BYTES)
      if (!bytes || total + bytes.length > TOTAL_MAX_BYTES) return
      const type = LAYER_TYPES[extname(name).toLowerCase()]
      if (!type) return
      // Measured from the bytes already read, whole: never the file again, which a link could have
      // swapped since, and never a header budget chosen by a name the link's target may not carry.
      // Only a layer that IS an image counts: a corrupt `.svg` drew nothing yet made the bundle look
      // drawable, so a background alone outranked a working sibling. Its header is what says so (an
      // SVG's root tag, a raster's magic bytes); an SVG root with no size is drawn on the canvas.
      const dimensions = imageBytesDimensions(bytes)
      if (!dimensions && !(type === "image/svg+xml" && /<svg\b/iu.test(bytes.toString("utf8")))) return
      const width = dimensions?.width || CANVAS
      const height = dimensions?.height || CANVAS
      const prefix = `g${groupIndex}l${layerIndex}-`
      const artwork = `<image width="${width}" height="${height}" href="data:${type};base64,${bytes.toString("base64")}"/>`
      total += bytes.length
      layerCount++
      // A layer FILL recolors its artwork: the artwork's shape, painted in that color.
      const tint = fillPaint(plain(layer, "fill"), `${prefix}fill`)
      let filter = ""
      if (tint && !tint.defs) {
        defs.push(`<filter id="${prefix}tint"><feFlood flood-color="${tint.paint}"/><feComposite in2="SourceAlpha" operator="in"/></filter>`)
        filter = ` filter="url(#${prefix}tint)"`
      }
      const opacity = plain(layer, "opacity")
      const fade = finite(opacity) && opacity >= 0 && opacity < 1 ? ` opacity="${opacity}"` : ""
      parts.push(`<g transform="${placement(plain(layer, "position"), width, height)}"${filter}${fade}>${artwork}</g>`)
    })
    if (parts.length === 0) return
    const opacity = plain(group, "opacity")
    const fade = finite(opacity) && opacity >= 0 && opacity < 1 ? ` opacity="${opacity}"` : ""
    drawn.push(`<g transform="${placement(plain(group, "position"), CANVAS, CANVAS)}"${fade}>${parts.join("")}</g>`)
  })
  if (drawn.length === 0) return undefined

  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">`
      + (defs.length > 0 ? `<defs>${defs.join("")}</defs>` : "")
      + `<rect width="${CANVAS}" height="${CANVAS}" fill="${background.paint}"/>`
      + drawn.join("")
      + "</svg>",
  )
}
