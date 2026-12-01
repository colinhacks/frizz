import { closeSync, openSync, readSync, readdirSync } from "node:fs"
import { basename, join } from "node:path"

// WHAT A PROJECT CALLS ITSELF, read from the project.
//
// A project is named for its folder until the operator renames it, and a folder is named for a shell:
// `hey-api`, `frizz`. The name a person would write is nearly always already in the checkout — the first
// heading of its README (`<h1>Hey API</h1>`, `# Frizz`), or a package's `displayName` — the same way its
// icon is nearly always already there (project-icon.ts). So the card reads it from there, and the
// operator's rename stays the override over both.
//
// THE README IS TRUSTED ONLY WHEN IT SPELLS THE FOLDER'S OWN NAME. A first heading is just as often
// "Getting started", "Overview" or a fork's "My notes on X", and a card renamed to that is worse than
// `hey-api`. So a heading is taken only when, letters and digits alone, it IS the folder's name or the
// package's: "Hey API" for `hey-api`, "Frizz" for `frizz`. All it changes is spacing and capitals.
//
// CHEAP, because it runs whenever a project opens: one directory listing, the head of one README, and one
// package.json, all read synchronously and capped.

/** Enough for a hero block of badges before the heading; a README's title is never further in. */
const README_HEAD_BYTES = 16 * 1024
/** A name, not a tagline. */
const MAX_NAME_LENGTH = 60

/** Letters and digits only, lowercased and without accents: the name with its spacing and capitals gone. */
function compact(text: string): string {
  return text.normalize("NFKD").replace(/[̀-ͯ]/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")
}

/** At most `bytes` of the file, read as that many and no more: a 40 MB README costs what a short one does. */
function readHead(path: string, bytes: number): string | undefined {
  let fd: number
  try {
    fd = openSync(path, "r")
  } catch {
    return undefined
  }
  try {
    const buffer = Buffer.alloc(bytes)
    const read = readSync(fd, buffer, 0, bytes, 0)
    // A multi-byte character cut at the cap decodes as U+FFFD, past anything a heading or a name is read from.
    return buffer.toString("utf8", 0, read)
  } catch {
    return undefined
  } finally {
    closeSync(fd)
  }
}

function packageJson(dir: string): Record<string, unknown> | undefined {
  const raw = readHead(join(dir, "package.json"), 256 * 1024)
  if (!raw) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** A plausible display name, or undefined: one line, not too long, with a letter or digit in it. */
function asName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const name = value.replace(/\s+/gu, " ").trim()
  if (!name || name.length > MAX_NAME_LENGTH || !compact(name)) return undefined
  return name
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" }

/** A heading's text as it reads: no tags, images, link targets, code ticks or emphasis marks. */
function headingText(raw: string): string {
  return raw
    .replace(/<[^>]*>/gu, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/&(#39|[a-z]+);/giu, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole)
    .replace(/[`*_]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
}

/** The README's first level-1 heading, whichever way it is written: `# X`, `X` over `===`, or `<h1>X</h1>`. */
export function readmeTitle(markdown: string): string | undefined {
  // Fenced code can hold a `# comment` that is not a heading.
  const text = markdown.replace(/^(```|~~~)[\s\S]*?^\1/gmu, "")
  const found: { at: number; raw: string }[] = []
  const html = /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/iu.exec(text)
  if (html) found.push({ at: html.index, raw: html[1] ?? "" })
  const atx = /^ {0,3}#[ \t]+(.+?)[ \t]*#*[ \t]*$/mu.exec(text)
  if (atx) found.push({ at: atx.index, raw: atx[1] ?? "" })
  const setext = /^ {0,3}(\S[^\n]*)\n {0,3}=+[ \t]*$/mu.exec(text)
  if (setext) found.push({ at: setext.index, raw: setext[1] ?? "" })
  found.sort((a, b) => a.at - b.at)
  for (const { raw } of found) {
    const title = headingText(raw)
    if (title) return title
  }
  return undefined
}

function readme(dir: string): string | undefined {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return undefined
  }
  // README.md before a bare README, and either case: a checkout made on Windows can say `Readme.md`.
  const pick = names
    .filter((n) => /^readme(\.(md|markdown|mdx|txt))?$/iu.test(n))
    .sort((a, b) => Number(!/\.(md|markdown|mdx)$/iu.test(a)) - Number(!/\.(md|markdown|mdx)$/iu.test(b)))[0]
  return pick ? readHead(join(dir, pick), README_HEAD_BYTES) : undefined
}

/**
 * The name the project gives itself, or undefined when it gives none this can trust.
 *
 * In order: package.json's `displayName` (a VS Code extension's) or `productName` (an Electron app's),
 * which say outright what the thing is called; then the README's first heading, only when it spells the
 * folder's name or the package's (see the header). A name that is just the folder's own is not returned:
 * the folder is what the card says already.
 */
export function detectProjectName(dir: string): string | undefined {
  const folder = basename(dir)
  const pkg = packageJson(dir)
  let named = asName(pkg?.displayName) ?? asName(pkg?.productName)
  if (!named) {
    const title = readmeTitle(readme(dir) ?? "")
    if (title) {
      const packageName = typeof pkg?.name === "string" ? pkg.name.replace(/^@[^/]+\//u, "") : undefined
      const own = new Set([compact(folder), ...(packageName ? [compact(packageName)] : [])].filter(Boolean))
      // The heading, or its part before a tagline: "Hey API — typed SDKs from your spec" names "Hey API".
      // Each piece is held to a name's length on its own, so a long tagline does not throw out the name.
      const candidates = [title, title.split(/\s+[-–—|:]\s+|:\s+/u)[0] ?? ""].map(asName)
      named = candidates.find((candidate) => candidate !== undefined && own.has(compact(candidate)))
    }
  }
  return named && named !== folder ? named : undefined
}
