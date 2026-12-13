import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { findOnPath } from "@frizz/server/find-on-path";
import { frizzPaths } from "@frizz/server/frizz-paths";
import { claimNameIsValid, exportClaimPublicKey, isAnonymousClaimName, normalizeClaimName, pickAnonymousClaimName } from "@frizz/shared/claim";
import { type RelayAccess } from "@frizz/shared/relay-protocol";
import { loadOrCreateClaimIdentity } from "./identity.ts";
import { frizzGithubSignIn, type GithubAuthorizer } from "./github-claim-identity.ts";
import { CLAIM_ZONE, ClaimError, claimName } from "./registrar-client.ts";
import { connectRelay, defaultBackoff, SETTLED_MS } from "./relay-connection.ts";

/**
 * `frizz up` — one command for "start the server and reach it from anywhere".
 *
 * Before this, reaching a board from a phone meant two terminals and three flags: a launch with
 * `--public-origin https://…`, a separate `cloudflared tunnel … run …` in another window, and
 * remembering that closing either one silently breaks the phone. Nothing about that is discoverable,
 * and getting it wrong produces either "Forbidden" or a Cloudflare error with no hint which half died.
 *
 * So the tunnel becomes a supervised CHILD of the board. One process to start, one to stop, and the two
 * halves cannot drift out of sync because they share a lifetime.
 *
 * Deliberately does NOT ask about the port. There is a default, and `FRIZZ_PORT` overrides it for the
 * few people who care — a prompt for it would be a question almost nobody has an answer to.
 *
 * Three ways to have a hostname, told apart by the shape of the answer:
 *
 *   (empty)            -> CLAIM a private unguessable name on frizz.sh — no account, no sign-in
 *   colinhacks         -> CLAIM `colinhacks.frizz.sh`, your own GitHub username, bound to that account
 *                         through Frizz's own GitHub sign-in (github-claim-identity.ts). Refused up front
 *                         while custom names are withdrawn (customNamesOffered).
 *   board.example.com  -> a tunnel you made yourself, which Frizz only runs
 *
 * The claimed path exists because creating a tunnel and its DNS record needs a zone-scoped Cloudflare
 * token, and that token can never live on a user's machine. The registrar holds it and hands back a
 * per-tunnel run token, which runs exactly one tunnel and can reach nothing else in the zone.
 */

export interface CloudConfig {
  /** The public hostname, e.g. `colin.frizz.sh`. Stored without a scheme; it is always https. */
  hostname: string;
  /**
   * The cloudflared tunnel name to run, for a tunnel the operator made themselves.
   *
   * Absent on a CLAIMED name, where the tunnel is remotely managed and runs from a token instead —
   * there is no local tunnel name to say, and no config file to point at.
   */
  tunnel?: string;
  /** Optional explicit cloudflared config path; defaults beside the others in ~/.cloudflared. */
  config?: string;
  /** The claimed label, e.g. `colin`. Its presence is what marks this as a registrar-issued name. */
  claim?: string;
  /**
   * How the name is served.
   *
   * `relay` — the board opens a socket to the relay and serves through it. No tunnel, no cloudflared,
   * nothing per-name in DNS. This is what a claim gets now.
   * `tunnel` — the older path, where the registrar provisioned a Cloudflare tunnel per name.
   *
   * `external` — the operator runs the transport (Tailscale Serve, a proxy, a tunnel started by hand)
   * and Frizz runs nothing: it only knows the origin, gates it, and prints links for it.
   *
   * Absent on an existing config means tunnel, so an upgrade does not silently change how a board that
   * already works is served.
   */
  serve?: "relay" | "tunnel" | "external";
  /** For an `external` config, which setup the R pane walked through — only a label for the readout. */
  provider?: "tailscale" | "other";
  /**
   * What a device signed in through the Frizz relay may do. Absent means full control, so a board claimed
   * before this was asked keeps working the way it always has. Only meaningful on a relay config: nothing
   * Frizz runs is in the path of any other setup, so a device on one always has full control.
   *
   * Here, and not in the board's settings, because a remote session can write those. Only the launcher's R
   * pane writes this file.
   */
  relayAccess?: RelayAccess;
}

/** A config Frizz serves by knowing the origin alone — nothing to start, nothing to renew. */
export function isExternalConfig(config: CloudConfig): boolean {
  return config.serve === "external";
}

/** The readout's name for how a board is reached, next to its public address. */
export function describeCloudConfig(config: CloudConfig): string {
  if (isClaimedConfig(config)) return "frizz.sh";
  if (isExternalConfig(config)) return config.provider === "tailscale" ? "Tailscale" : "your proxy";
  return "Cloudflare Tunnel";
}

/**
 * Is there a registrar to claim names from yet?
 *
 * Yes since 2026-08-24: the Worker is deployed at registrar.frizz.sh and the whole loop is verified
 * against real Cloudflare and real GitHub. Set this back to `false` to withdraw the offer — it is the
 * whole gate, and a bare name then refuses up front instead of failing at a connection error.
 *
 * Setting `FRIZZ_REGISTRAR` points the CLI at a different registrar, which is how a deployment gets
 * tested before it takes the default hostname.
 */
export const REGISTRAR_IS_LIVE = true;

/**
 * Are CUSTOM names (`colinhacks.frizz.sh`, bound to a GitHub account) offered?
 *
 * Yes, since 2026-11-12. A claim proves its GitHub account through Frizz's own GitHub sign-in
 * (github-claim-identity.ts), and the name is that account's own username. They were withdrawn from
 * 2026-10-08 until the registrar and relay were hardened and deployed (plans/frizz-sh-claim-review-2026-11-11.md),
 * and the maintainer ran `colinhacks.frizz.sh` on his own board in between.
 *
 * Setting it back to `false` withdraws them again without removing anything: the R pane stops listing
 * "Custom subdomain", the prompt stops mentioning it, and a word answer refuses before GitHub or the
 * registrar hears anything. A name already claimed keeps renewing either way, because a renewal is
 * signed by the keypair and never touches GitHub (resolveRunToken). Private names, and every
 * bring-your-own setup, are unaffected.
 *
 * `FRIZZ_CUSTOM_NAMES=0` withdraws them for one process and `FRIZZ_CUSTOM_NAMES=1` offers them, which is
 * how custom-names-paused.test.ts keeps the withdrawn path tested. Read through customNamesOffered,
 * never directly.
 */
export const CUSTOM_NAMES_OFFERED = true;

/** CUSTOM_NAMES_OFFERED, unless `FRIZZ_CUSTOM_NAMES` is exactly `0` or `1`. */
export function customNamesOffered(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.FRIZZ_CUSTOM_NAMES === "0") return false;
  return CUSTOM_NAMES_OFFERED || env.FRIZZ_CUSTOM_NAMES === "1";
}

/** Why a word answer is refused while custom names are withdrawn. */
export const CUSTOM_NAMES_PAUSED =
  "custom frizz.sh subdomains are paused for now — press enter for a random subdomain (no account needed), or answer with the hostname of a tunnel you run";

/** A claimed name runs a remotely-managed tunnel; a hand-made one runs by name from a config file. */
export function isClaimedConfig(config: CloudConfig): boolean {
  return typeof config.claim === "string" && config.claim.length > 0;
}

/**
 * Is this board served through the relay rather than a tunnel of its own?
 *
 * A config written before the relay existed has no `serve`. Until 2026-08-25 that meant "keep serving
 * it the way it already works" — but the relay's wildcard route now answers for EVERY name in the
 * zone at Cloudflare's edge, so a tunnel behind such a name is unreachable however faithfully it is
 * run. reconcileCloudConfig is what moves those configs over; this predicate only reads the file.
 */
export function isRelayConfig(config: CloudConfig): boolean {
  return isClaimedConfig(config) && config.serve === "relay";
}

/** The zone the registrar hands names out in (registrar-client.ts). Every hostname inside it is served by the relay. */
export { CLAIM_ZONE };

/**
 * The claim label a hostname inside the zone stands for: `colin.frizz.sh` → `colin`. Null for a
 * hostname outside the zone, the zone apex, or a deeper name the registrar never hands out.
 */
export function zoneClaimLabel(hostname: string): string | null {
  const suffix = `.${CLAIM_ZONE}`;
  if (!hostname.endsWith(suffix)) return null;
  const label = hostname.slice(0, -suffix.length);
  return label.length > 0 && !label.includes(".") ? label : null;
}

/**
 * Bring a saved config in line with how its name is actually served today.
 *
 * Nobody claims a name by hand: `frizz up` is the whole procedure. So when the saved config names a
 * host inside the zone but is not a relay claim — a tunnel written by hand before names could be
 * claimed at all, or a claim issued while the registrar still provisioned tunnels — this claims the
 * label now, through the same call a first launch makes, and hands back the relay config to save.
 * The board then serves through the relay on this very launch. Before this, the launcher ran the old
 * tunnel faithfully and the phone that scanned the QR read "No Frizz board has claimed this name."
 * (2026-08-25), with no step anywhere that would ever have claimed it.
 *
 * A hostname outside the zone is the operator's own tunnel and is never touched; a relay config is
 * returned as-is, and the caller renews its lease the usual way. Throws when the claim fails — a name
 * somebody else holds, or a registrar that cannot be reached on a first claim — because starting a
 * tunnel that nothing can reach is the failure this exists to end.
 *
 * While custom names are withdrawn (customNamesOffered), a saved custom label that still needs this
 * move refuses with a message saying so, rather than claiming again at launch. A relay
 * claim on a custom name is untouched: it returns above, and the caller renews it by keypair alone.
 */
export async function reconcileCloudConfig(
  config: CloudConfig,
  port: number,
  home = homedir(),
  onNotice?: (message: string) => void,
  origin?: string,
  github: GithubAuthorizer = frizzGithubSignIn(),
  onFreshClaim?: (hostname: string) => void,
): Promise<CloudConfig> {
  if (isRelayConfig(config)) return config;
  const label = config.claim ?? zoneClaimLabel(config.hostname);
  if (!label) return config;
  if (!isAnonymousClaimName(label) && !customNamesOffered()) {
    throw new Error(
      `${config.hostname} needs moving onto the Frizz relay, which means claiming it again, and custom frizz.sh subdomains are paused for now — press R to pick a random subdomain or another setup`,
    );
  }
  onNotice?.(
    isClaimedConfig(config)
      ? `${config.hostname} is served by the Frizz relay now; moving this board off its tunnel`
      : `${config.hostname} is inside ${CLAIM_ZONE}, where names are claimed, not tunneled; claiming ${label}`,
  );
  return establishCloudConfig(label, port, home, origin, github, onFreshClaim ? { onFreshClaim } : {});
}

/**
 * Where the saved setup lives: `cloud.json` under the data root frizz-paths.ts resolves, beside the
 * registry and `server.lock` — NOT a literal `~/.frizz`.
 *
 * It was the literal until 2026-09-23, and on a machine that had never had a `~/.frizz` (every fresh
 * macOS, Windows or XDG install since the roots split) the first remote-access setup CREATED one.
 * frizz-paths.ts reads that directory's existence as "legacy install" and routes every root there
 * from the next launch on, so the board came back with none of its projects — the same trap the claim
 * identity fell into and was pulled out of on 2026-08-28 (identity.ts). A machine that already has
 * `~/.frizz` resolves to the same file as before.
 */
export function cloudConfigPath(home = homedir()): string {
  return join(frizzPaths({ home }).data, "cloud.json");
}

export function readCloudConfig(home = homedir()): CloudConfig | null {
  try {
    return parseCloudConfig(JSON.parse(readFileSync(cloudConfigPath(home), "utf8")));
  } catch {
    return null;
  }
}

/** RFC 1123 hostname (at least two labels, no controls, userinfo, port, path, query, or fragment). */
export function isValidHostname(host: string): boolean {
  if (!host || host.length > 253 || !host.includes(".")) return false;
  return host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

/** Tunnel names cannot begin with `-` (cloudflared flag injection) or carry control characters. */
function isValidTunnelName(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  return name.length > 0 && name.length <= 256 && !name.startsWith("-") && !/[\u0000-\u001f\u007f-\u009f]/.test(name);
}

/**
 * A setup as `cloud.json` holds it, or null when the value is not one: what the file says, and what the
 * server's R menu asks the launcher to serve (remote-setup-client.ts), which is read the same way.
 */
export function parseCloudConfig(value: unknown): CloudConfig | null {
  if (typeof value !== "object" || value === null) return null;
  const parsed = value as Partial<CloudConfig>;
  if (typeof parsed.hostname !== "string" || !isValidHostname(parsed.hostname)) return null;
  const hostname = parsed.hostname.toLowerCase();
  // Exactly one of the two shapes must be present. A config naming NEITHER a tunnel nor a claim
  // describes a hostname nothing can serve, which is worse than having no config at all — the
  // launcher would arm the origin gate for an address with no tunnel behind it.
  const claimed = typeof parsed.claim === "string" && parsed.claim.length > 0;
  const named = typeof parsed.tunnel === "string" && parsed.tunnel.length > 0;
  const external = parsed.serve === "external";
  if (!claimed && !named && !external) return null;
  if (named && !isValidTunnelName(parsed.tunnel!)) return null;
  if (claimed && parsed.serve === "relay" && !process.env.FRIZZ_REGISTRAR) {
    if (hostname !== `${parsed.claim!.toLowerCase()}.${CLAIM_ZONE}`) return null;
  }
  return {
    hostname,
    ...(named ? { tunnel: parsed.tunnel } : {}),
    ...(claimed ? { claim: parsed.claim } : {}),
    ...(parsed.serve === "relay" || parsed.serve === "tunnel" || external ? { serve: parsed.serve } : {}),
    ...(external && (parsed.provider === "tailscale" || parsed.provider === "other") ? { provider: parsed.provider } : {}),
    ...(typeof parsed.config === "string" && parsed.config ? { config: parsed.config } : {}),
    // A value this build does not know is the narrower one.
    ...(parsed.relayAccess === undefined ? {} : { relayAccess: parsed.relayAccess === "full" ? "full" as const : "read-and-answer" as const }),
  };
}

/**
 * Where the per-tunnel run token is cached.
 *
 * SEPARATE FROM cloud.json, which is ordinary config and world-readable on machines that already have
 * one. This file is a credential, so it gets 0600 — and keeping the two apart means an existing
 * config file cannot silently become a secret when a user claims a name. It sits in the state root
 * beside the claim identity key, for the reason given on `cloudConfigPath`.
 */
export function tunnelTokenPath(home = homedir()): string {
  return join(frizzPaths({ home }).state, "tunnel-token");
}

export function readTunnelToken(home = homedir()): string | null {
  try {
    const token = readFileSync(tunnelTokenPath(home), "utf8").trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export function writeTunnelToken(token: string, home = homedir()): void {
  const path = tunnelTokenPath(home);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${token}\n`, { mode: 0o600 });
  try { chmodSync(path, 0o600); } catch { /* Windows */ }
}

/** Forget the saved setup: the next launch is loopback-only. Nothing else to undo — a claim lapses on its own. */
export function deleteCloudConfig(home = homedir()): void {
  rmSync(cloudConfigPath(home), { force: true });
}

export function writeCloudConfig(config: CloudConfig, home = homedir()): void {
  const path = cloudConfigPath(home);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try { chmodSync(path, 0o600); } catch { /* Windows */ }
}

/** Strip a scheme, path or trailing dot someone pastes in, so `https://x.dev/` and `x.dev` both work. */
export function normalizeHostname(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const safe = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
  const trimmed = safe.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").replace(/\.$/, "");
  if (!isValidHostname(trimmed)) {
    throw new Error(`invalid hostname: ${safe} (expected something like colin.frizz.sh)`);
  }
  return trimmed.toLowerCase();
}

/**
 * Ask once, remember forever. Asked only when there is no saved config — the whole point is that the
 * second launch is a single flag.
 *
 * One question, not two. A bare label claims a name on frizz.sh; anything with a dot in it is a
 * hostname the operator already has a tunnel for. Asking "do you want to claim or bring your own"
 * first would be a fork most people cannot answer before they know what the options mean.
 */
export async function promptForCloudName(): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(
      "needs a saved name when there is no terminal to ask — press R in a running board once, interactively",
    );
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (
      await rl.question(
        customNamesOffered()
          ? "Name for this board — press enter for a random name (no account), your GitHub username claims <username>.frizz.sh (needs Frizz's GitHub sign-in), or paste a hostname you already run a tunnel for: "
          : "Name for this board — press enter for a random name (no account), or paste a hostname you already run a tunnel for: ",
      )
    ).trim();
  } finally {
    rl.close();
  }
}

/** The cloudflared tunnel that serves an operator-owned hostname; the first label is only a guess. */
export async function promptForTunnelName(hostname: string, fallback: string): Promise<string> {
  if (!process.stdin.isTTY) return fallback;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`Name of the cloudflared tunnel serving ${hostname} [${fallback}]: `)).trim();
    return answer || fallback;
  } finally {
    rl.close();
  }
}

/**
 * Turn what they typed into a usable config, claiming a name if that is what they asked for.
 *
 * The run token is written HERE rather than returned, because the caller's job is to start a board and
 * every path out of this function has to leave the same thing on disk for the next launch to find.
 */
export interface EstablishOptions {
  /**
   * Where the claim's progress lines go ("claiming ada.frizz.sh for GitHub user Ada"). console.log for the
   * launch prompt; the R pane passes its own, since a line printed under it lands inside its paint.
   */
  say?: (line: string) => void;
  /**
   * Whether an unreachable registrar's message ends by pointing at the launch prompt's other answer, a
   * hostname. True for the prompt; the R pane lists its tunnel setups as rows of their own.
   */
  promptHint?: boolean;
  /**
   * Called with the hostname when the registrar created the name rather than renewing it, so the board
   * signs out the devices its sessions under that name belong to: someone else may have served it in
   * between and collected their cookies (AccessStore.revokeSessionsFor).
   */
  onFreshClaim?: (hostname: string) => void;
}

export async function establishCloudConfig(
  answer: string,
  port: number,
  home = homedir(),
  origin?: string,
  github: GithubAuthorizer = frizzGithubSignIn(),
  { say = console.log, promptHint = true, onFreshClaim }: EstablishOptions = {},
): Promise<CloudConfig> {
  if (answer.includes(".")) {
    // A hostname: the operator owns the tunnel, so ASK which one. Deriving it from the hostname's
    // first label looked clever and was wrong for any tunnel not named after its host — the doc's own
    // example (`my-board` serving `board.example.com`) ran `cloudflared tunnel run board` and died.
    const hostname = normalizeHostname(answer);
    const tunnel = await promptForTunnelName(hostname, hostname.split(".")[0]!);
    return { hostname, tunnel };
  }

  if (!REGISTRAR_IS_LIVE && !origin && !process.env.FRIZZ_REGISTRAR) {
    throw new Error(
      "claiming a frizz.sh subdomain is not available yet.\n" +
        // A URL, not `docs/remote-access.md`: the npm package ships `dist` alone, so whoever ran
        // `npx frizz` has no such file to open.
        "       Reach this board through a tunnel of your own instead (https://frizz.sh/docs/cloudflare-tunnel)\n" +
        "       and answer with its hostname rather than a bare name.",
    );
  }

  // An EMPTY answer is the auth-free default: mint an unguessable name and claim it with the keypair
  // alone. The registrar recognises the shape and asks for no GitHub identity, so this path needs no
  // GitHub account at all — which is the whole point of it. A name that already HAS the
  // anonymous shape rides the same path, so reconciling or re-entering one never demands GitHub.
  const anonymous = answer === "" || isAnonymousClaimName(answer);
  // Withdrawn custom names refuse HERE: before the name is judged, before a keypair is minted, and
  // before GitHub or the registrar hears anything (see CUSTOM_NAMES_OFFERED).
  if (!anonymous && !customNamesOffered()) throw new Error(CUSTOM_NAMES_PAUSED);
  if (!anonymous && !claimNameIsValid(answer)) {
    // Surface the specific reason — reserved, too short, bad character — rather than a generic refusal.
    normalizeClaimName(answer);
  }
  const identity = await loadOrCreateClaimIdentity(home);
  // A fresh random name is one of this key's own: the registrar takes no other (deriveAnonymousClaimName).
  const name = answer === "" ? await pickAnonymousClaimName(await exportClaimPublicKey(identity.publicKey)) : normalizeClaimName(answer);
  const claimWith = (github?: string) =>
    claimName({ name, port, identity, ...(github ? { github } : {}), ...(origin ? { origin } : {}) });
  let result;
  try {
    if (anonymous) {
      say("  claiming a frizz.sh subdomain — no account needed");
      result = await claimWith();
    } else {
      // The GitHub token goes only where the registrar asks for it. A name this key already holds
      // renews by the keypair alone, so re-entering it, or a launch reconciling a saved name, sends no
      // token at all; a new name is answered `github-required` and only then gets one.
      try {
        result = await claimWith();
      } catch (error) {
        if (!(error instanceof ClaimError && error.code === "github-required")) throw error;
        // A name is bound to a GitHub account, so say WHICH one before binding it. Someone signed in as
        // a work account would otherwise find out only when they wanted the name somewhere else. The
        // token is Frizz's own GitHub sign-in — never the `gh` CLI's, which can push to every repo.
        const authorization = await github.authorize();
        // The registrar takes only the account's own username, so a name that is not it never carries
        // the token at all.
        if (authorization.login && authorization.login.toLowerCase() !== name) {
          throw new ClaimError(
            `a custom frizz.sh name is your own GitHub username, which is ${authorization.login} — claim ${authorization.login.toLowerCase()} instead`,
            "not-your-github-username",
          );
        }
        if (authorization.login) say(`  claiming ${name}.frizz.sh for GitHub user ${authorization.login}`);
        result = await claimWith(authorization.token);
      }
    }
  } catch (error) {
    // A FIRST claim that cannot reach the registrar leaves the operator with nothing — unlike a
    // renewal, which falls back to its cached token. Point at the path that works without us rather
    // than leaving them staring at a network error for a service they have never heard of.
    if (promptHint && error instanceof ClaimError && error.code === "unreachable") {
      throw new ClaimError(
        `${error.message}\n       You can still reach this board through a tunnel of your own (https://frizz.sh/docs/cloudflare-tunnel): set one up, then answer with its hostname instead of a name.`,
        error.code,
      );
    }
    throw error;
  }
  if (!result.renewed) onFreshClaim?.(result.hostname);
  if (result.token) {
    writeTunnelToken(result.token, home);
    return { hostname: result.hostname, claim: name, serve: "tunnel" };
  }
  // No run token means the registrar is in relay mode and the board serves itself over a socket.
  return { hostname: result.hostname, claim: name, serve: "relay" };
}

/**
 * The run token for this launch: renewed if the registrar answers, cached if it does not.
 *
 * Renewing on every launch is what keeps a lease alive, so it costs nothing extra to do it here. The
 * fallback is the important half — the registrar is NOT on the data plane, and a board that could not
 * start because a signup service was down would quietly make it one.
 */
export async function resolveRunToken(
  config: CloudConfig,
  port: number,
  home = homedir(),
  onWarning?: (message: string) => void,
  origin?: string,
  onFreshClaim?: (hostname: string) => void,
  /** Abandons the renewal, the request and its body alike; an abandoned one reads as an unreachable registrar. */
  signal?: AbortSignal,
): Promise<string | null> {
  if (!isClaimedConfig(config)) return null;
  const cached = readTunnelToken(home);
  try {
    const identity = await loadOrCreateClaimIdentity(home);
    const result = await claimName({ name: config.claim!, port, identity, ...(origin ? { origin } : {}), ...(signal ? { signal } : {}) });
    // A renewal that found the name gone, swept after a lapse, claims it again: see EstablishOptions.
    if (!result.renewed) onFreshClaim?.(result.hostname);
    // A relay-served name renews its lease here and returns no token — there is no tunnel to run.
    if (!result.token) return null;
    writeTunnelToken(result.token, home);
    return result.token;
  } catch (error) {
    // A CUSTOM NAME FOLLOWS ITS GITHUB ACCOUNT (claim-handler.ts): a sign-in to that account on another
    // machine takes it from this one. Said as what happened and what to do, since "that name is already
    // taken" reads like a name this board never had.
    if (error instanceof ClaimError && error.code === "name-taken" && !isAnonymousClaimName(config.claim!)) {
      throw new ClaimError(
        `${config.hostname} now belongs to another machine: a sign-in to the GitHub account ${config.claim} claimed it there. ` +
          `If that was not you, revoke Frizz's access at https://github.com/settings/apps/authorizations, then press R and claim ${config.claim} again`,
        error.code,
      );
    }
    // A registrar that is down, or failing on its own side, is not a refusal: the lease runs 30 days,
    // so a relay board serves on (the relay checks its key, not the registrar), and a tunnel board runs
    // the token from last time. Only an answer that refuses the name stops the launch.
    if (error instanceof ClaimError && registrarFailed(error.code)) {
      if (isRelayConfig(config)) {
        onWarning?.(`could not renew ${config.hostname} with the Frizz registrar (${error.code}); serving it on its current lease`);
        return null;
      }
      if (cached) {
        onWarning?.(`could not reach the Frizz registrar to renew ${config.hostname}; using the token from last time`);
        return cached;
      }
    }
    throw error;
  }
}

/**
 * The registrar could not answer, as opposed to answering no. `registrar-busy` is its 503 when the claim lock
 * times out or claims are paused: it says nothing about who holds the name.
 */
function registrarFailed(code: string): boolean {
  return code === "unreachable" || code === "malformed-response" || code === "provisioning-failed" || code === "registrar-busy" || /^http-5\d\d$/.test(code);
}

/** Where cloudflared's config for this tunnel lives, unless the operator named one. */
export function resolveTunnelConfigPath(config: CloudConfig, home = homedir()): string | null {
  if (config.config) return config.config;
  const candidate = join(home, ".cloudflared", "frizz.yml");
  return existsSync(candidate) ? candidate : null;
}

export interface TunnelHandle {
  child: ChildProcess;
  stop: () => void;
}

/** Whatever is currently making the board reachable — a tunnel child, or a socket to the relay. */
export interface CloudTransport {
  stop: () => void;
}

/**
 * Open the board's connection to the relay.
 *
 * There is no child process here and nothing to install: the board dials out and holds one socket. A
 * board behind any NAT works with no configuration, because nothing ever dials IN.
 */
export async function startRelay(
  config: CloudConfig,
  /** The supervisor's relay listener, not the board's own port: see relayListener. */
  port: number,
  home = homedir(),
  onStatus?: (message: string) => void,
  /** For what the operator must hear, not only the log: the relay closed this board for a reason. */
  onWarning?: (message: string) => void,
  /** Whether the registrar still holds the name for this key, asked before a 4003 stops the board: see connectRelay. */
  stillOwned?: (signal: AbortSignal) => Promise<boolean>,
): Promise<CloudTransport> {
  const identity = await loadOrCreateClaimIdentity(home);
  const origin = `https://${config.hostname}`;
  return connectRelay({
    name: config.claim!,
    identity,
    ...(stillOwned ? { stillOwned } : {}),
    // The board's own hostname IS the relay: one wildcard record puts it in front of every name.
    relayOrigin: origin,
    boardOrigin: `http://127.0.0.1:${port}`,
    publicOrigin: origin,
    ...(onStatus || onWarning
      ? {
          onStatus: (status, detail) => {
            if (status === "connected") onStatus?.(`connected to the Frizz relay for ${config.hostname}`);
            else if (status === "retrying") onStatus?.(`relay: ${detail ?? "reconnecting"}`);
            else if (status === "displaced") (onWarning ?? onStatus)?.(`${config.hostname}: ${detail}`);
          },
        }
      : {}),
  });
}

/**
 * Run the tunnel as a child of this launcher.
 *
 * Its stdout is deliberately swallowed except for failures: cloudflared is chatty (four "Registered
 * tunnel connection" lines plus QUIC noise) and interleaving that with the board readout makes both
 * unreadable. What matters is whether it came up, and that is reported by the caller.
 */
export function startTunnel(
  config: CloudConfig,
  /** After the process and its stderr have closed, with the last few KB cloudflared wrote there. */
  onExit: (code: number | null, signal: NodeJS.Signals | null, output: string) => void,
  onError: (message: string) => void,
  home = homedir(),
  runToken?: string,
  /** The first time cloudflared reports a connection to Cloudflare's edge. */
  onRegistered?: () => void,
): TunnelHandle {
  // A claimed name runs a REMOTELY-MANAGED tunnel: its ingress lives in Cloudflare, so there is
  // nothing local to configure and the token is the whole identity. A hand-made tunnel keeps the
  // original form — a name, and a config file holding its ingress rules.
  if (!runToken && (!config.tunnel || !isValidTunnelName(config.tunnel))) {
    throw new Error(`invalid cloudflared tunnel name: ${config.tunnel ?? "(empty)"}`);
  }
  const configPath = runToken ? null : resolveTunnelConfigPath(config, home);
  const args = runToken
    ? ["tunnel", "--no-autoupdate", "run"]
    : [
        "tunnel",
        ...(configPath ? ["--config", configPath] : []),
        "--no-autoupdate",
        "run",
        "--",
        config.tunnel!,
      ];
  const binary = findOnPath("cloudflared") ?? "cloudflared";
  const child = spawn(binary, args, {
    // stderr is read, never printed: cloudflared logs there, and its last lines are how an exit is
    // told apart from one a restart cannot fix (tunnelExitIsFinal).
    stdio: ["ignore", "ignore", "pipe"],
    ...(runToken ? { env: { ...process.env, TUNNEL_TOKEN: runToken } } : {}),
  });
  let output = "";
  let registered = false;
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    output = (output + chunk).slice(-TUNNEL_OUTPUT_KEPT);
    if (!registered && TUNNEL_REGISTERED.test(output)) {
      registered = true;
      onRegistered?.();
    }
  });
  // ENOENT arrives as an 'error' event, and an unhandled one on a ChildProcess THROWS — so without
  // this, `frizz up` on a machine without cloudflared crashed with a stack trace instead of saying
  // which program to install. That is the first thing a new user hits, so it is the last thing that
  // should be a crash.
  child.once("error", (error: NodeJS.ErrnoException) => {
    onError(
      error.code === "ENOENT"
        ? "cloudflared is not installed or not on PATH — install it from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"
        : `could not start cloudflared: ${error.message}`,
    );
  });
  // `close`, not `exit`: it waits for stderr to drain, so the output it passes is complete.
  child.once("close", (code, signal) => onExit(code, signal, output));
  return {
    child,
    // SIGTERM rather than kill(): cloudflared drains its edge connections, which stops Cloudflare
    // serving a 530 to anyone mid-request while it goes away.
    //
    // Only a child that started. One that failed to (cloudflared not installed) has no pid, yet keeps its
    // handle until the next tick, and Node's kill() then reaches libuv as kill(0, SIGTERM): the signal
    // goes to this launcher's whole process group, itself included.
    stop: () => {
      if (child.pid === undefined) return;
      try { child.kill("SIGTERM"); } catch { /* already gone */ }
    },
  };
}

/** How much of cloudflared's stderr is kept: enough for the lines before an exit, and no more. */
const TUNNEL_OUTPUT_KEPT = 8 * 1024;

/** cloudflared's line for a connection to Cloudflare's edge (connection/observer.go). */
const TUNNEL_REGISTERED = /Registered tunnel connection/;

/**
 * cloudflared's own words for a setup that fails the same way however often it is run: a token it cannot
 * read, a credentials or config file that is missing or unreadable, and the edge refusing the tunnel's
 * secret (the tunnel was deleted, or its token replaced). Anything else, above all an edge it could not
 * reach, is worth another try.
 */
const TUNNEL_FINAL_OUTPUT: readonly RegExp[] = [
  /tunnel token is not valid/i,
  /credentials file .*doesn't exist or is not a file/i,
  /tunnel credentials file not found/i,
  /Cannot determine default (?:origin certificate|configuration) path/i,
  // A named tunnel with no `cert.pem` to look its id up with.
  /Error locating origin cert/i,
  /error parsing YAML in config file/i,
  /Invalid tunnel secret/i,
  // A `--config` file that is gone or unreadable: cloudflared 2026.11 prints Go's bare error, in the OS's
  // words (Windows names a missing file and a missing folder apart). Its log lines carry a timestamp and a
  // level, so the anchor keeps a runtime error from matching.
  /^open .+: (?:no such file or directory|permission denied|The system cannot find the (?:file|path) specified\.|Access is denied\.)$/,
];

/**
 * The error cloudflared exited on: its last line, past any `See 'cloudflared tunnel run --help'.` hint, with
 * the line it starts on when it runs over several (a YAML error names the file, then indents each field it
 * could not read). A command that fails prints the error it returned last (cloudflared 2026.11, every setup
 * error above and an edge it could not find). Any earlier line is a diagnostic it went on past.
 */
function tunnelExitLine(output: string): string | null {
  const lines = output.split(/\r?\n/).filter((line) => line.trim() && !/^See 'cloudflared\b/.test(line));
  let start = lines.length - 1;
  while (start > 0 && /^\s/.test(lines[start]!)) start--;
  return start < 0 ? null : lines.slice(start).map((line) => line.trim()).join(" ");
}

/** The line in cloudflared's output that says no restart will help, or null when one might. */
export function tunnelExitIsFinal(output: string): string | null {
  const line = tunnelExitLine(output);
  return line !== null && TUNNEL_FINAL_OUTPUT.some((pattern) => pattern.test(line)) ? line : null;
}

export interface TunnelEvents {
  /** cloudflared exited without being asked to, and will be run again after the delay the message names. */
  onRestart: (message: string) => void;
  /** cloudflared cannot run with this setup, and is not run again until the setup changes or Frizz starts again. */
  onFinal: (message: string) => void;
}

export interface TunnelRestartOptions {
  /** Only a test sets these. */
  backoff?: (attempt: number) => number;
  settledMs?: number;
}

/**
 * Run the tunnel, and run it again whenever it exits on its own.
 *
 * Until 2026-12 an exit was only logged, and the public hostname stayed dead until someone restarted
 * Frizz. cloudflared gives up on its own after a few failed attempts to reach the edge (a launch with
 * the network still down, a long sleep), so the board fell off the phone exactly when nobody was at the
 * computer to notice. The relay has always reconnected with backoff (relay-connection.ts); this does the
 * same for the tunnel, on the same curve.
 *
 * It stops trying on a stop (a switch of setup, Off, or shutdown), on cloudflared's own graceful exit after a
 * signal (code 0), and when cloudflared says the setup
 * itself is wrong (tunnelExitIsFinal) or cannot be started at all: running it again would fail the same
 * way every time. The backoff starts over once a run has held a connection to the edge for as long as
 * the relay requires of its socket.
 */
export function runTunnel(
  config: CloudConfig,
  events: TunnelEvents,
  home = homedir(),
  runToken?: string,
  restart: TunnelRestartOptions = {},
): CloudTransport {
  const backoff = restart.backoff ?? defaultBackoff;
  const settledMs = restart.settledMs ?? SETTLED_MS;
  let attempt = 0;
  let stopped = false;
  let current: TunnelHandle | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let settled: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    retry = undefined;
    if (stopped) return;
    let ended = false;
    const handle: TunnelHandle = startTunnel(
      config,
      (code, signal, output) => {
        if (ended) return;
        ended = true;
        clearTimeout(settled);
        if (stopped || current !== handle) return;
        current = null;
        // cloudflared exits 0 only after a graceful shutdown on a signal. The usual sender is ctrl-c in the
        // launcher's terminal, which reaches cloudflared too and lands before the launcher's own drain stops
        // the tunnel: a restart then would bring the hostname back up while the board goes down.
        if (code === 0) return;
        const final = tunnelExitIsFinal(output);
        if (final) {
          stopped = true;
          events.onFinal(`cloudflared stopped for ${config.hostname} and will not be restarted until the setup changes: ${final}`);
          return;
        }
        const delay = backoff(attempt++);
        events.onRestart(`cloudflared exited (${code === null ? signal ?? "no code" : `code ${code}`}); restarting it for ${config.hostname} in ${Math.round(delay / 1000)}s`);
        retry = setTimeout(() => {
          // The first run's throw reaches the caller; a later one would be uncaught in this timer.
          try { run(); } catch (error) {
            stopped = true;
            events.onFinal(`could not run cloudflared again for ${config.hostname}: ${error instanceof Error ? error.message : error}`);
          }
        }, delay);
        retry.unref();
      },
      (message) => {
        // It never started (not installed, not executable): nothing a retry changes.
        if (ended) return;
        ended = true;
        if (stopped) return;
        stopped = true;
        current = null;
        events.onFinal(message);
      },
      home,
      runToken,
      () => {
        settled = setTimeout(() => { attempt = 0; }, settledMs);
        settled.unref();
      },
    );
    current = handle;
  };
  run();
  return {
    stop: () => {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(settled);
      current?.stop();
      current = null;
    },
  };
}
