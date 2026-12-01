import type { IncomingMessage, ServerResponse } from "node:http"
import type { Duplex } from "node:stream"

// A throw out of a raw `node:http` listener is an uncaught exception, and a Frizz server process exits
// on one (dev-child.ts), so ONE malformed request ended the board for everyone on it. `GET /project/%E0`
// did on 2026-11-30, from any page that could make the browser load that URL: `decodeURIComponent` threw
// in unknownProjectPage, outside every handler that catches. The launcher's own listener had been ended
// the same way by `GET //` before it learned to refuse what the URL parser cannot read. Every raw
// listener a browser reaches goes through one of these two instead, so a throw answers that request and
// the process keeps serving (raw-listener.guard.test.ts fails on one that does not).

/** A raw HTTP listener whose throw answers its own request with a 500, never the whole process. */
export function answerThrows(listener: (req: IncomingMessage, res: ServerResponse) => void): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    try {
      listener(req, res)
    } catch (error) {
      console.error(`frizz: a request listener threw on ${req.method ?? "?"} ${(req.url ?? "").slice(0, 200)}: ${error instanceof Error ? error.message : String(error)}`)
      if (res.headersSent) {
        res.destroy()
        return
      }
      res.writeHead(500, { "content-type": "text/plain; charset=UTF-8", "cache-control": "no-store" })
      res.end("Internal Server Error")
    }
  }
}

/** The same for an `upgrade` listener: a throw drops that one socket. */
export function dropOnThrow(listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): (req: IncomingMessage, socket: Duplex, head: Buffer) => void {
  return (req, socket, head) => {
    try {
      listener(req, socket, head)
    } catch (error) {
      console.error(`frizz: an upgrade listener threw on ${(req.url ?? "").slice(0, 200)}: ${error instanceof Error ? error.message : String(error)}`)
      socket.destroy()
    }
  }
}
