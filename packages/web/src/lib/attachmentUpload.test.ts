import { test } from "node:test"
import assert from "node:assert/strict"
import { ATTACHMENT_PIECE_BYTES, RELAY_MAX_VISITOR_BODY } from "@frizz/shared"
import { UPLOAD_TOO_LARGE, UPLOAD_UNREACHABLE, uploadAttachment, uploadStatusReason, type AttachmentFetch } from "./attachmentUpload.ts"

// The frizz.sh relay's cap on a request body, the value the relay itself enforces, and its answer.
const RELAY_CAP = RELAY_MAX_VISITOR_BODY
const tooLarge = () => new Response("That request is larger than a Frizz board accepts.", { status: 413 })

/** A board behind the relay: keeps what each route is sent, and joins pieces the way attachment-intake.ts does. */
function relayedBoard() {
  const routes: string[] = []
  const largest = { body: 0 }
  const pieces = new Map<string, Map<number, Buffer>>()
  let inFlight = 0
  let mostInFlight = 0
  const send: AttachmentFetch = async (url, init) => {
    const route = url.slice("https://ada.frizz.sh/_frizz/p".length)
    routes.push(route)
    largest.body = Math.max(largest.body, Buffer.byteLength(init.body))
    if (Buffer.byteLength(init.body) > RELAY_CAP) return tooLarge()
    inFlight++
    mostInFlight = Math.max(mostInFlight, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 5))
    inFlight--
    const body = JSON.parse(init.body) as { name?: string; data?: string; upload?: string; part?: number; parts?: number }
    if (route === "/attach") return Response.json({ path: `/state/attachments/1/${body.name}`, bytes: Buffer.from(body.data!, "base64").length })
    if (route === "/attach/piece") {
      const held = pieces.get(body.upload!) ?? new Map<number, Buffer>()
      held.set(body.part!, Buffer.from(body.data!, "base64"))
      pieces.set(body.upload!, held)
      return Response.json({ piece: body.part })
    }
    const held = pieces.get(body.upload!)
    if (!held || held.size !== body.parts) return Response.json({ error: "missing piece" }, { status: 400 })
    joined = Buffer.concat([...held.keys()].sort((a, b) => a - b).map((part) => held.get(part)!))
    return Response.json({ path: `/state/attachments/2/${body.name}` })
  }
  let joined: Buffer | undefined
  return { send, routes, largest, joined: () => joined, mostInFlight: () => mostInFlight }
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
    const body = JSON.parse(init.body) as { name: string; data: string }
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
    const { part } = JSON.parse(init.body) as { part?: number }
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
