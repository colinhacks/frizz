import { type ClaimIdentity, exportClaimPublicKey, postQuantumFingerprint, toBase64Url } from "@frizz/shared/claim";
import { parseFrame, parseRelayReplacedReason, parseRelayReplacer, RELAY_KEEPALIVE_PING, RELAY_REPLACED_BY_PARAM, relayHandshakeInput, relayHybridHandshakeInput, serializeFrame, type RelayDownFrame, type RelayHandshake, type RelayUpFrame } from "@frizz/shared/relay-protocol";
import { serveRelayRequest, serveRelayWebSocket, type NestedSession, type RelayedRequest } from "./relay-agent.ts";
import { processDials, type RelayDials, type Replacer } from "./relay-dials.ts";

/**
 * The board's connection to the relay: dial out, prove who we are, then serve whatever arrives.
 *
 * The board is the one that reaches out. That single fact is what removes the inbound port, the tunnel
 * binary and the per-user DNS record all at once — and it is why a laptop behind any NAT works with no
 * configuration at all.
 *
 * RECONNECTION IS THE FEATURE, not an afterthought. A laptop sleeps, changes network and loses Wi-Fi
 * constantly; a relay connection that does not come back by itself would mean a board that is
 * permanently unreachable after the first suspend, with nothing on screen to say so.
 */

export interface RelayConnectionOptions {
  /** The claimed name, e.g. `ada`. */
  name: string;
  /** The identity that claimed it. The handshake proves ownership with the same keys, both of them when it has its ML-DSA half. */
  identity: ClaimIdentity;
  /** The relay's origin, e.g. `https://frizz.sh`. */
  relayOrigin: string;
  /** The supervisor's relay listener on loopback, e.g. `http://127.0.0.1:53124`: see relayListener. */
  boardOrigin: string;
  /** The hostname visitors use, e.g. `https://ada.frizz.sh`. */
  publicOrigin: string;
  /** Injected so a test can drive this without a real relay. */
  socketFactory?: (url: string) => RelaySocket;
  /**
   * `displaced` is the relay closing this board's socket for a reason the operator should hear about once:
   * the name now belongs to another key, or another connection with this key took it over. `superseded` is
   * this process's own newer connection having taken an older one's place: routine, and for the log.
   */
  onStatus?: (status: RelayStatus, detail?: string) => void;
  /**
   * Asked before a 4003 ("this name now belongs to another key") ends the connection for good: does the
   * registrar still hold the name for this machine's key? It owns that answer, and the relay's copy of it
   * can be out of date. True reconnects; false, or a throw, stops as before. Without it, a 4003 stops.
   * `signal` aborts when the check runs past RELAY_OWNERSHIP_CHECK_TIMEOUT_MS.
   */
  stillOwned?: (signal: AbortSignal) => Promise<boolean>;
  /** The connections this process opened, which tell its own reconnect from another holder of its key. */
  dials?: RelayDials;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Bounded so a test does not wait out real backoff. */
  backoff?: (attempt: number) => number;
}

export type RelayStatus = "connected" | "disconnected" | "retrying" | "displaced" | "superseded";

/** The bits of a WebSocket this uses. Node's global and `ws` both satisfy it. */
export interface RelaySocket {
  send(data: string): void;
  close(): void;
  /** Bytes queued and not yet sent. Every WebSocket in the platform has it; a test's fake may not. */
  readonly bufferedAmount?: number;
  /** `WebSocket.readyState`, which a test's fake may not have either. */
  readonly readyState?: number;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event?: { code?: number; reason?: unknown }) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
}

const b64url = (bytes: ArrayBuffer): string => {
  const view = new Uint8Array(bytes);
  let binary = "";
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/**
 * Exponential with a ceiling and jitter.
 *
 * The jitter matters more than the curve: when the relay restarts, every board on it is disconnected
 * in the same instant, and without jitter they would all return in the same instant too.
 */
/**
 * How long a connection must hold before it counts as a success worth resetting the backoff for.
 *
 * Shorter than the shortest useful session and far longer than an immediate rejection, so a relay that
 * accepts and hangs up is treated as the failure it is.
 */
export const SETTLED_MS = 10_000

export function defaultBackoff(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(30_000, 500 * 2 ** Math.min(attempt, 6));
  return Math.round(base / 2 + random() * (base / 2));
}

/**
 * How often the board pings the relay, and therefore how long a dead socket can masquerade as live.
 *
 * The relay answers with a runtime auto-response, so a beat does not wake the Durable Object and bills
 * no duration; Cloudflare's pricing page leaves open whether it counts as an incoming message (20 to one
 * request), which at this rate would be 216 a day per board. What the beat buys is TCP liveness in both
 * directions: a NAT hole that stays open, and a socket that died without a FIN (a slept laptop, a changed
 * network) detected within one beat and the pong deadline instead of lingering while visitors time out.
 *
 * WHY 20s AND NOT 45s (2026-11-16). Cloudflare cuts a hibernated board socket now and then, and the board
 * often hears nothing: the socket is simply dead until the next frame crosses it. A visitor whose request
 * woke the relay into such a socket waited for the board to notice, reconnect and be sent the request again
 * (packages/relay/src/board-socket.ts), and the relay gives a visitor 30s for an answer. At 45s, with a
 * whole beat to answer each ping, the board noticed after up to 90s (52s on the board where it was seen),
 * so the phone got "The board did not answer: the board did not answer in time". This beat and the pong
 * deadline bound it to 25s.
 */
export const RELAY_KEEPALIVE_INTERVAL_MS = 20_000;

/**
 * How long a ping may go unanswered before the socket is declared dead. The relay's auto-response comes
 * back in one round trip (about 100ms measured from a home connection), so five seconds is a dead socket
 * or a network too broken to serve a visitor anyway, never a slow answer.
 *
 * Measured from when the ping can have LEFT, not from when it was queued: it shares the socket with every
 * answer the board sends, so behind a few megabytes of a visitor's download on a slow uplink it waits its
 * turn for seconds. So the deadline starts over while the socket is still sending what was queued before it,
 * and anything at all arriving from the relay counts as the answer, since a busy relay is plainly there.
 */
export const RELAY_PONG_DEADLINE_MS = 5_000;

/**
 * How long a dial may go without opening, failing or closing before the board gives it up and dials again.
 *
 * A network that drops packets without a word, as one does while a VPN or Wi-Fi changes over, leaves the
 * handshake unanswered, and Node's own WebSocket waits 300s for it: five minutes off the board's name after the
 * network is back. A dial is normally answered within a second.
 */
export const RELAY_CONNECT_TIMEOUT_MS = 10_000;

/**
 * How much one relay connection may have open at once. Each entry holds a socket, memory and a timer
 * here, and a frame costs its sender nothing, so without a ceiling whoever writes frames can exhaust
 * the board. Well above a real page: a load's burst of reads, and a board socket plus its terminals.
 */
export const RELAY_MAX_OPEN_REQUESTS = 256;
/** How long a 4003's ownership check may take before the board reconnects anyway: see connectRelay. */
export const RELAY_OWNERSHIP_CHECK_TIMEOUT_MS = 30_000;
export const RELAY_MAX_OPEN_SOCKETS = 64;
/** How long a dial the relay named may stay unanswered before the replacement it may explain is reported anyway. */
export const RELAY_DIAL_VERDICT_TIMEOUT_MS = 30_000;

/** `WebSocket.readyState` once a Close frame has arrived or gone out, until the connection under it ends. */
const WEBSOCKET_CLOSING = 2;

/** What the operator is told when the relay closes this board's socket for a reason, and what only the log is. */
export const RELAY_NEWS = {
  nameLost: "the Frizz relay closed this board's connection because its name now belongs to another key",
  replacedByOther:
    "another connection signed with this machine's identity took the name over, and this Frizz did not open it. If no other Frizz runs with this identity, its key may have been copied",
  replacedByUnsure:
    "a newer connection signed with this machine's identity replaced an older one from this Frizz. That was most likely this Frizz reconnecting after sleep or a network drop, but the relay did not confirm it. If it repeats on a steady network and no other Frizz runs with this identity, its key may have been copied",
  replacedByOwn: "an older connection was closed because this Frizz's own newer one had replaced it",
} as const;

/**
 * The handshake, signed with every key the identity has. `sig` (Ed25519 alone) is what a relay from before
 * the post-quantum keys checks; `hybridSig` and `pqSig` are what a current one requires of a name whose
 * ML-DSA key is bound (packages/shared/src/relay-protocol.ts). The ML-DSA public key is not sent: the relay
 * reads the bound one, which keeps the handshake, which rides in the connect URL, near 6 KB.
 */
export async function signRelayHandshake(name: string, identity: ClaimIdentity, issuedAt: number): Promise<RelayHandshake> {
  const pubkey = await exportClaimPublicKey(identity.publicKey);
  const signature = await crypto.subtle.sign(
    { name: "Ed25519" },
    identity.privateKey,
    relayHandshakeInput(name, pubkey, issuedAt) as BufferSource,
  );
  const handshake: RelayHandshake = { v: 1, name, pubkey, issuedAt, sig: b64url(signature) };
  if (!identity.pq) return handshake;
  const hybrid = relayHybridHandshakeInput(name, pubkey, await postQuantumFingerprint(identity.pq.publicKey), issuedAt);
  const [hybridSig, pqSig] = await Promise.all([
    crypto.subtle.sign({ name: "Ed25519" }, identity.privateKey, hybrid),
    identity.pq.sign(hybrid),
  ]);
  return { ...handshake, hybridSig: b64url(hybridSig), pqSig: toBase64Url(pqSig) };
}

export interface RelayConnection {
  stop(): void;
  readonly connected: boolean;
  /** The name belongs to another key, so nothing is dialing any more. `displaced` alone does not say this: a retry can follow it. */
  readonly gaveUp: boolean;
}

export function connectRelay(options: RelayConnectionOptions): RelayConnection {
  let parsedRelay: URL;
  try {
    parsedRelay = new URL(options.relayOrigin);
  } catch {
    throw new Error(`invalid relay origin: ${options.relayOrigin}`);
  }
  // Plain http only to this machine. A name under `.localhost` is loopback by reservation (RFC 6761),
  // which is how the relay e2e serves a board name (`ada.localhost`) from a local relay.
  const host = parsedRelay.hostname;
  const loopback = parsedRelay.protocol === "http:" && (["127.0.0.1", "[::1]", "localhost"].includes(host) || host.endsWith(".localhost"));
  if (
    (parsedRelay.protocol !== "https:" && !loopback) ||
    parsedRelay.username ||
    parsedRelay.password ||
    (parsedRelay.pathname !== "/" && parsedRelay.pathname !== "") ||
    parsedRelay.search ||
    parsedRelay.hash
  ) {
    throw new Error(`invalid relay origin: ${options.relayOrigin}`);
  }
  const wsBase = `${parsedRelay.protocol === "https:" ? "wss:" : "ws:"}//${parsedRelay.host}`;

  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const backoff = options.backoff ?? defaultBackoff;
  const dials = options.dials ?? processDials;
  const makeSocket =
    options.socketFactory ?? ((url: string) => new WebSocket(url) as unknown as RelaySocket);

  let socket: RelaySocket | null = null;
  /** Local terminals, one per visitor session the relay has opened. */
  const nested = new Map<string, NestedSession>();
  /** Relayed requests in flight, so a visitor who hung up stops being served. */
  const requests = new Map<string, RelayedRequest>();
  let attempt = 0;
  let stopped = false;
  let gaveUp = false;
  let retryHandle: unknown;
  let keepaliveHandle: unknown;
  /** Resets the backoff once a connection has held for SETTLED_MS. One socket at a time, so one timer. */
  let settled: unknown;
  /** The deadline for the ping in flight. See RELAY_PONG_DEADLINE_MS. */
  let pongHandle: unknown;
  let awaitingPong = false;
  /** The deadline for the dial in flight. See RELAY_CONNECT_TIMEOUT_MS. */
  let connectHandle: unknown;
  /** Every byte handed to the socket to send, so the pong deadline can tell what has gone out. */
  let queuedBytes = 0;

  const clearPongDeadline = () => {
    if (pongHandle !== undefined) {
      clearTimer(pongHandle);
      pongHandle = undefined;
    }
  };

  const clearConnectDeadline = () => {
    if (connectHandle !== undefined) {
      clearTimer(connectHandle);
      connectHandle = undefined;
    }
  };

  const clearKeepalive = () => {
    if (keepaliveHandle !== undefined) {
      clearTimer(keepaliveHandle);
      keepaliveHandle = undefined;
    }
    clearPongDeadline();
  };

  const cancelRequests = () => {
    // The relay can no longer deliver these responses — or has already dropped them — so the local
    // requests producing them must stop. Left running, an SSE feed streams into the void forever,
    // and after a reconnect its frames would ride the NEW socket with ids the relay no longer
    // knows, waking the Durable Object once per event to be ignored.
    for (const request of requests.values()) request.cancel();
    requests.clear();
  };

  const send = (frame: RelayUpFrame) => {
    try {
      if (!socket) return;
      const data = serializeFrame(frame);
      socket.send(data);
      queuedBytes += data.length;
    } catch {
      // The socket died between the request arriving and its answer. The relay fails the request on
      // its side when the connection drops, so there is nothing useful to do here.
    }
  };

  /** A nested socket's frames, watched for the last one: the entry goes when the local end does. */
  const sendNested = (frame: RelayUpFrame) => {
    if (frame.t === "ws-close" || (frame.t === "ws-ack" && !frame.ok)) nested.delete(frame.id);
    send(frame);
  };

  const serveFrame = (data: string, heardReplaced: (by: number | undefined) => void) => {
    const frame = parseFrame(data) as RelayDownFrame | null;
    if (!frame) return;
    if (frame.t === "ping") {
      send({ t: "pong", id: frame.id });
      return;
    }
    if (frame.t === "pong") {
      awaitingPong = false;
      clearPongDeadline();
      return;
    }
    if (frame.t === "replaced") {
      heardReplaced(parseRelayReplacer(frame.id).by);
      return;
    }
    if (frame.t === "req") {
      // A reused id would orphan the entry it replaced, and the ceiling would stop counting it.
      if (requests.has(frame.id)) return;
      if (requests.size >= RELAY_MAX_OPEN_REQUESTS) {
        send({ t: "res", id: frame.id, status: 503, headers: [], end: true });
        return;
      }
      const handle = serveRelayRequest(frame, {
        origin: options.boardOrigin,
        publicOrigin: options.publicOrigin,
        send,
        bufferedAmount: () => socket?.bufferedAmount ?? 0,
      });
      requests.set(frame.id, handle);
      void handle.done.then(() => {
        if (requests.get(frame.id) === handle) requests.delete(frame.id);
      });
      return;
    }
    if (frame.t === "req-cancel") {
      requests.get(frame.id)?.cancel();
      requests.delete(frame.id);
      return;
    }
    if (frame.t === "ws-open") {
      if (nested.has(frame.id)) return;
      if (nested.size >= RELAY_MAX_OPEN_SOCKETS) {
        send({ t: "ws-ack", id: frame.id, ok: false });
        return;
      }
      const session = serveRelayWebSocket(frame, {
        origin: options.boardOrigin,
        publicOrigin: options.publicOrigin,
        send: sendNested,
      });
      // A session that failed outright has already said so, and has nothing to keep.
      if (!session.failed) nested.set(frame.id, session);
      return;
    }
    if (frame.t === "ws-msg") {
      nested.get(frame.id)?.message(frame.data, frame.more);
      return;
    }
    if (frame.t === "ws-close") {
      nested.get(frame.id)?.close();
      nested.delete(frame.id);
    }
  };

  const scheduleRetry = (reason: string) => {
    if (stopped) return;
    // One retry at a time: a second dial would replace the first one's connection.
    if (retryHandle !== undefined) clearTimer(retryHandle);
    const delay = backoff(attempt++);
    options.onStatus?.("retrying", `${reason}; retrying in ${Math.round(delay / 1000)}s`);
    retryHandle = setTimer(() => void open(), delay);
  };

  const open = async (): Promise<void> => {
    if (stopped) return;
    // Armed before the signature, not after it: with the process's thread pool frozen (the server's
    // thread-pool.ts) the signature never settles, and the board stopped dialing without a word in the log.
    let abandoned = false;
    let expired = () => {
      abandoned = true;
      scheduleRetry(`the relay handshake was not signed within ${RELAY_CONNECT_TIMEOUT_MS / 1000}s`);
    };
    clearConnectDeadline();
    connectHandle = setTimer(() => {
      connectHandle = undefined;
      if (!stopped) expired();
    }, RELAY_CONNECT_TIMEOUT_MS);
    let handshake: RelayHandshake;
    try {
      handshake = await signRelayHandshake(options.name, options.identity, now());
    } catch (error) {
      if (stopped || abandoned) return;
      clearConnectDeadline();
      scheduleRetry(`could not sign the relay handshake: ${error instanceof Error ? error.message : error}`);
      return;
    }
    // `stop()` may have run while the async Ed25519 sign was in flight; never open an orphaned socket.
    // Nor for a signature that came after its deadline, whose retry is already scheduled.
    if (stopped || abandoned) return;
    // The handshake rides in the URL so the relay can judge it before upgrading — an unproven socket
    // then never occupies the name's Durable Object at all.
    const encoded = b64url(new TextEncoder().encode(JSON.stringify(handshake)).buffer as ArrayBuffer);
    const url = `${wsBase}/_relay/connect?h=${encoded}&${RELAY_REPLACED_BY_PARAM}=1`;

    const dial = dials.begin(`${wsBase} ${options.name} ${handshake.pubkey}`, handshake.issuedAt);
    const next = makeSocket(url);
    socket = next;

    /**
     * The relay's Close frame was here before this board redialed, so whatever replaced this socket was not that
     * redial. The frame's reason comes only with the close event, once the connection has ended.
     */
    let closedBeforeRedial = false;
    /**
     * The TCP under this socket is dead even though nobody sent a FIN. Treat it as dropped now rather
     * than serving nobody while every visitor times out.
     */
    const dead = (reason?: string) => {
      // Closing already, and not by this end.
      closedBeforeRedial = next.readyState === WEBSOCKET_CLOSING;
      dropped(undefined, reason);
      try {
        next.close();
      } catch {
        // Already gone.
      }
    };
    /**
     * The ping's deadline, started over while the `ahead` bytes queued before it (the ping's own included)
     * are still going out and some went out since. Answers keep being queued BEHIND the ping meanwhile, so
     * what went out is worked out from what was queued, not read off the buffer.
     */
    const armPongDeadline = (ahead: number) => {
      const buffered = next.bufferedAmount ?? 0;
      const mark = queuedBytes;
      pongHandle = setTimer(() => {
        pongHandle = undefined;
        if (stopped || socket !== next || !awaitingPong) return;
        const sent = buffered + (queuedBytes - mark) - (next.bufferedAmount ?? 0);
        if (ahead > 0 && sent > 0) {
          armPongDeadline(Math.max(0, ahead - sent));
          return;
        }
        dead();
      }, RELAY_PONG_DEADLINE_MS);
    };
    const beat = () => {
      if (stopped || socket !== next) return;
      if (awaitingPong) {
        // Still sending what was queued ahead of the ping, and the deadline is watching that: no second
        // ping behind the first.
        if (pongHandle !== undefined && (next.bufferedAmount ?? 0) > 0) {
          keepaliveHandle = setTimer(beat, RELAY_KEEPALIVE_INTERVAL_MS);
          return;
        }
        // The pong deadline normally catches a silent socket first; this is the backstop for a deadline
        // that never fired.
        dead();
        return;
      }
      awaitingPong = true;
      try {
        // The CONSTANT, not a locally built frame: the relay's auto-response matches these exact
        // bytes, which is what lets it answer without waking the Durable Object.
        next.send(RELAY_KEEPALIVE_PING);
        queuedBytes += RELAY_KEEPALIVE_PING.length;
      } catch {
        // The close event will follow and reconnect from there.
      }
      armPongDeadline(next.bufferedAmount ?? 0);
      keepaliveHandle = setTimer(beat, RELAY_KEEPALIVE_INTERVAL_MS);
    };

    expired = () => {
      if (socket !== next || dial.state === "opened") return;
      dead(`the Frizz relay did not answer within ${RELAY_CONNECT_TIMEOUT_MS / 1000}s`);
    };

    next.addEventListener("open", () => {
      dial.opened();
      // Given up on already: the timers below belong to the dial that took its place.
      if (stopped || socket !== next) return;
      clearConnectDeadline();
      // THE COUNTER RESETS ON A CONNECTION THAT LASTS, not on one that merely opens.
      //
      // Resetting here made the backoff unreachable whenever the relay accepted a socket and dropped
      // it immediately: every attempt "succeeded", so every retry waited backoff(0) — measured at ~2
      // reconnects per second, indefinitely, against our own edge. A board that cannot stay connected
      // must back off like one that cannot connect at all.
      awaitingPong = false;
      keepaliveHandle = setTimer(beat, RELAY_KEEPALIVE_INTERVAL_MS);
      if (settled !== undefined) clearTimer(settled);
      settled = setTimer(() => { attempt = 0; }, SETTLED_MS);
      options.onStatus?.("connected");
    });

    next.addEventListener("message", (event) => {
      if (stopped || socket !== next) return;
      // Anything from the relay answers the ping: see RELAY_PONG_DEADLINE_MS.
      if (awaitingPong) {
        awaitingPong = false;
        clearPongDeadline();
      }
      if (typeof event.data !== "string") return;
      // ONE BAD FRAME COSTS ONE FRAME. Whoever writes to this socket must not be able to end the
      // process serving every other visitor by sending something this code did not expect.
      try {
        serveFrame(event.data, heardReplaced);
      } catch {
        // Dropped: the relay times out whatever was waiting on it.
      }
    });

    /** The relay said why it closed this socket. It says so once, however many ways it arrives. */
    let reasonHeard = false;
    /** Say that another connection with this key took this socket's place, unless it was this process's own. */
    const heardReplaced = (by: number | undefined) => {
      if (reasonHeard) return;
      reasonHeard = true;
      let told = false;
      const tell = (who: Replacer) => {
        if (told) return;
        told = true;
        if (deadline !== undefined) clearTimer(deadline);
        if (who === "own") options.onStatus?.("superseded", RELAY_NEWS.replacedByOwn);
        else options.onStatus?.("displaced", who === "other" ? RELAY_NEWS.replacedByOther : RELAY_NEWS.replacedByUnsure);
      };
      // Armed only for a verdict that has to wait, and it reports rather than letting the news drop.
      let deadline: unknown;
      if (by === undefined && closedBeforeRedial) return tell("other");
      dials.whoReplaced(dial, by, tell);
      if (!told) deadline = setTimer(() => tell("unsure"), RELAY_DIAL_VERDICT_TIMEOUT_MS);
    };

    /**
     * A 4003 stops the board for good, unless the registrar still holds the name for this key.
     *
     * The relay reads who owns a name from a copy that can lag the registrar, and it closes the board when
     * that copy names a key other than the one the board proved. On 2026-12-08 the first launch that
     * bound a machine's ML-DSA key was closed with 4003 twenty seconds after connecting, and the phone
     * could not reach the board until the launcher was restarted, by hand, 13 minutes later (the relay's
     * side of it: Board.fetch in packages/relay/src/worker.ts). A renewal is the registrar's own answer:
     * refused means another key really holds the name, and the board stops. A registrar that cannot answer
     * refuses nothing, so the board reconnects. Reconnecting cannot let anything in that the relay would
     * not: it checks every handshake itself.
     */
    const giveUpUnlessStillOwned = () => {
      if (retryHandle !== undefined) {
        clearTimer(retryHandle);
        retryHandle = undefined;
      }
      const stop = () => {
        stopped = true;
        gaveUp = true;
        options.onStatus?.("displaced", RELAY_NEWS.nameLost);
        try {
          socket?.close();
        } catch {
          // Already gone.
        }
        socket = null;
      };
      if (!options.stillOwned) return stop();
      // A check that never answers must not hold the board offline with no retry scheduled: past the
      // deadline it counts as a registrar that could not answer, which reconnects.
      // The deadline also aborts the check, so a renewal it gave up on is not left reading a body, nor
      // acting on an answer that arrives after the board has moved on.
      let decided = false;
      const abort = new AbortController();
      const decide = (owned: boolean, reason: string) => {
        if (decided) return;
        decided = true;
        clearTimer(deadline);
        if (stopped) return;
        if (!owned) return stop();
        // The board is dialing or back already, this 4003 having been heard late. Another dial would only
        // replace that connection; if the relay refuses it too, it hears a 4003 of its own.
        if (socket) return;
        scheduleRetry(reason);
      };
      const deadline = setTimer(() => {
        abort.abort();
        decide(true, "the relay said this name belongs to another key, and the Frizz registrar did not answer in time");
      }, RELAY_OWNERSHIP_CHECK_TIMEOUT_MS);
      // "Not refused" rather than "still holds": a registrar that could not answer counts as true too.
      void options.stillOwned(abort.signal).catch(() => false).then((owned) => {
        decide(owned, "the relay said this name belongs to another key, and the Frizz registrar did not refuse it to this machine's key");
      });
    };

    const dropped = (event?: { code?: number; reason?: unknown }, why = "the relay connection closed") => {
      // The relay names why it closed a board (packages/relay/src/worker.ts), and both reasons are news:
      // nothing else tells the operator their board stopped serving its name. They count on a socket this
      // board has given up on too, whose `error` or missed pong came before the close carrying the reason.
      const nameLost = event?.code === 4003;
      const replaced = nameLost ? null : parseRelayReplacedReason(event?.reason);
      if (replaced) heardReplaced(replaced.by);
      if (socket !== next) {
        if (nameLost && !reasonHeard) {
          reasonHeard = true;
          giveUpUnlessStillOwned();
        }
        return;
      }
      if (settled !== undefined) { clearTimer(settled); settled = undefined; }
      clearConnectDeadline();
      clearKeepalive();
      socket = null;
      // The relay is gone, so every terminal riding on it is too. Closing the local ends stops a
      // sign-in terminal from being held open by a session nothing can reach any more.
      for (const session of nested.values()) session.close();
      nested.clear();
      cancelRequests();
      options.onStatus?.("disconnected");
      if (nameLost) {
        reasonHeard = true;
        giveUpUnlessStillOwned();
        return;
      }
      scheduleRetry(why);
    };
    next.addEventListener("close", (event) => {
      dial.ended();
      dropped(event);
    });
    next.addEventListener("error", () => {
      dial.ended();
      dropped();
    });
  };

  void open();

  return {
    stop() {
      stopped = true;
      if (retryHandle !== undefined) clearTimer(retryHandle);
      // The close a stopped socket reports is no longer this connection's, so it clears nothing.
      if (settled !== undefined) { clearTimer(settled); settled = undefined; }
      clearConnectDeadline();
      clearKeepalive();
      try {
        socket?.close();
      } catch {
        // Already gone.
      }
      for (const session of nested.values()) session.close();
      nested.clear();
      cancelRequests();
      socket = null;
    },
    get gaveUp() {
      return gaveUp;
    },
    get connected() {
      return socket !== null;
    },
  };
}
