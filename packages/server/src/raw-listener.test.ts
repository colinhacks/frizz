import assert from "node:assert/strict"
import { createServer, request } from "node:http"
import { connect } from "node:net"
import { test } from "node:test"
import { answerThrows, dropOnThrow } from "./raw-listener.ts"

function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path }, (res) => {
      let body = ""
      res.on("data", (chunk) => { body += chunk })
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on("error", reject)
    req.end()
  })
}

test("a listener that throws answers that request with a 500, and the server keeps serving", async (t) => {
  const errors: string[] = []
  t.mock.method(console, "error", (line: string) => { errors.push(line) })
  const server = createServer(answerThrows((req, res) => {
    // What ended the board: a decode the request's own path made throw.
    if (req.url?.startsWith("/project/")) decodeURIComponent(req.url.slice("/project/".length))
    res.end("ok")
  }))
  server.on("upgrade", dropOnThrow(() => { throw new Error("upgrade threw") }))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const port = (server.address() as { port: number }).port

  assert.deepEqual(await get(port, "/project/%E0"), { status: 500, body: "Internal Server Error" })
  assert.deepEqual(await get(port, "/project/nub"), { status: 200, body: "ok" })
  assert.match(errors[0] ?? "", /GET \/project\/%E0: URI malformed/u)

  // An upgrade that throws drops that one socket, and the server still answers.
  const closed = await new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1", () => socket.write("GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"))
    socket.on("close", () => resolve(true))
    socket.on("error", () => undefined)
  })
  assert.equal(closed, true)
  assert.deepEqual(await get(port, "/"), { status: 200, body: "ok" })
})
