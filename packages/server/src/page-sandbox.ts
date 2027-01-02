import { createHash } from "node:crypto"
import { Transform, type TransformCallback } from "node:stream"

// THE SCRIPT EVERY HTML PAGE FRIZZ SERVES RUNS FIRST, so that a page the sandbox would break works instead.
//
// The sandbox (local-file.ts HTML_PAGE_CSP) gives a page an opaque origin, and a browser refuses such a page its
// storage by THROWING at the first read of `localStorage`, `sessionStorage` or `document.cookie`. A page that
// reads one before it draws stops there and stays white, and the same file over `file://` is fine, so whoever
// wrote it saw nothing wrong (2026-12-22). Each gets a stand-in here, held in memory: the page starts with it empty
// and it is gone on a reload. The sandbox is untouched: nothing here reaches past the page itself.
//
// What it cannot stand in for is a frame's inside. Every frame in a sandboxed page has an opaque origin of its own,
// so `contentDocument` is null, and only a real origin would change that. IndexedDB, the cache and locks are left
// refusing too: of the 396 pages agents had linked on the maintainer's machine by then, none used one.
//
// Before the page's first script and after its doctype, or the page would be drawn in quirks mode. Written as
// page-bridge.ts is: a string, with no backtick or `${` in it.
const SCRIPT = String.raw`(() => {
  "use strict"
  document.currentScript.remove()
  const refuses = (read) => { try { read(); return false } catch { return true } }

  // A Storage as a page uses one: its methods, and its keys as properties.
  const memory = () => {
    const held = new Map()
    const methods = {
      getItem: (key) => held.has(String(key)) ? held.get(String(key)) : null,
      setItem: (key, value) => { held.set(String(key), String(value)) },
      removeItem: (key) => { held.delete(String(key)) },
      clear: () => { held.clear() },
      key: (at) => [...held.keys()][at] ?? null,
    }
    return new Proxy(Object.create(Storage.prototype), {
      get: (target, key) => key === "length" ? held.size : Object.hasOwn(methods, key) ? methods[key] : held.has(key) ? held.get(key) : Reflect.get(target, key),
      set: (target, key, value) => { held.set(String(key), String(value)); return true },
      has: (target, key) => held.has(key) || Reflect.has(target, key),
      deleteProperty: (target, key) => { held.delete(key); return true },
      ownKeys: () => [...held.keys()],
      getOwnPropertyDescriptor: (target, key) => held.has(key) ? { value: held.get(key), writable: true, enumerable: true, configurable: true } : undefined,
    })
  }
  for (const name of ["localStorage", "sessionStorage"]) {
    if (refuses(() => window[name])) Object.defineProperty(window, name, { value: memory(), configurable: true, enumerable: true })
  }

  if (refuses(() => document.cookie)) {
    const jar = new Map()
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () => [...jar].map(([name, value]) => name + "=" + value).join("; "),
      set: (line) => {
        const [pair, ...attributes] = String(line).split(";").map((part) => part.trim())
        const [name, ...value] = pair.split("=")
        const said = (what) => attributes.find((part) => part.toLowerCase().startsWith(what))?.slice(what.length)
        const age = said("max-age=")
        const until = said("expires=")
        const over = age !== undefined ? Number(age) <= 0 : until !== undefined && Date.parse(until) <= Date.now()
        if (over) jar.delete(name)
        else jar.set(name, value.join("="))
      },
    })
  }
})()`

// SENT AS ONE LINE, which is what the eval is for: the page's own lines keep their numbers, so an error in it still
// names the line its author would look at. Both policies a page is served under allow eval. Comments stay here, and a
// `<` is escaped so that nothing inside can end the tag. The tags are plain strings, for the reason page-bridge.ts gives.
const SOURCE = JSON.stringify(SCRIPT.replace(/^\s*\/\/.*\n/gm, "")).replaceAll("<", "\\u003c")
const SCRIPT_TEXT = "<script>(0, eval)(" + SOURCE + ")</script>"

// THE TAB OF A PAGE THAT NAMES NO ICON WEARS ITS PROJECT'S. Few pages an agent writes carry one, so their tabs had
// nothing to tell one project's page from another's. Once the page is parsed, so its own icon is always the one
// shown, and as a `data:` URI because the sandbox lets the page load nothing from the board. For the same reason a
// page that names `/favicon.svg` or a file beside itself has named none: most that name one do (2027-01-01). Asked of
// the address the browser makes of it, so `//cdn.example.com/icon.svg` is the page's own on a board served over `https:`,
// the only kind it loads on.
// One line for the reason SOURCE is, and short enough to be written as one.
const ICON_SCRIPT = `((icon) => { document.currentScript.remove(); addEventListener("DOMContentLoaded", () => { if ([...document.querySelectorAll('link[rel~="icon" i]')].some(({ href }) => /^(data|blob|https):/.test(href) && !href.startsWith(location.origin + "/"))) return; const link = document.createElement("link"); link.rel = "icon"; link.href = icon; document.head?.append(link) }) })`

/**
 * What a page is sent with at its start, and the name of those bytes. Every function below asks for it: a page's length,
 * its validator and its body have to speak of the same one, and who may see a project's icon is the caller's to say.
 */
export interface PageScript { bytes: Buffer; tag: string }

/** `icon`: the project's, as a `data:` URI, for a page that declares none of its own. */
export function pageScript(icon?: string): PageScript {
  const bytes = Buffer.from(SCRIPT_TEXT + (icon ? "<script>" + ICON_SCRIPT + "(" + JSON.stringify(icon).replaceAll("<", "\\u003c") + ")</script>" : ""))
  return { bytes, tag: createHash("sha256").update(bytes).digest("base64url").slice(0, 8) }
}

/** How much of a page's start is read to find where the script goes: past the comments a page may open with. */
const OPENING_BYTES = 64 * 1024

const BETWEEN = /(?:\s+|<!--(?:-?>|[^]*?--!?>))*/y
// What may stand before the page's first script, in the order it may stand there.
const OPENING = [
  /<!doctype[^>]*>/iy,
  /<html(?=[\s/>])(?:"[^"]*"|'[^']*'|[^>"'])*>/iy,
  /<head(?=[\s/>])(?:"[^"]*"|'[^']*'|[^>"'])*>/iy,
]

/** The byte the script goes in at: after the doctype, `<html>` and `<head>`, whichever of them the page opens with. */
export function pageScriptOffset(page: Buffer): number {
  // Latin-1, so a character is a byte. The first three are a byte order mark.
  const text = page.toString("latin1", 0, OPENING_BYTES)
  let at = text.startsWith("\u00ef\u00bb\u00bf") ? 3 : 0
  for (const tag of OPENING) {
    BETWEEN.lastIndex = at
    BETWEEN.exec(text)
    tag.lastIndex = BETWEEN.lastIndex
    if (tag.test(text)) at = tag.lastIndex
  }
  return at
}

/** The page's bytes with the script in place. */
export function withPageScript(page: Buffer, script: PageScript): Buffer<ArrayBuffer> {
  const at = pageScriptOffset(page)
  return Buffer.concat([page.subarray(0, at), script.bytes, page.subarray(at)])
}

/** The same for a page streamed off the disk: its opening is held until there is enough of it to place the script. */
export function pageScriptInserter(script: PageScript): Transform {
  let opening: Buffer[] | null = []
  let held = 0
  const place = (stream: Transform) => {
    stream.push(withPageScript(Buffer.concat(opening!), script))
    opening = null
  }
  return new Transform({
    transform(chunk: Buffer, _encoding, done: TransformCallback) {
      if (!opening) return done(null, chunk)
      opening.push(chunk)
      held += chunk.length
      if (held >= OPENING_BYTES) place(this)
      done()
    },
    flush(done: TransformCallback) {
      if (opening) place(this)
      done()
    },
  })
}

/** How long a page of `size` bytes is once it carries the script. An empty file is served empty. */
export function pageLength(size: number, script: PageScript): number {
  return size === 0 ? 0 : size + script.bytes.length
}

/** The validator of a page served with the script: the file's own, and the script's, so a new build is a new entity. */
export function pageEtag(fileEtag: string, script: PageScript): string {
  return fileEtag.replace(/"$/, `-${script.tag}"`)
}
