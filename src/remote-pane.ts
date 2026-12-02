import { isAnonymousClaimName } from "@frizz/shared/claim";
import { type RelayAccess } from "@frizz/shared/relay-protocol";
import { signedInAgo, type SessionRecord } from "@frizz/server/access-codes";
import { qrAreaOf, renderQrLines } from "@frizz/server/qr";
import type { AccessLink } from "./access-pane.ts";
import { ALT_SCREEN_OFF, ALT_SCREEN_ON, CLEAR, DIM, fitScreen, HIDE_CURSOR, type OptionalLine, RESET, SHOW_CURSOR } from "./access-pane.ts";
import { type CloudConfig, customNamesOffered, describeCloudConfig, isClaimedConfig, isExternalConfig, isRelayConfig, normalizeHostname } from "./cloud.ts";
import { claimNameForLogin } from "./github-claim-identity.ts";
import type { Pane } from "./pane-host.ts";
import type { CloudflaredProbe, TailscaleProbe } from "./remote-detect.ts";

/**
 * "Press R to reach this board from a phone or another machine" — the whole remote-access setup, in
 * the terminal that is already running the board, remembered on disk.
 *
 * Why here and not in flags: the choice is made once, and it is a walkthrough, not a switch. Each
 * setup has a prerequisite (a tunnel created in another terminal, a Tailscale daemon) that a flag
 * can only fail on, while a screen can check it, print the commands, and ask for
 * exactly the one or two values Frizz cannot find out for itself. What it saves is served by every
 * later plain launch; "Off" clears it.
 *
 * FROZEN SINCE 2026-11-23. The server draws this menu now (packages/server/src/remote-setup/pane.ts, through
 * remote-setup-client.ts), so a change to it ships in a server release instead of a release of this shell.
 * This copy is what R shows when the running server does not draw one — a server from before the route,
 * or one restarting — and it is left as it was: change the server's copy, not this one.
 *
 * The pane is a small state machine over a handful of screens, rendered whole on every change. Keys
 * arrive raw from the pane host: printable characters go into the focused field, arrows move, enter
 * advances or submits, escape goes back, and while a change is being applied nothing but ^C (the
 * host's) is heard.
 */

export type RemoteKind = "private" | "frizz" | "cloudflare" | "tailscale" | "other" | "off";

export interface RemotePaneOptions {
  port: number;
  current: () => CloudConfig | null;
  /** Switch the running board to `next`, or back to localhost only with null. Rejects with a message. */
  apply: (next: CloudConfig | null, options?: { justClaimed?: boolean }) => Promise<void>;
  /** Change what a device signed in through the relay may do, on a board the relay already serves. */
  setRelayAccess: (access: RelayAccess) => void;
  /**
   * Claim `<name>.frizz.sh`. An empty name mints a private unguessable one with no account; a word
   * claims that word, which the registrar takes only as the claiming account's own GitHub username, for
   * the account Frizz is signed in to (github-claim-identity.ts). Rejects with a message. The pane offers
   * the username only while custom names are offered (CUSTOM_NAMES_OFFERED in cloud.ts). `progress` takes
   * the lines a claim would otherwise print (establishCloudConfig's `say`), which the busy screen shows: a
   * console line printed while the pane holds the terminal lands inside its paint.
   */
  claim: (name: string, progress: (line: string) => void) => Promise<CloudConfig>;
  /** The GitHub login Frizz is signed in to, or null. The custom-subdomain row claims it as the name. */
  githubLogin?: () => string | null;
  /** A fresh single-use link for the origin now in force, for the done screen. */
  issueLink: () => AccessLink | null;
  /**
   * The devices signed in to this board, newest first, which the Devices section lists one row each,
   * and the calls that sign one or all of them out. `signOut` is false when the device was already gone.
   */
  devices?: {
    list: () => Array<Pick<SessionRecord, "id" | "label" | "createdAt">>;
    signOut: (id: string) => boolean;
    signOutAll: () => number;
  };
  probes: {
    cloudflared: () => Promise<CloudflaredProbe>;
    tailscale: () => Promise<TailscaleProbe>;
  };
  /** Told after a successful change, so the readout can say what the board is now reached at. */
  onChanged?: (config: CloudConfig | null) => void;
  /**
   * Told as the pane closes, when a change it made is in force. The launcher's readout sits under the
   * pane's alternate screen and still names the setup the board launched with, so this is the moment it
   * can say the new one (remoteReachedLine); writing it from onChanged would land inside the pane.
   */
  onClosedAfterChange?: (config: CloudConfig | null) => void;
  /** Running under --sandbox: everything is throwaway EXCEPT a claim, which the frizz.sh screen must say. */
  sandbox?: boolean;
  output?: NodeJS.WriteStream;
}

interface Choice {
  kind: RemoteKind | "access" | "device" | "sign-out-all";
  title: string;
  blurb: string;
  /** A signed-in device's session id, on its own row. */
  id?: string;
}

/** What a device signed in through the relay may do, in the order the question lists it. */
const RELAY_ACCESS: Array<{ access: RelayAccess; title: string; blurb: string; changed: string }> = [
  { access: "full", title: "Full control", blurb: "start and steer threads, answer cards", changed: "A device signed in through frizz.sh now has full control." },
  { access: "read-and-answer", title: "Read and answer", blurb: "read the board and pick options on cards", changed: "A device signed in through frizz.sh can now read the board and pick options on cards." },
];
const accessChoice = (access: RelayAccess | undefined) => RELAY_ACCESS.find((choice) => choice.access === (access ?? "full"))!;

/**
 * Every setup, in menu order. The menu shows the subset `choicesFor` picks, never this list directly.
 *
 * Off leads, so a board that has never been set up opens the menu with its cursor on a checked Off: the
 * first thing read is that the board is on localhost only (maintainer, 2026-11-10).
 */
const CHOICES: Choice[] = [
  { kind: "off", title: "Off", blurb: "localhost only" },
  { kind: "private", title: "frizz.sh subdomain", blurb: "a random address and a one-time QR code; no account" },
  { kind: "frizz", title: "Custom subdomain", blurb: "your GitHub username; needs Frizz's GitHub sign-in" },
  { kind: "cloudflare", title: "Cloudflare Tunnel", blurb: "a domain on Cloudflare; cloudflared on this machine" },
  { kind: "tailscale", title: "Tailscale", blurb: "only devices on your tailnet" },
  { kind: "other", title: "Something else", blurb: "any proxy or tunnel you run — tell Frizz its address" },
];

/**
 * The heading a row is drawn under. The setups have none; the rows below them do, since none of them is a
 * way to reach the board: Access holds what a device signed in through the relay may do, and Devices lists
 * the devices signed in. The setting is a section of its own and not the first row of the device list,
 * where it read as one more device (maintainer, 2026-11-19).
 */
const sectionOf = (choice: Choice): string | null =>
  choice.kind === "access" ? "Access" : choice.kind === "device" || choice.kind === "sign-out-all" ? "Devices" : null;

/**
 * The rows the menu lists for a board whose setup is `current`.
 *
 * "Custom subdomain" is left out while custom names are withdrawn (customNamesOffered in cloud.ts) — except
 * on a board ALREADY served by a custom claim, which keeps the row so the menu still marks what is
 * current. Choosing that row then serves the saved name again, renewed by the keypair alone; it never
 * opens the claim form, because a new custom claim is exactly what is paused.
 */
function choicesFor(current: CloudConfig | null, devices: Array<Pick<SessionRecord, "id" | "label" | "createdAt">>, githubLogin?: string | null): Choice[] {
  // The Access and Devices sections, after the setups and drawn apart from them (sectionOf): these rows
  // change what signed-in devices may do and who is signed in, not how the board is reached. Access appears
  // only where there is a relay to ask about. Each signed-in device is a row of its own, named by the
  // browser and system it signed in from, on every board: sessions outlive a setup, so a board turned Off
  // still holds them for the next time it is reachable. "Sign out all" appears beside two or more, and with
  // nobody signed in there is nothing to list and no row saying so (maintainer, 2026-11-10: a sign-out row
  // that cannot say which devices it means "doesn't make human sense").
  const access: Choice[] = [
    ...(current && isRelayConfig(current)
      ? [{ kind: "access" as const, title: "Signed-in devices", blurb: `${accessChoice(current.relayAccess).title}: ${accessChoice(current.relayAccess).blurb}` }]
      : []),
    ...devices.map((device) => ({ kind: "device" as const, title: device.label, blurb: `signed in ${signedInAgo(device.createdAt)}`, id: device.id })),
    ...(devices.length > 1 ? [{ kind: "sign-out-all" as const, title: "Sign out all", blurb: "" }] : []),
  ];
  if (customNamesOffered()) {
    // A custom name is the account's own GitHub username, so once Frizz is signed in the row names it.
    const own = claimNameForLogin(githubLogin ?? null);
    const blurb = own ? `${own}.frizz.sh, your GitHub username` : githubLogin ? `your GitHub username, ${githubLogin}, is not a usable name` : undefined;
    return [
      ...CHOICES.map((choice) => (choice.kind === "frizz" && blurb ? { ...choice, blurb } : choice)),
      ...access,
    ];
  }
  if (kindOf(current) === "frizz") {
    return [
      ...CHOICES.map((choice) =>
        choice.kind === "frizz" ? { ...choice, blurb: `${current!.hostname} — kept and renewed; new custom subdomains are paused` } : choice,
      ),
      ...access,
    ];
  }
  return [...CHOICES.filter((choice) => choice.kind !== "frizz"), ...access];
}

const ENTER = new Set(["\r", "\n"]);
const BACKSPACE = new Set(["\x7f", "\b"]);
const ESC = "\x1b";
const UP = "\x1b[A";
const DOWN = "\x1b[B";
const TAB = "\t";
const SHIFT_TAB = "\x1b[Z";

type Screen =
  | { name: "menu"; index: number }
  /** What a device signed in through the relay may do. `then` is what the answer goes to. */
  | { name: "access"; index: number; then: (access: RelayAccess) => void; back: Screen }
  | { name: "form"; kind: FormKind; fields: Field[]; focus: number; note?: string; relayAccess?: RelayAccess }
  | { name: "busy"; message: string }
  | { name: "done"; message: string; link: AccessLink | null; config: CloudConfig | null }
  /** A switch that cannot be undone from this menu, said before it happens. Enter runs `then`. */
  | { name: "confirm"; lines: string[]; then: () => void; back: Screen; keys?: string }
  /** `lead` comes before the message, "Could not apply that" when unset; null shows the message alone. */
  | { name: "error"; message: string; back: Screen; lead?: string | null };

interface Field {
  label: string;
  value: string;
  /** Shown dim inside an empty field; enter accepts it. */
  placeholder?: string;
}

/** The setups that ask for anything. "off" clears and "private" claims — neither has a form. */
type FormKind = Exclude<RemoteKind, "off" | "private" | "frizz">;

function kindOf(config: CloudConfig | null): RemoteKind {
  if (!config) return "off";
  if (isClaimedConfig(config)) return isAnonymousClaimName(config.claim!) ? "private" : "frizz";
  if (isExternalConfig(config)) return config.provider === "tailscale" ? "tailscale" : "other";
  return "cloudflare";
}

/**
 * What the launcher's readout says once the pane closes on a new setup (onClosedAfterChange). Short, because
 * a notice is not truncated: after its 27 columns of mark, time and label, a random frizz.sh name's
 * address still fits 80 columns, where a "press L for a sign-in link" tail wrapped even at 100.
 */
export function remoteReachedLine(config: CloudConfig | null): string {
  return config ? `now at https://${config.hostname}` : "localhost only now";
}

/** Where a menu row's blurb starts, after the two-column indent: the cursor, the check, a space after each, and the title's 20. */
const BLURB_COLUMN = 26;

function wrap(text: string, width = 74): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      if (line && line.length + 1 + word.length > width) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return lines;
}

export function createRemotePane(options: RemotePaneOptions): Pane {
  const output = options.output ?? process.stdout;
  let open = false;
  /** Set by a change that took effect while the pane was open; reported once as it closes. */
  let changed: { config: CloudConfig | null } | null = null;
  const changedTo = (config: CloudConfig | null) => {
    options.onChanged?.(config);
    changed = { config };
  };
  let screen: Screen = { name: "menu", index: 0 };
  // Probe results arrive after the screen opens; a repaint shows them the moment they do.
  let cloudflared: CloudflaredProbe | "pending" | null = null;
  let tailscale: TailscaleProbe | "pending" | null = null;

  // Every screen is indented two columns under a blank top line, and never scrolls (see fitScreen):
  // the top line is the first thing a short window drops.
  const write = (lines: Array<string | OptionalLine>) => {
    if (!open) return;
    output.write(CLEAR);
    const indented = lines.map((line) => (typeof line === "string" ? `  ${line}` : { ...line, text: `  ${line.text}` }));
    output.write(fitScreen([{ text: "", drop: 0 }, ...indented], output.rows, output.columns));
  };

  const check = (ok: boolean, text: string) => (ok ? `${text} ✓` : text);
  // Read on every use: the current setup moves under the pane, and the custom row follows it.
  const choices = () => choicesFor(options.current(), options.devices?.list() ?? [], options.githubLogin?.());
  /** The row for `kind`, or the first row when the menu does not list it. */
  const rowOf = (kind: Choice["kind"]) => Math.max(0, choices().findIndex((choice) => choice.kind === kind));

  const paint = () => {
    if (!open) return;
    const s = screen;
    if (s.name === "menu") {
      const current = kindOf(options.current());
      const rows = choices();
      // A blurb too long for the window wraps between words, its continuation hanging under the blurb
      // column. The terminal would otherwise break it mid-word at the edge, back at column 0.
      const width = Math.max(20, (output.columns ?? 80) - BLURB_COLUMN - 1);
      // The cursor, then a check on the setup in force: Off on a board that was never set up.
      const row = (choice: Choice, index: number) =>
        wrap(choice.blurb, width).map((line, at) => {
          const lead = at > 0 ? " ".repeat(BLURB_COLUMN - 2) : `${index === s.index ? "❯" : " "} ${choice.kind === current ? "✓" : " "} ${choice.title.padEnd(19)} `;
          // "Sign out all" has no blurb: the title says what it does.
          return line ? `${lead}${DIM}${line}${RESET}` : lead.trimEnd();
        });
      write([
        "Reach this board from other devices",
        "",
        ...wrap(
          "Frizz runs on localhost, so only this computer can open the board. To open it from a phone or another computer, pick a way in below. Frizz remembers your choice and uses it every time it starts.",
        ),
        "",
        ...rows.flatMap((choice, index) => {
          // A blank line and the heading open each section, at its first row.
          const heading = sectionOf(choice);
          const opens = heading !== null && heading !== (index > 0 ? sectionOf(rows[index - 1]!) : null);
          return [...(opens ? ["", heading] : []), ...row(choice, index)];
        }),
        "",
        `${DIM}↑↓ move · enter choose · esc back${RESET}`,
      ]);
      return;
    }
    if (s.name === "access") {
      write([
        "What can a device signed in through frizz.sh do?",
        "",
        ...RELAY_ACCESS.map((choice, index) => `${index === s.index ? "❯" : " "} ${choice.title.padEnd(18)}${DIM}${choice.blurb}${RESET}`),
        "",
        `${DIM}↑↓ move · enter choose · esc back${RESET}`,
      ]);
      return;
    }
    if (s.name === "form") {
      const head = formHead(s.kind);
      const fields = s.fields.map((field, index) => {
        const focused = index === s.focus;
        const shown = field.value || (field.placeholder ? `${DIM}${field.placeholder}${RESET}` : "");
        const cursor = focused ? "█" : "";
        return `${field.label.padEnd(10)} ${shown}${cursor}`;
      });
      write([...head, "", ...fields, ...(s.note ? ["", s.note] : []), "", `${DIM}enter save · tab next field · esc back${RESET}`]);
      return;
    }
    if (s.name === "busy") {
      write([s.message, "", `${DIM}working…${RESET}`]);
      return;
    }
    if (s.name === "confirm") {
      write([...s.lines, "", `${DIM}${s.keys ?? "enter switch · esc keep it"}${RESET}`]);
      return;
    }
    if (s.name === "done") {
      if (!s.link) {
        write([s.message, "", `${DIM}press any key to return${RESET}`]);
        return;
      }
      const note = `${DIM}Scan to sign in on a phone. Single use, expires in 5 minutes. Press L later for another.${RESET}`;
      // The code gets the window minus the message, the URL, the way back and the indent; the blank lines
      // and the note are dropped before the code can scroll (see fitScreen), so they claim no room. Where
      // that is too little for error correction M, the code drops to L, a smaller QR version: a random
      // name's link is 23 rows at M and 21 at L, and an 80x24 window has 21 (see qr.ts). A terminal that
      // does not draw block elements itself gets the glyph-free code when that fits.
      const width = output.columns ?? 80;
      const wrapped = (text: string) => Math.max(1, Math.ceil((text.length + 2) / width));
      const qr = renderQrLines(s.link.url, { area: qrAreaOf(output, { indent: 2, rows: wrapped(s.message) + wrapped(s.link.url) + 1 }) });
      write([
        s.message,
        { text: "", drop: 4 },
        ...qr,
        { text: "", drop: 6 },
        s.link.url,
        { text: "", drop: 2 },
        { text: note, drop: 5 },
        { text: "", drop: 3 },
        `${DIM}press any key to return${RESET}`,
      ]);
      return;
    }
    const lead = s.lead === undefined ? "Could not apply that" : s.lead;
    write([...wrap(lead ? `${lead}: ${s.message}` : s.message), "", `${DIM}press any key to go back${RESET}`]);
  };

  const formHead = (kind: FormKind): string[] => {
    if (kind === "cloudflare") {
      const cf = cloudflared === "pending" || cloudflared === null
        ? `${DIM}cloudflared   checking…${RESET}`
        : cloudflared.version
          ? check(true, `cloudflared   found, ${cloudflared.version}`)
          : "cloudflared   not found — install it from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/";
      return [
        "Cloudflare Tunnel",
        "",
        "Needs a domain on Cloudflare and cloudflared on this machine.",
        cf,
        "",
        "Create the tunnel and its DNS record once, in another terminal:",
        "",
        "  cloudflared tunnel login",
        "  cloudflared tunnel create my-board",
        "  cloudflared tunnel route dns my-board board.example.com",
        "",
        ...wrap(
          `Point it at this board in ~/.cloudflared/frizz.yml (ingress to http://127.0.0.1:${options.port}; https://frizz.sh/docs/cloudflare-tunnel has the file), then name them here. Frizz runs the tunnel beside the board, so the two share a lifetime.`,
        ),
      ];
    }
    if (kind === "tailscale") {
      const ts = tailscale === "pending" || tailscale === null
        ? `${DIM}tailscale   checking…${RESET}`
        : !tailscale.installed
          ? "tailscale   not found — install it from https://tailscale.com/download"
          : tailscale.dnsName
            ? check(true, `tailscale   found, this machine is ${tailscale.dnsName}`)
            : "tailscale   found, but the daemon did not answer — is it signed in?";
      return [
        "Tailscale",
        "",
        ...wrap("Serves the board on your tailnet. Tailscale terminates TLS and only devices signed into the tailnet can reach the name."),
        ts,
        "",
        "Run once, in another terminal:",
        "",
        `  tailscale serve --bg ${options.port}`,
        "",
        "Tailscale answers at the address below — that is the origin Frizz accepts.",
      ];
    }
    return [
      "Something else",
      "",
      ...wrap(
        `Terminate TLS wherever you like, proxy to http://127.0.0.1:${options.port}, and give Frizz the exact origin a browser will show — scheme and host, no path. Frizz answers only to that Host and prints a single-use sign-in link.`,
      ),
    ];
  };

  /** Ask, with what is in force preselected: full control, on a board that has never answered. */
  const askAccess = (back: Screen, then: (access: RelayAccess) => void) => {
    const asked = options.current()?.relayAccess ?? "full";
    screen = { name: "access", index: RELAY_ACCESS.findIndex((choice) => choice.access === asked), then, back };
    paint();
  };

  const openForm = (kind: FormKind, relayAccess?: RelayAccess) => {
    const current = options.current();
    const same = kindOf(current) === kind ? current : null;
    let fields: Field[];
    if (kind === "cloudflare") {
      cloudflared = "pending";
      void options.probes.cloudflared().then((result) => {
        cloudflared = result;
        paint();
      });
      fields = [
        { label: "Hostname", value: same?.hostname ?? "", placeholder: "board.example.com" },
        { label: "Tunnel", value: same?.tunnel ?? "", placeholder: "my-board" },
      ];
    } else if (kind === "tailscale") {
      tailscale = "pending";
      void options.probes.tailscale().then((result) => {
        tailscale = result;
        if (screen.name === "form" && screen.kind === "tailscale" && !screen.fields[0]!.value && result.dnsName) {
          screen.fields[0]!.placeholder = `https://${result.dnsName}`;
        }
        paint();
      });
      fields = [{ label: "Origin", value: same ? `https://${same.hostname}` : "", placeholder: "https://mac-mini.your-tailnet.ts.net" }];
    } else {
      fields = [{ label: "Origin", value: same ? `https://${same.hostname}` : "", placeholder: "https://board.example.com" }];
    }
    screen = { name: "form", kind, fields, focus: 0, ...(relayAccess ? { relayAccess } : {}) };
    paint();
  };

  const valueOf = (field: Field): string => field.value || field.placeholder || "";

  // A claim knows nothing of this, and serving the same name again keeps the answer it already had.
  const withAccess = (claimed: CloudConfig, asked: RelayAccess | undefined): CloudConfig => {
    const relayAccess = asked ?? options.current()?.relayAccess;
    return relayAccess ? { ...claimed, relayAccess } : claimed;
  };

  const submit = async (form: Extract<Screen, { name: "form" }>) => {
    const back: Screen = form;
    try {
      let next: CloudConfig | null;
      if (form.kind === "cloudflare") {
        const hostname = normalizeHostname(valueOf(form.fields[0]!));
        const tunnel = valueOf(form.fields[1]!).trim();
        if (!tunnel) throw new Error("the tunnel's name is needed");
        next = { hostname, tunnel };
      } else {
        const hostname = normalizeHostname(valueOf(form.fields[0]!));
        next = { hostname, serve: "external", provider: form.kind === "tailscale" ? "tailscale" : "other" };
      }
      screen = { name: "busy", message: `serving ${next.hostname}…` };
      paint();
      await options.apply(next);
      changedTo(next);
      screen = { name: "done", message: `Serving https://${next.hostname} (${describeCloudConfig(next)}).`, link: options.issueLink(), config: next };
    } catch (error) {
      screen = { name: "error", message: error instanceof Error ? error.message : String(error), back };
    }
    paint();
  };

  // No form: the name is minted, so the confirmation before it is the only place to say what it does.
  const claimPrivate = (relayAccess?: RelayAccess) => claimAndServe("", relayAccess, { name: "menu", index: rowOf("private") });

  // Putting the board on the internet takes an enter that names it. Until 2026-11-09 this row claimed on
  // the access answer alone, so a digit and two enters after R made a board public with full control,
  // and every launch after served it again: the maintainer met his board on a random name picked four
  // days earlier (maintainer: "This should all be opt-in").
  const confirmPrivate = (back: Screen, relayAccess?: RelayAccess) => {
    const access = accessChoice(relayAccess ?? options.current()?.relayAccess);
    screen = {
      name: "confirm",
      lines: [
        "Put this board on the internet?",
        "",
        ...wrap(
          `Frizz claims a random frizz.sh address that reaches every project on this machine, and serves it on every launch until Off is chosen here. A device gets past its sign-in page only with a single-use link from this terminal, and then has ${access.title.toLowerCase()}: ${access.blurb}.`,
        ),
        ...(options.sandbox
          ? ["", ...wrap("This is a sandbox, but a claim uses this machine's real identity key: a first claim mints that key in your real home. Only the setup saved here is thrown away.")]
          : []),
      ],
      then: () => void claimPrivate(relayAccess),
      back,
      keys: "enter claim · esc back",
    };
    paint();
  };

  /** Claim `name` (empty mints a random one), then serve it and show the done screen. */
  const claimAndServe = async (name: string, relayAccess: RelayAccess | undefined, back: Screen) => {
    const what = name ? `${name}.frizz.sh` : "a frizz.sh subdomain";
    screen = { name: "busy", message: `claiming ${what}…` };
    paint();
    // What the claim says along the way ("claiming ada.frizz.sh for GitHub user Ada") replaces the busy line.
    const progress = (line: string) => {
      if (screen.name !== "busy") return;
      screen = { name: "busy", message: `${line.trim()}…` };
      paint();
    };
    let next: CloudConfig;
    try {
      next = withAccess(await options.claim(name, progress), relayAccess);
    } catch (error) {
      // A refusal is about the name, not about switching the board, so it says which name.
      screen = { name: "error", message: error instanceof Error ? error.message : String(error), back, lead: `Could not claim ${what}` };
      paint();
      return;
    }
    try {
      screen = { name: "busy", message: `serving ${next.hostname}…` };
      paint();
      await options.apply(next, { justClaimed: true });
      changedTo(next);
      screen = { name: "done", message: `Serving https://${next.hostname} (${describeCloudConfig(next)}).`, link: options.issueLink(), config: next };
    } catch (error) {
      screen = { name: "error", message: error instanceof Error ? error.message : String(error), back };
    }
    paint();
  };

  // A custom name is the account's own GitHub username, so there is nothing to type: the screen says
  // which name and which account, and enter claims it.
  const confirmUsername = (back: Screen, relayAccess?: RelayAccess) => {
    const login = options.githubLogin?.() ?? null;
    const own = claimNameForLogin(login);
    if (!own) {
      const why = login
        ? `Your GitHub username, ${login}, does not make a frizz.sh name (3 to 63 letters, digits and hyphens, and not one Frizz keeps for itself), so a custom subdomain cannot be claimed for it.`
        : "A custom subdomain is your GitHub username, so it needs Frizz's GitHub sign-in: open Settings in the board and sign in under GitHub, then choose this again.";
      // Nothing was tried, so no "could not" lead: the sentence says what is missing.
      screen = { name: "error", message: why, back, lead: null };
      paint();
      return;
    }
    screen = {
      name: "confirm",
      lines: [
        `Claim ${own}.frizz.sh?`,
        "",
        ...wrap(
          `It is your GitHub username, and tied to ${login}, the account Frizz is signed in to (Settings → GitHub in the board). The registrar asks GitHub which account that is, keeps its id, and drops the token. The board dials out to frizz.sh — no port, no DNS record, no tunnel binary. A name nobody runs for 30 days is released.`,
        ),
        ...(options.sandbox
          ? ["", ...wrap("This is a sandbox, but a claim is real: it binds this machine's one name to your account, and your real board keeps it. Only the setup saved here is thrown away.")]
          : []),
      ],
      then: () => void claimAndServe(own, relayAccess, back),
      back,
      keys: "enter claim · esc back",
    };
    paint();
  };

  // The custom row while custom names are withdrawn: serve the saved claim again, with no claim call of
  // its own — apply renews the lease by keypair, exactly as every launch does.
  const serveCurrent = async () => {
    const current = options.current();
    const back: Screen = { name: "menu", index: rowOf("frizz") };
    if (!current) return;
    screen = { name: "busy", message: `serving ${current.hostname}…` };
    paint();
    try {
      await options.apply(current);
      changedTo(current);
      screen = { name: "done", message: `Serving https://${current.hostname} (${describeCloudConfig(current)}).`, link: options.issueLink(), config: current };
    } catch (error) {
      screen = { name: "error", message: error instanceof Error ? error.message : String(error), back };
    }
    paint();
  };

  const changeAccess = (access: RelayAccess) => {
    try {
      options.setRelayAccess(access);
      screen = { name: "done", message: accessChoice(access).changed, link: null, config: options.current() };
    } catch (error) {
      screen = { name: "error", message: error instanceof Error ? error.message : String(error), back: { name: "menu", index: rowOf("access") } };
    }
    paint();
  };

  // No question first: the row says what it does, and a device signed out by mistake signs in again
  // with a code from L.
  const signOutDevices = () => {
    try {
      const count = options.devices!.signOutAll();
      const message = count === 0
        ? "No device was signed in. Any sign-in code not yet used no longer works."
        : `Signed out ${count === 1 ? "1 device" : `${count} devices`}. Each needs a new code from L to sign in again.`;
      screen = { name: "done", message, link: null, config: options.current() };
    } catch (error) {
      screen = { name: "error", message: error instanceof Error ? error.message : String(error), back: { name: "menu", index: rowOf("sign-out-all") } };
    }
    paint();
  };

  // A device's row names the device, not an act, so enter asks before it signs that one out.
  const confirmSignOut = (device: Choice, back: Extract<Screen, { name: "menu" }>) => {
    screen = {
      name: "confirm",
      lines: [
        `Sign out ${device.title}?`,
        "",
        ...wrap(`It ${device.blurb}. To get back in, it needs a new sign-in link from L.`),
      ],
      then: () => {
        try {
          const gone = options.devices!.signOut(device.id!);
          const message = gone ? `Signed out ${device.title}. It needs a new code from L to sign in again.` : `${device.title} was already signed out.`;
          screen = { name: "done", message, link: null, config: options.current() };
        } catch (error) {
          screen = { name: "error", message: error instanceof Error ? error.message : String(error), back };
        }
        paint();
      },
      back,
      keys: "enter sign out · esc back",
    };
    paint();
  };

  const turnOff = async () => {
    screen = { name: "busy", message: "back to localhost only…" };
    paint();
    try {
      await options.apply(null);
      changedTo(null);
      screen = { name: "done", message: "Back to localhost only: this computer alone can open the board.", link: null, config: null };
    } catch (error) {
      screen = { name: "error", message: error instanceof Error ? error.message : String(error), back: { name: "menu", index: rowOf("off") } };
    }
    paint();
  };

  return {
    open() {
      open = true;
      screen = { name: "menu", index: rowOf(kindOf(options.current())) };
      output.write(ALT_SCREEN_ON);
      output.write(HIDE_CURSOR);
      paint();
      return true;
    },
    key(key) {
      const s = screen;
      if (s.name === "busy") return "keep";
      if (s.name === "done") return "close";
      if (s.name === "confirm") {
        if (key === ESC) {
          screen = s.back;
          paint();
        } else if (ENTER.has(key)) s.then();
        return "keep";
      }
      if (s.name === "error") {
        screen = s.back;
        paint();
        return "keep";
      }
      if (s.name === "access") {
        if (key === ESC) {
          screen = s.back;
        } else if (key === UP || key === "k" || key === DOWN || key === "j") {
          s.index = (s.index + 1) % RELAY_ACCESS.length;
        } else if (/^[1-9]$/.test(key) && Number(key) <= RELAY_ACCESS.length) {
          s.index = Number(key) - 1;
        } else if (ENTER.has(key)) {
          s.then(RELAY_ACCESS[s.index]!.access);
          return "keep";
        }
        paint();
        return "keep";
      }
      if (s.name === "menu") {
        if (key === ESC || key === "q") return "close";
        const rows = choices();
        if (key === UP || key === "k") s.index = (s.index + rows.length - 1) % rows.length;
        else if (key === DOWN || key === "j") s.index = (s.index + 1) % rows.length;
        else if (/^[1-9]$/.test(key) && Number(key) <= rows.length) s.index = Number(key) - 1;
        else if (ENTER.has(key)) {
          const choice = rows[Math.min(s.index, rows.length - 1)]!;
          // The relay's two setups ask what a device may do, the first time this board picks one. Picking the
          // one already in force keeps the answer, and "Device access" is the way to change it.
          const current = options.current();
          const firstPick = choice.kind !== kindOf(current);
          const go = () => {
            if (choice.kind === "off") void turnOff();
            else if (choice.kind === "sign-out-all") signOutDevices();
            else if (choice.kind === "device") confirmSignOut(choice, s);
            else if (choice.kind === "access") askAccess(s, changeAccess);
            else if (choice.kind === "private") {
              // A board already on a random name is public already, so picking the row again only serves it.
              if (firstPick) askAccess(s, (access) => confirmPrivate(s, access));
              else void claimPrivate();
            } else if (choice.kind === "frizz") {
              // The one custom name there is to claim is the account's own username: a board already
              // serving it serves it again, and any other is asked before it claims.
              const own = claimNameForLogin(options.githubLogin?.() ?? null);
              if (!customNamesOffered() || (current?.claim !== undefined && current.claim === own)) void serveCurrent();
              // With no username to claim there is nothing to ask about yet: say so before the access question.
              else if (firstPick && own) askAccess(s, (access) => confirmUsername(s, access));
              else confirmUsername(s);
            } else openForm(choice.kind);
          };
          // While custom names are paused, the custom row is listed only for the board serving one, so moving
          // to any other setup takes away the one way back to it. On 2026-11-06 the maintainer's board left
          // colin.frizz.sh for a random name in two keystrokes, and only an edit to cloud.json undid it.
          const strands = current && kindOf(current) === "frizz" && !customNamesOffered() && !["frizz", "access", "device", "sign-out-all"].includes(choice.kind);
          if (strands) {
            screen = {
              name: "confirm",
              lines: [
                `Leave ${current.hostname}?`,
                "",
                ...wrap(`New custom subdomains are paused, so this menu cannot bring ${current.hostname} back once the board serves something else. The name is released 30 days after this board last served it.`),
              ],
              then: go,
              back: s,
            };
            paint();
            return "keep";
          }
          go();
          return "keep";
        }
        paint();
        return "keep";
      }
      // A form.
      if (key === ESC) {
        screen = { name: "menu", index: rowOf(s.kind) };
        paint();
        return "keep";
      }
      const field = s.fields[s.focus]!;
      if (ENTER.has(key)) {
        if (s.focus < s.fields.length - 1 && valueOf(field)) s.focus += 1;
        else void submit(s);
      } else if (key === TAB || key === DOWN) s.focus = (s.focus + 1) % s.fields.length;
      else if (key === SHIFT_TAB || key === UP) s.focus = (s.focus + s.fields.length - 1) % s.fields.length;
      else if (BACKSPACE.has(key)) field.value = field.value.slice(0, -1);
      else if (key.length === 1 && key >= " " && key !== "\x7f") field.value += key;
      // eslint-disable-next-line no-control-regex
      else if (!key.startsWith(ESC)) field.value += key.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
      paint();
      return "keep";
    },
    close() {
      if (!open) return;
      open = false;
      output.write(ALT_SCREEN_OFF);
      output.write(SHOW_CURSOR);
      // Back on the main screen, so a line written now lands under the readout rather than in the pane.
      if (changed) options.onClosedAfterChange?.(changed.config);
      changed = null;
    },
  };
}
