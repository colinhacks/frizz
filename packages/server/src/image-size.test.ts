import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative } from "node:path"
import { test } from "node:test"
import type { TranscriptMessage } from "@frizz/shared"
import { splitComposerValue, splitProseAttachments } from "../../web/src/lib/imagePaths.ts"
import { isLightboxVideo, resolveLightboxPath } from "../../web/src/lib/lightbox.ts"
import { confineImageSizesJson, imagePathFor, knownImageSizeCount, localImageSize, messageImageSizes, projectTranscriptImageSizes, readImageSize } from "./image-size.ts"
import { localImageEtag, localImageNotModified, resolveLocalImage } from "./local-image.ts"

function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(33)
  b.writeUInt32BE(0x89504e47, 0)
  b.writeUInt32BE(0x0d0a1a0a, 4)
  b.writeUInt32BE(13, 8)
  b.write("IHDR", 12, "latin1")
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

function gif(width: number, height: number): Buffer {
  const b = Buffer.alloc(13)
  b.write("GIF89a", 0, "latin1")
  b.writeUInt16LE(width, 6)
  b.writeUInt16LE(height, 8)
  return b
}

function webp(chunk: "VP8X" | "VP8L" | "VP8 ", width: number, height: number): Buffer {
  const b = Buffer.alloc(40)
  b.write("RIFF", 0, "latin1")
  b.write("WEBP", 8, "latin1")
  b.write(chunk, 12, "latin1")
  if (chunk === "VP8X") {
    b.writeUIntLE(width - 1, 24, 3)
    b.writeUIntLE(height - 1, 27, 3)
  } else if (chunk === "VP8L") {
    b[20] = 0x2f
    b.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 21)
  } else {
    b.set([0x9d, 0x01, 0x2a], 23) // a key frame's start code
    b.writeUInt16LE(width, 26)
    b.writeUInt16LE(height, 28)
  }
  return b
}

// SOI, an optional APP1 Exif segment carrying an orientation, a big APP2 to push the frame past the first
// read, then SOF0.
function jpeg(width: number, height: number, opts: { orientation?: number; padding?: number } = {}): Buffer {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])]
  if (opts.orientation) {
    const tiff = Buffer.alloc(8 + 2 + 12 + 4)
    tiff.write("II", 0, "latin1")
    tiff.writeUInt16LE(42, 2)
    tiff.writeUInt32LE(8, 4)
    tiff.writeUInt16LE(1, 8)
    tiff.writeUInt16LE(0x0112, 10)
    tiff.writeUInt16LE(3, 12)
    tiff.writeUInt32LE(1, 14)
    tiff.writeUInt16LE(opts.orientation, 18)
    const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff])
    const head = Buffer.from([0xff, 0xe1, 0, 0])
    head.writeUInt16BE(payload.length + 2, 2)
    parts.push(head, payload)
  }
  let padding = opts.padding ?? 0
  while (padding > 0) {
    const length = Math.min(padding, 65533)
    const head = Buffer.from([0xff, 0xe2, 0, 0])
    head.writeUInt16BE(length + 2, 2)
    parts.push(head, Buffer.alloc(length))
    padding -= length
  }
  const sof = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 0, 0, 0, 3])
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  parts.push(sof, Buffer.alloc(12))
  return Buffer.concat(parts)
}

// A reader allowed what resolves under `root`, answering as remote-reads.ts does: with the canonical file.
function openUnder(root: string) {
  return (path: string): string | null => {
    try {
      const real = realpathSync(path)
      const inside = relative(root, real)
      return inside && !inside.startsWith("..") && !isAbsolute(inside) ? real : null
    } catch {
      return null
    }
  }
}

function dir(t: { after: (fn: () => void) => void }): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "frizz-image-size-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test("every format the gallery shows is sized from its header", (t) => {
  const root = dir(t)
  const cases: [string, Buffer, [number, number] | null][] = [
    ["a.png", png(2880, 1800), [2880, 1800]],
    ["a.gif", gif(320, 240), [320, 240]],
    ["x.webp", webp("VP8X", 1500, 989), [1500, 989]],
    ["l.webp", webp("VP8L", 680, 504), [680, 504]],
    ["v.webp", webp("VP8 ", 1382, 418), [1382, 418]],
    ["a.jpg", jpeg(1200, 800), [1200, 800]],
    // Stored landscape and marked to turn a quarter: the browser draws it portrait, and so must the box.
    ["rotated.jpg", jpeg(4032, 3024, { orientation: 6 }), [3024, 4032]],
    ["upright.jpg", jpeg(4032, 3024, { orientation: 3 }), [4032, 3024]],
    // A frame header 200KB in, past the first read, behind a camera's metadata.
    ["deep.jpg", jpeg(640, 480, { padding: 200_000 }), [640, 480]],
    ["junk.png", Buffer.from("not a picture at all, just words"), null],
    ["empty.png", Buffer.alloc(0), null],
  ]
  for (const [name, bytes, size] of cases) {
    writeFileSync(join(root, name), bytes)
    assert.deepEqual(readImageSize(join(root, name)), size, name)
  }
  assert.equal(readImageSize(join(root, "missing.png")), null)
})

test("a path is resolved to what the board resolves the same text to", () => {
  const base = { dir: "/repo", home: "/Users/me" }
  assert.equal(imagePathFor("/tmp/a.png", base), "/tmp/a.png")
  assert.equal(imagePathFor("/tmp/a%20b.png", base), "/tmp/a b.png")
  assert.equal(imagePathFor("shots/a.png", base), "/repo/shots/a.png")
  assert.equal(imagePathFor("./shots/a.png", base), "/repo/shots/a.png")
  assert.equal(imagePathFor("~/Desktop/a.jpeg", base), "/Users/me/Desktop/a.jpeg")
  assert.equal(imagePathFor("file:///tmp/a.webp", base), "/tmp/a.webp")
  assert.equal(imagePathFor("/tmp/a.png.", base), "/tmp/a.png")
  assert.equal(imagePathFor("/tmp/a.png#zoom", base), "/tmp/a.png")
  assert.equal(imagePathFor("https://example.com/a.png", base), null)
  assert.equal(imagePathFor("//cdn/a.png", base), null)
  assert.equal(imagePathFor("/tmp/a.txt", base), null)
  assert.equal(imagePathFor("shots/a.png", { dir: "", home: "" }), null)
  assert.equal(imagePathFor("cursor://file/tmp/a.png", base), "/tmp/a.png")
  assert.equal(imagePathFor("cursor://file/C:/shots/board.png", base), "C:/shots/board.png")
  assert.equal(imagePathFor("vscode://file/D:%5Cshots%5Cboard.png", base), "D:\\shots\\board.png")
  // A Windows drive path is a path, not a URL whose scheme is its drive letter.
  assert.equal(imagePathFor("C:\\shots\\a.png", base), "C:\\shots\\a.png")
  assert.equal(imagePathFor("D:/shots/a.png", base), "D:/shots/a.png")
  // The size is looked up under the board's own key for the same text, so the two resolvers are held to
  // each other over every form, not each to a hand-kept answer: a Windows editor link drifted that way.
  const targets = [
    "/tmp/a.png", "/tmp/a%20b.png", "shots/a.png", "./shots/a.png", "../up.png", "~/Desktop/a.jpeg", "~",
    "file:///tmp/a.webp", "file:///C:/shots/a.png", "/tmp/a.png#zoom", "/tmp/a.png?x=1", "https://example.com/a.png",
    "//cdn/a.png", "/tmp/a.txt", "cursor://file/tmp/a.png", "vscode://file/tmp/a%20b.png", "cursor://file/C:/shots/a.png",
    "vscode://file/C:%5Cshots%5Ca.png", "C:\\shots\\a.png", "D:/shots/a.png", "C%3A/shots/a.png",
  ]
  for (const target of targets) assert.equal(imagePathFor(target, base), resolveLightboxPath(target, base), target)
})

test("each message carries the sizes of the pictures it shows, and nothing else changes", (t) => {
  const root = dir(t)
  writeFileSync(join(root, "before.png"), png(1440, 900))
  writeFileSync(join(root, "after.png"), png(390, 844))
  writeFileSync(join(root, "sent.png"), png(100, 50))
  writeFileSync(join(root, "Screen Shot 2026-12-04 at 11.02.13.png"), png(2880, 1800))
  writeFileSync(join(root, "tool.png"), png(1280, 720))
  const message = (text: string, tools: TranscriptMessage["tools"] = []) => ({ role: "assistant", text, tools }) as TranscriptMessage
  const plain = message("No pictures here.")
  const messages = [
    plain,
    message(`Fixed.\n\n\`\`\`lightbox\n${root}/before.png  Before: the old one\nafter.png  After\n${root}/gone.png\n\`\`\``),
    message(`![shot](${root}/before.png) and a link to (${root}/after.png).`),
    message("", [{ name: "SendUserFile", sentImages: [join(root, "sent.png")] }]),
    // The commonest macOS screenshot name, as a gallery line with a caption and as a bare line of its own.
    message(`\`\`\`lightbox\n${root}/Screen Shot 2026-12-04 at 11.02.13.png  The board\n\`\`\`\n\nScreen Shot 2026-12-04 at 11.02.13.png`),
    // A screenshot a tool returned, on a message with no text.
    message("", [{ name: "mcp__chrome-devtools__take_screenshot", outputImage: join(root, "tool.png") }]),
  ]
  const out = projectTranscriptImageSizes(messages, { dir: root, home: "/nowhere" })
  assert.equal(out[0], plain)
  assert.deepEqual(out[1].imageSizes, { [join(root, "before.png")]: [1440, 900], [join(root, "after.png")]: [390, 844] })
  assert.deepEqual(out[2].imageSizes, { [join(root, "before.png")]: [1440, 900], [join(root, "after.png")]: [390, 844] })
  assert.deepEqual(out[3].imageSizes, { [join(root, "sent.png")]: [100, 50] })
  assert.deepEqual(out[4].imageSizes, { [join(root, "Screen Shot 2026-12-04 at 11.02.13.png")]: [2880, 1800] })
  assert.deepEqual(out[5].imageSizes, { [join(root, "tool.png")]: [1280, 720] })
  // A reader confined to some files is sent only their sizes, and a message left with none carries none.
  const confined = projectTranscriptImageSizes(messages, { dir: root, home: "/nowhere" }, (path) => (path.endsWith("before.png") ? path : null))
  assert.deepEqual(confined[1].imageSizes, { [join(root, "before.png")]: [1440, 900] })
  assert.equal(confined[3], messages[3])
  // A transcript with no picture is handed back as it came.
  assert.equal(projectTranscriptImageSizes([plain], { dir: root, home: "" })[0], plain)
})

test("a push already encoded for every reader is cut to what a confined reader may open", (t) => {
  const root = dir(t)
  mkdirSync(join(root, "repo"))
  mkdirSync(join(root, "home"))
  const open = join(root, "repo", "a.png")
  const closed = join(root, "home", "b.png")
  writeFileSync(open, png(10, 20))
  writeFileSync(closed, png(30, 40))
  const mayRead = (path: string) => (path.startsWith(join(root, "repo")) ? path : null)
  const full: TranscriptMessage = { role: "assistant", text: "x", tools: [], parts: [], imageSizes: { [open]: [10, 20], [closed]: [30, 40] } }
  const json = JSON.stringify(full)
  assert.deepEqual(JSON.parse(confineImageSizesJson(json, mayRead)).imageSizes, { [open]: [10, 20] })
  assert.equal(JSON.parse(confineImageSizesJson(json, () => null)).imageSizes, undefined)
  // Nothing to cut: the same string, so the window's parts still compare equal.
  assert.equal(confineImageSizesJson(json, (path) => path), json)
  const plain = JSON.stringify({ role: "assistant", text: "no pictures", tools: [] })
  assert.equal(confineImageSizesJson(plain, () => null), plain)
})

// The size and the check name one file. A link that pointed at a closed picture when it was sized, and at an
// open one now, is checked against the file its size came from, so the closed picture's size stays closed.
test("a confined reader never gets the size of a file it may not open, through a link that moved", (t) => {
  const root = dir(t)
  mkdirSync(join(root, "repo"))
  mkdirSync(join(root, "home"))
  writeFileSync(join(root, "repo", "open.png"), png(10, 20))
  writeFileSync(join(root, "home", "closed.png"), png(30, 40))
  const link = join(root, "repo", "link.png")
  symlinkSync(join(root, "home", "closed.png"), link)
  const base = { dir: root, home: "" }
  const message: TranscriptMessage = { role: "assistant", text: link, tools: [], parts: [] }
  const full = messageImageSizes(message, base)
  assert.deepEqual(full, { [link]: [30, 40] })
  rmSync(link)
  symlinkSync(join(root, "repo", "open.png"), link)
  // The reader may open what the link names now, so only the size's own file can withhold it.
  assert.equal(openUnder(join(root, "repo"))(link), join(root, "repo", "open.png"))
  assert.equal(messageImageSizes(message, base, openUnder(join(root, "repo"))), undefined)
  const json = JSON.stringify({ ...message, imageSizes: full })
  assert.equal(JSON.parse(confineImageSizesJson(json, openUnder(join(root, "repo")))).imageSizes, undefined)
})

// The same with no link at the picture itself: the closed folder the size was read from is swapped for a
// link to an open one. The name the size was read from now resolves somewhere a reader may open, but the
// file the policy hands back is not the file that was measured.
test("a confined reader never gets the size of a file it may not open, through a folder that moved", (t) => {
  const root = dir(t)
  mkdirSync(join(root, "repo"))
  mkdirSync(join(root, "home"))
  writeFileSync(join(root, "repo", "b.png"), png(10, 20))
  writeFileSync(join(root, "home", "b.png"), png(30, 40))
  const asked = join(root, "home", "b.png")
  const message: TranscriptMessage = { role: "assistant", text: asked, tools: [], parts: [] }
  const full = messageImageSizes(message, { dir: root, home: "" })
  assert.deepEqual(full, { [asked]: [30, 40] })
  rmSync(join(root, "home"), { recursive: true })
  symlinkSync(join(root, "repo"), join(root, "home"), "junction")
  assert.equal(openUnder(join(root, "repo"))(asked), join(root, "repo", "b.png"))
  assert.equal(messageImageSizes(message, { dir: root, home: "" }, openUnder(join(root, "repo"))), undefined)
  const json = JSON.stringify({ ...message, imageSizes: full })
  assert.equal(JSON.parse(confineImageSizesJson(json, openUnder(join(root, "repo")))).imageSizes, undefined)
})

// Every spaced name in a long gallery also splits into fragments that resolve to nothing; whole paths are
// counted first, so the fragments cannot spend the budget the gallery's later pictures need.
test("a long gallery of spaced file names is sized to its last picture", (t) => {
  const root = dir(t)
  const names = Array.from({ length: 36 }, (_, i) => `Screen Shot 2026-12-04 at 11.02.${String(i).padStart(2, "0")}.png`)
  names.forEach((name, i) => writeFileSync(join(root, name), png(100 + i, 50)))
  const text = ["```lightbox", ...names.map((name) => `${root}/${name}`), "```"].join("\n")
  const sizes = messageImageSizes({ role: "assistant", text, tools: [], parts: [] }, { dir: root, home: "" })
  assert.equal(Object.keys(sizes ?? {}).length, 36)
})

test("a picture asked for again with its tag answers 304, until the file changes", (t) => {
  const root = dir(t)
  const file = join(root, "shot.png")
  writeFileSync(file, png(10, 10))
  const first = resolveLocalImage(file)
  assert.equal(first.status, 200)
  if (first.status !== 200) return
  const etag = localImageEtag(first)
  assert.equal(localImageNotModified(first, etag), true)
  assert.equal(localImageNotModified(first, `W/"other", ${etag}`), true)
  assert.equal(localImageNotModified(first, undefined), false)
  // The same tag in its strong form names the same version (weak comparison, as the RPC's tags compare).
  assert.equal(localImageNotModified(first, etag.replace(/^W\//, "")), true)
  // Retaken at the same path: a new size, a new tag, the new bytes.
  writeFileSync(file, Buffer.concat([png(20, 10), Buffer.alloc(100)]))
  const retaken = resolveLocalImage(file)
  assert.equal(retaken.status, 200)
  if (retaken.status !== 200) return
  assert.notEqual(localImageEtag(retaken), etag)
  assert.equal(localImageNotModified(retaken, etag), false)
  // A range is never answered 304: a video seeks with ranges, and each one needs its bytes.
  const ranged = resolveLocalImage(file, "bytes=0-3")
  assert.equal(ranged.status, 206)
  if (ranged.status === 206) assert.equal(localImageNotModified(ranged, localImageEtag(ranged)), false)
})

// The server reads files it did not write, so a damaged or hostile header has to fail to "no size" (the
// picture is then laid out on load, as before) after a bounded read, never throw or spin.
test("a damaged or hostile header is no size, never an error", (t) => {
  const root = dir(t)
  const segment = (marker: number, length: number) => {
    const head = Buffer.from([0xff, marker, 0, 0])
    head.writeUInt16BE(length + 2, 2)
    return Buffer.concat([head, Buffer.alloc(length)])
  }
  const png4g = png(1, 1)
  png4g.writeUInt32BE(0xffffffff, 16)
  const vp8 = webp("VP8 ", 100, 100)
  vp8.fill(0, 23, 26) // no key-frame start code before the size words
  const cases: [string, Buffer, [number, number] | null][] = [
    ["fill.jpg", Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(1_200_000, 0xff)]), null],
    ["loop.jpg", Buffer.concat([Buffer.from([0xff, 0xd8]), ...Array.from({ length: 1000 }, () => Buffer.from([0xff, 0xe0, 0, 2]))]), null],
    ["zero-length.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), null],
    ["past-eof.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1, 2, 3]), null],
    // Twenty full-size metadata segments put the frame header past the scan limit: given up on, unread.
    ["too-deep.jpg", Buffer.concat([Buffer.from([0xff, 0xd8]), ...Array.from({ length: 20 }, () => segment(0xe2, 65533)), jpeg(640, 480).subarray(2)]), null],
    ["sos-first.jpg", Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xda, 10), jpeg(10, 10).subarray(2)]), null],
    ["huge.png", png4g, null],
    ["unkeyed.webp", vp8, null],
    ["truncated.png", png(10, 10).subarray(0, 20), null],
    ["truncated.gif", gif(10, 10).subarray(0, 8), null],
  ]
  for (const [name, bytes, size] of cases) {
    writeFileSync(join(root, name), bytes)
    assert.deepEqual(readImageSize(join(root, name)), size, name)
  }
})

test("the size cache stays bounded, and a path that names nothing is remembered too", (t) => {
  const root = dir(t)
  const file = join(root, "a.png")
  writeFileSync(file, png(30, 20))
  const now = Date.now()
  for (let i = 0; i < 4100; i++) localImageSize(join(root, `missing-${i}.png`), now)
  assert.equal(knownImageSizeCount(), 4000)
  assert.deepEqual(localImageSize(file, now), [30, 20])
  // Retaken at the same path, it is read again once the recheck window has passed.
  writeFileSync(file, Buffer.concat([png(60, 20), Buffer.alloc(10)]))
  assert.deepEqual(localImageSize(file, now), [30, 20])
  assert.deepEqual(localImageSize(file, now + 2001), [60, 20])
})

// THE BOARD AND THE SERVER MUST NAME THE SAME FILES. The sizes are keyed by the absolute path the board
// resolves a message's text to, and the board finds and resolves pictures with its own parsers (lib/imagePaths
// for bare path lines and a sent message's attachments, lib/lightbox for gallery entries and for a Markdown
// image's destination, which markdown.ts resolves the same way). A path the two read differently is a
// picture that silently jumps again, so this runs the board's own code over every spelling a worker or the
// human uses and wants the server to have sized exactly those files.
test("the server sizes every picture the board draws, under the path the board asks for it by", (t) => {
  const root = dir(t)
  const home = join(root, "home")
  mkdirSync(join(root, "shots"))
  mkdirSync(home)
  const names = ["a.png", "my shot.png", "shots/c.png", "shots/d e.png", "home/e.png", "f g.png", "h.png", "i.png", "j k.png", "l.png", "m n.png", "p.png", "q r.png", "u v.png", "w.jpg", "x.webp"]
  names.forEach((name, i) => writeFileSync(join(root, name), png(100 + i, 50 + i)))
  const base = { dir: root, home }
  const agent = [
    `Before the fix:\n\n${root}/a.png\n\nAnd the one with a space:\n\n${root}/my shot.png`,
    [
      "```lightbox",
      "shots/c.png  Before: relative",
      "./shots/d e.png After, spaced",
      "~/e.png",
      `\`${root}/f g.png\` a backticked one`,
      `- ${root}/h.png`,
      `![The image](${root}/i.png)`,
      `![Spaced](<${root}/j k.png>)`,
      `file://${root}/l.png`,
      `${root}/m%20n.png  Encoded`,
      `cursor://file${root}/w.jpg`,
      "```",
    ].join("\n"),
    `Inline: ![shot](p.png) and ![other](<${root}/q r.png>) in a sentence.`,
    `\`\`\`lightbox\n${root}/x.webp\n\`\`\``,
  ]
  const human = `Look at this\n${root}/u v.png`
  const board = (text: string, role: "assistant" | "user"): string[] => {
    if (role === "user") return splitComposerValue(text).attachments.filter((a) => a.kind === "image").map((a) => a.path)
    const paths: string[] = []
    const resolve = (target: string) => {
      const path = resolveLightboxPath(target, base)
      if (path && !isLightboxVideo(path)) paths.push(path)
    }
    for (const part of splitProseAttachments(text)) {
      if (part.kind === "image") paths.push(part.path)
      else if (part.kind === "lightbox") for (const entry of part.entries) resolve(entry.target)
      else if (part.kind === "md") for (const image of part.text.matchAll(/!\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)/g)) resolve(image[1].replace(/^<|>$/g, ""))
    }
    return paths
  }
  const drawn = new Set<string>()
  const sized = new Set<string>()
  for (const [text, role] of [...agent.map((text) => [text, "assistant"] as const), [human, "user"] as const]) {
    const message = { role, text, tools: [] } as unknown as TranscriptMessage
    for (const path of board(text, role)) drawn.add(path)
    for (const path of Object.keys(messageImageSizes(message, base) ?? {})) sized.add(path)
  }
  assert.equal(drawn.size, names.length, "the corpus draws every file once")
  assert.deepEqual([...sized].sort(), [...drawn].sort())
})
