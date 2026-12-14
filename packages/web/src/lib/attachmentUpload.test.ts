import { test } from "node:test"
import assert from "node:assert/strict"
import { ATTACHMENT_PIECE_BYTES, RELAY_MAX_VISITOR_BODY } from "@frizz/shared"
import { takesBinaryUploads, UPLOAD_TOO_LARGE, UPLOAD_UNREACHABLE, uploadAttachment, uploadAttachments, uploadStatusReason, type AttachmentFetch } from "./attachmentUpload.ts"

// The frizz.sh relay's cap on a request body, the value the relay itself enforces, and its answer.
const RELAY_CAP = RELAY_MAX_VISITOR_BODY
const tooLarge = () => new Response("That request is larger than a Frizz board accepts.", { status: 413 })

/** What a request carried: JSON's fields, or a binary body's bytes with the fields from its query (attachment-intake.ts). */
async function bodyOf(url: string, init: { headers: Record<string, string>; body: string | Blob }) {
  if (typeof init.body === "string") {
    const body = JSON.parse(init.body) as { name?: string; data?: string; upload?: string; part?: number; parts?: number }
    return { ...body, bytes: body.data === undefined ? undefined : Buffer.from(body.data, "base64"), size: Buffer.byteLength(init.body) }
  }
  assert.equal(init.headers["content-type"], "application/octet-stream")
  const query = new URL(url).searchParams
  const bytes = Buffer.from(await init.body.arrayBuffer())
  const part = query.get("part")
  return { name: query.get("name") ?? undefined, upload: query.get("upload") ?? undefined, part: part === null ? undefined : Number(part), parts: undefined, bytes, size: bytes.length }
}

/** A board behind the relay: keeps what each route is sent, and joins pieces the way attachment-intake.ts does. */
function relayedBoard() {
  const routes: string[] = []
  const largest = { body: 0 }
  const sent = { bytes: 0 }
  const pieces = new Map<string, Map<number, Buffer>>()
  let inFlight = 0
  let mostInFlight = 0
  const send: AttachmentFetch = async (url, init) => {
    const route = new URL(url).pathname.slice("/_frizz/p".length)
    routes.push(route)
    const body = await bodyOf(url, init)
    sent.bytes += body.size
    largest.body = Math.max(largest.body, body.size)
    if (body.size > RELAY_CAP) return tooLarge()
    inFlight++
    mostInFlight = Math.max(mostInFlight, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 5))
    inFlight--
    if (route === "/attach") return Response.json({ path: `/state/attachments/1/${body.name}`, bytes: body.bytes!.length })
    if (route === "/attach/piece") {
      const held = pieces.get(body.upload!) ?? new Map<number, Buffer>()
      held.set(body.part!, body.bytes!)
      pieces.set(body.upload!, held)
      return Response.json({ piece: body.part })
    }
    const held = pieces.get(body.upload!)
    if (!held || held.size !== body.parts) return Response.json({ error: "missing piece" }, { status: 400 })
    joined = Buffer.concat([...held.keys()].sort((a, b) => a - b).map((part) => held.get(part)!))
    return Response.json({ path: `/state/attachments/2/${body.name}` })
  }
  let joined: Buffer | undefined
  return { send, routes, largest, sent, joined: () => joined, mostInFlight: () => mostInFlight }
}

const screenshot = (bytes: number) => {
  const file = new Uint8Array(bytes)
  for (let i = 0; i < bytes; i++) file[i] = (i * 31 + 7) % 256
  return file
}
const BASE = "https://ada.frizz.sh/_frizz/p"

test("a full-screen screenshot crosses the relay in pieces and is joined byte for byte", async () => {
  // 2.4 MB, a 1290×2796 iPhone screenshot's PNG: sent whole, its body is ~3.2 MB, past the relay's cap.
  const bytes = screenshot(2_400_000)
  const board = relayedBoard()
  const result = await uploadAttachment(new Blob([bytes]), "IMG_7630.PNG", BASE, board.send)
  assert.deepEqual(result, { path: "/state/attachments/2/IMG_7630.PNG" })
  const parts = Math.ceil(bytes.length / ATTACHMENT_PIECE_BYTES)
  assert.deepEqual(board.routes, [...Array(parts).fill("/attach/piece"), "/attach/commit"])
  assert.ok(board.largest.body <= RELAY_CAP, `a ${board.largest.body}-byte request would meet the relay's 413`)
  assert.ok(board.joined()!.equals(Buffer.from(bytes)))
  assert.equal(board.mostInFlight(), 3, "pieces go up a few at a time")
})

test("a batch goes up a few files at a time, under one cap on requests, and answers in the order it was given", async () => {
  // Twenty phone screenshots and two photos large enough for pieces: sent one file at a time, every request
  // waited out the one before it.
  const board = relayedBoard()
  const names = [...Array.from({ length: 20 }, (_, i) => `IMG_${8200 + i}.png`), "IMG_8300.heic", "IMG_8301.heic"]
  const files = names.map((name, i) => ({ name, blob: new Blob([screenshot(i < 20 ? 200_000 : ATTACHMENT_PIECE_BYTES * 3)]) }))
  const events: string[] = []
  let sending = 0
  let mostFiles = 0
  const results = await uploadAttachments(files, ({ blob, name }, send) => uploadAttachment(blob, name, BASE, send), {
    onStart: (i) => {
      events.push(`start ${i}`)
      mostFiles = Math.max(mostFiles, ++sending)
    },
    onSettled: (i) => {
      events.push(`settled ${i}`)
      sending--
    },
  }, board.send)
  assert.deepEqual(results.map((r) => ("path" in r ? r.path.split("/").pop() : r.error)), names)
  assert.equal(mostFiles, 3, "three files are in flight at once")
  assert.equal(board.mostInFlight(), 4, "however many pieces those files have, four requests at most")
  for (let i = 0; i < files.length; i++) assert.ok(events.indexOf(`start ${i}`) < events.indexOf(`settled ${i}`))
})

test("a file that fails in a batch fails alone", async () => {
  const board = relayedBoard()
  const send: AttachmentFetch = async (url, init) => (url.includes("name=b.png") ? Response.json({ error: "disk full" }, { status: 500 }) : board.send(url, init))
  const files = ["a.png", "b.png", "c.png"].map((name) => ({ name, blob: new Blob([screenshot(10)]) }))
  const results = await uploadAttachments(files, ({ blob, name }, pooled) => uploadAttachment(blob, name, BASE, pooled, true), {}, send)
  assert.deepEqual(results, [{ path: "/state/attachments/1/a.png" }, { error: "disk full" }, { path: "/state/attachments/1/c.png" }])
})

test("a file of one piece goes up whole, as before", async () => {
  const board = relayedBoard()
  const result = await uploadAttachment(new Blob([screenshot(ATTACHMENT_PIECE_BYTES)]), "IMG_7622.jpeg", BASE, board.send)
  assert.deepEqual(result, { path: "/state/attachments/1/IMG_7622.jpeg" })
  assert.deepEqual(board.routes, ["/attach"])
  assert.ok(board.largest.body <= RELAY_CAP)
})

test("a refusal says why: the board's own reason, the relay's 413, or no answer at all", async () => {
  const blob = new Blob([screenshot(10)])
  const answer = (response: Response): AttachmentFetch => async () => response
  assert.deepEqual(await uploadAttachment(blob, "a.png", BASE, answer(Response.json({ error: "unsupported file type" }, { status: 400 }))), { error: "unsupported file type" })
  assert.deepEqual(await uploadAttachment(blob, "a.png", BASE, answer(tooLarge())), { error: UPLOAD_TOO_LARGE })
  assert.deepEqual(await uploadAttachment(blob, "a.png", BASE, answer(new Response("<html>bad gateway</html>", { status: 502 }))), { error: uploadStatusReason(502) })
  assert.deepEqual(await uploadAttachment(blob, "a.png", BASE, async () => { throw new TypeError("Load failed") }), { error: UPLOAD_UNREACHABLE })
})

test("a server with no piece route takes the file whole, as it did before pieces", async () => {
  const routes: string[] = []
  const bytes = screenshot(ATTACHMENT_PIECE_BYTES * 2)
  let stored: Buffer | undefined
  const send: AttachmentFetch = async (url, init) => {
    const route = url.slice(BASE.length)
    routes.push(route)
    if (route !== "/attach") return new Response("404 Not Found", { status: 404 })
    const body = JSON.parse(init.body as string) as { name: string; data: string }
    stored = Buffer.from(body.data, "base64")
    return Response.json({ path: `/state/attachments/1/${body.name}` })
  }
  assert.deepEqual(await uploadAttachment(new Blob([bytes]), "IMG_7630.PNG", BASE, send), { path: "/state/attachments/1/IMG_7630.PNG" })
  assert.equal(routes.filter((route) => route === "/attach").length, 1)
  assert.ok(!routes.includes("/attach/commit"))
  assert.ok(stored?.equals(Buffer.from(bytes)))
})

test("a piece that gets no answer is sent once more, and a second silence fails the upload", async () => {
  const board = relayedBoard()
  const dropped = new Map<number, number>()
  const flaky = (drops: number): AttachmentFetch => async (url, init) => {
    const { part } = await bodyOf(url, init)
    if (part === 1 && (dropped.get(part) ?? 0) < drops) {
      dropped.set(part, (dropped.get(part) ?? 0) + 1)
      throw new TypeError("Load failed")
    }
    return board.send(url, init)
  }
  const bytes = screenshot(ATTACHMENT_PIECE_BYTES * 3)
  assert.deepEqual(await uploadAttachment(new Blob([bytes]), "IMG_7631.PNG", BASE, flaky(1)), { path: "/state/attachments/2/IMG_7631.PNG" })
  assert.ok(board.joined()!.equals(Buffer.from(bytes)))
  dropped.clear()
  assert.deepEqual(await uploadAttachment(new Blob([bytes]), "IMG_7632.PNG", BASE, flaky(2)), { error: UPLOAD_UNREACHABLE })
})

test("a piece the board refuses stops the upload, with no commit sent", async () => {
  const routes: string[] = []
  const send: AttachmentFetch = async (url) => {
    routes.push(url.slice(BASE.length))
    return Response.json({ error: "bad payload" }, { status: 400 })
  }
  const result = await uploadAttachment(new Blob([screenshot(ATTACHMENT_PIECE_BYTES * 5)]), "a.png", BASE, send)
  assert.deepEqual(result, { error: "bad payload" })
  assert.ok(!routes.includes("/attach/commit"))
  assert.ok(routes.length <= 3, `${routes.length} pieces went up after the first refusal`)
})

test("a board that takes bytes is sent the file as itself: a third less on the wire than base64, joined byte for byte", async () => {
  const bytes = screenshot(2_400_000)
  const asJson = relayedBoard()
  await uploadAttachment(new Blob([bytes]), "IMG_7630.PNG", BASE, asJson.send)
  const board = relayedBoard()
  assert.deepEqual(await uploadAttachment(new Blob([bytes]), "IMG_7630.PNG", BASE, board.send, true), { path: "/state/attachments/2/IMG_7630.PNG" })
  const parts = Math.ceil(bytes.length / ATTACHMENT_PIECE_BYTES)
  assert.deepEqual(board.routes, [...Array(parts).fill("/attach/piece"), "/attach/commit"])
  assert.ok(board.joined()!.equals(Buffer.from(bytes)))
  assert.ok(board.largest.body <= ATTACHMENT_PIECE_BYTES)
  // The commit is the only JSON left: a few dozen bytes past the file itself.
  assert.ok(board.sent.bytes < bytes.length + 200, `${board.sent.bytes} bytes sent for a ${bytes.length}-byte file`)
  assert.ok(asJson.sent.bytes > bytes.length * 1.33, `${asJson.sent.bytes} bytes as base64`)

  const small = relayedBoard()
  assert.deepEqual(await uploadAttachment(new Blob([screenshot(1000)]), "My shot #1.png", BASE, small.send, true), { path: "/state/attachments/1/My shot #1.png" })
  assert.deepEqual(small.routes, ["/attach"])
  assert.equal(small.sent.bytes, 1000)
})

test("a board that refuses bytes as unreadable JSON is sent the file again as JSON", async () => {
  // A launcher from before binary bodies parses every upload as JSON (server attachment-intake.ts).
  const board = relayedBoard()
  const olderLauncher: AttachmentFetch = async (url, init) =>
    typeof init.body === "string" ? board.send(url, init) : Response.json({ error: "invalid json" }, { status: 400 })
  const bytes = screenshot(ATTACHMENT_PIECE_BYTES * 2 + 5)
  assert.deepEqual(await uploadAttachment(new Blob([bytes]), "IMG_7633.PNG", BASE, olderLauncher, true), { path: "/state/attachments/2/IMG_7633.PNG" })
  assert.ok(board.joined()!.equals(Buffer.from(bytes)))
  assert.deepEqual(await uploadAttachment(new Blob([screenshot(10)]), "a.png", BASE, olderLauncher, true), { path: "/state/attachments/1/a.png" })
})

test("a small file whose bytes are JSON, read as an envelope by a board from before bytes, is sent again as JSON", async () => {
  // The older board parses `{"theme":"dark"}`, finds no name in it, and refuses the TYPE.
  const sent: string[] = []
  const olderBoard: AttachmentFetch = async (url, init) => {
    const body = typeof init.body === "string" ? init.body : await init.body.text()
    sent.push(typeof init.body === "string" ? "json" : "bytes")
    const { name, data } = JSON.parse(body) as { name?: string; data?: string }
    if (!name || data === undefined) return Response.json({ error: "unsupported file type" }, { status: 400 })
    return Response.json({ path: `/state/attachments/1/${name}`, text: Buffer.from(data, "base64").toString() })
  }
  const settings = new Blob(['{"theme":"dark"}'])
  assert.deepEqual(await uploadAttachment(settings, "settings.json", BASE, olderBoard, true), { path: "/state/attachments/1/settings.json" })
  assert.deepEqual(sent, ["bytes", "json"])
})

test("bytes go only to a launcher that says it takes them, or to a board with no launcher in front", () => {
  assert.equal(takesBinaryUploads({ attachBinary: true }), true)
  assert.equal(takesBinaryUploads(null), true, "no launcher: the page's own board answers")
  assert.equal(takesBinaryUploads({}), false, "a launcher from before")
  assert.equal(takesBinaryUploads(undefined), false, "no answer yet")
})
