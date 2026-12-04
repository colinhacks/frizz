import { test } from "node:test"
import assert from "node:assert/strict"
import type { SocketServerMsg, TranscriptMessage } from "@frizz/shared"
import { transcriptMessageDigest } from "@frizz/shared"

// A RETURN TO THE APP, ON THE PAGE'S SOCKET (socket.ts): a subscription names the transcript window the
// page already holds, so the server sends only what it lacks; and a socket that went quiet while the page
// slept is asked whether it is alive before it is thrown away. The server's halves are pinned in
// packages/server/src/app-socket.test.ts ("held:", "ping:").

type Listener = (event: unknown) => void

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []
  readonly sent: string[] = []
  readyState = FakeWebSocket.CONNECTING
  onopen: Listener | null = null
  onmessage: Listener | null = null
  onerror: Listener | null = null
  onclose: Listener | null = null
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this)
  }
  open(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.({})
  }
  message(message: SocketServerMsg): void {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
  send(data: string): void {
    this.sent.push(String(data))
  }
  close(): void {
    this.readyState = FakeWebSocket.CLOSED
  }
}

const msg = (text: string, over: Partial<TranscriptMessage> = {}): TranscriptMessage =>
  ({ role: "assistant", text, tools: [], parts: [], sourceId: `src-${text}`, ...over }) as TranscriptMessage
const digest = (m: TranscriptMessage) => transcriptMessageDigest(JSON.stringify(m))

test("a return to the app names the transcript held and asks a quiet socket before replacing it", async () => {
  const globals = new Map<PropertyKey, PropertyDescriptor | undefined>()
  const install = (key: PropertyKey, value: unknown) => {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const windowListeners = new Map<string, Listener[]>()
  const on = (type: string, listener: Listener) => windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener])
  const fire = (type: string) => windowListeners.get(type)?.forEach((listener) => listener({}))
  const timeouts: { id: number; delay: number; run: () => void; cleared: boolean }[] = []
  let nextTimer = 0
  const realNow = Date.now
  let now = 1_800_000_000_000
  Date.now = () => now
  install("fetch", () => new Promise(() => {})) // the board read never lands; nothing here needs it
  install("WebSocket", FakeWebSocket)
  install("location", { origin: "http://127.0.0.1:54917", pathname: "/", reload: () => {} })
  install("window", { addEventListener: on, removeEventListener: () => {}, focus: () => {} })
  install("document", { readyState: "complete", hidden: false, addEventListener: () => {}, removeEventListener: () => {} })
  install("sessionStorage", { getItem: () => null, setItem: () => {} })
  install("setTimeout", ((fn: () => void, delay = 0) => {
    timeouts.push({ id: ++nextTimer, delay, run: fn, cleared: false })
    return nextTimer
  }) as unknown as typeof setTimeout)
  install("clearTimeout", ((id: number) => {
    const t = timeouts.find((candidate) => candidate.id === Number(id))
    if (t) t.cleared = true
  }) as unknown as typeof clearTimeout)
  install("setInterval", (() => ++nextTimer) as unknown as typeof setInterval)
  install("clearInterval", (() => {}) as unknown as typeof clearInterval)
  const runDue = (delay: number) => {
    for (const t of timeouts.filter((candidate) => !candidate.cleared && candidate.delay === delay)) {
      t.cleared = true
      t.run()
    }
  }

  const cache = new Map<string, unknown>()
  const queryClient = {
    getQueryData: (key: readonly unknown[]) => cache.get(JSON.stringify(key)),
    setQueryData(key: readonly unknown[], update: unknown) {
      const k = JSON.stringify(key)
      cache.set(k, typeof update === "function" ? (update as (v: unknown) => unknown)(cache.get(k)) : update)
    },
    invalidateQueries: async () => {},
  }
  const sentBy = (sock: FakeWebSocket, t: string) => sock.sent.map((raw) => JSON.parse(raw)).filter((m) => m.t === t)

  try {
    const { store } = await import("../store.ts")
    store.connection = "connecting"
    store.socketTranscripts = false
    store.socketTranscriptFallbacks = {}
    const socket = await import(`./socket.ts?resume-${realNow()}`)
    socket.connectSync(queryClient as never)

    // The thread was read over HTTP as it opened: three messages, and the page's own optimistic bubble.
    const read = [msg("one"), msg("two"), msg("three")]
    cache.set(JSON.stringify(["transcript", "t"]), { messages: [...read, { ...msg("sending…"), queued: true }] })

    // A server from before `held` is sent a plain subscription: it would close the socket on the field.
    const old = FakeWebSocket.instances[0]!
    old.open()
    old.message({ t: "hello", bootId: "boot-test", seq: 1 })
    socket.subscribeTranscript("t")
    assert.deepEqual(sentBy(old, "sub"), [{ t: "sub", topic: "transcript", slug: "t" }])

    // One that takes it is told the window held, digest for digest, less the bubble the server never sent.
    old.onclose?.({})
    runDue(1_000)
    const sock = FakeWebSocket.instances[1]!
    sock.open()
    sock.message({ t: "hello", bootId: "boot-test", seq: 1, transcriptHeld: true, ping: true })
    assert.deepEqual(sentBy(sock, "sub"), [{ t: "sub", topic: "transcript", slug: "t", held: read.map(digest) }])

    // Its answer is a tail against exactly that window: the thread moved on by one while the page slept.
    sock.message({ t: "transcript-tail", slug: "t", from: 3, drop: 1, keep: 2, messages: [msg("four")] })
    const messages = (cache.get(JSON.stringify(["transcript", "t"])) as { messages: TranscriptMessage[] }).messages
    assert.deepEqual(messages.filter((m) => !(m as { queued?: boolean }).queued).map((m) => m.text), ["two", "three", "four"])

    // Back after a minute away with the socket still open: it is asked, it answers, and it is kept.
    now += 60_000
    fire("focus")
    assert.equal(sentBy(sock, "ping").length, 1, "a quiet socket is asked before anything else")
    assert.equal(FakeWebSocket.instances.length, 2)
    now += 300
    sock.message({ t: "hb" })
    runDue(2_500)
    assert.equal(FakeWebSocket.instances.length, 2, "a socket that answered is not replaced")
    assert.equal(sock.readyState, FakeWebSocket.OPEN)

    // Away again, and this time nothing answers: only then is the socket replaced, at once.
    now += 60_000
    fire("focus")
    fire("focus")
    assert.equal(sentBy(sock, "ping").length, 2, "one ask per silence, however many wake signals")
    now += 2_500
    runDue(2_500)
    assert.equal(sock.readyState, FakeWebSocket.CLOSED)
    runDue(0)
    assert.equal(FakeWebSocket.instances.length, 3, "a socket that did not answer is replaced")

    // Control: a server that never said `ping` gets the old behavior, a new socket on the first wake.
    const next = FakeWebSocket.instances[2]!
    next.open()
    next.message({ t: "hello", bootId: "boot-test", seq: 1 })
    now += 60_000
    fire("focus")
    assert.equal(sentBy(next, "ping").length, 0)
    assert.equal(next.readyState, FakeWebSocket.CLOSED)
  } finally {
    Date.now = realNow
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete (globalThis as Record<PropertyKey, unknown>)[key]
    }
  }
})
