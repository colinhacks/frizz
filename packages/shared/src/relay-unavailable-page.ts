/**
 * The page a browser gets from the relay instead of a board: when the computer behind a frizz.sh address is
 * not connected, when it is connected but did not answer, and when nobody has claimed the address at all.
 *
 * A failed load used to be a line of plain text. Nothing on it ran, and a board opened from the home screen
 * has no reload button, so the phone stayed on "The board did not answer" until the app was killed. Then it
 * was an unstyled page that reloaded itself, flashing white on every try with no sign it was trying.
 *
 * NOW IT CHECKS IN THE BACKGROUND AND RELOADS ONCE. A HEAD request to the board's `/` is answered 502/504 by
 * the relay while the computer is away, and by the board itself (a page, a sign-in redirect, a 401) once it
 * is back, so anything under 500 is "back" and only then does the page reload. The backoff is the one the
 * reloading page had (1s, doubling, to 30s, twelve tries, about five minutes), counted across reloads in
 * sessionStorage so a board that comes back and falls over again does not restart it. A check runs at once
 * when the page comes back into view, when the network returns, and on the button, which also restarts the
 * backoff once it has run out.
 *
 * WHAT IT SAYS IS ALREADY PUBLIC, AND NOTHING ELSE. The address, and whether it is claimed: the relay has
 * always answered an unclaimed name differently, and claiming a taken one fails. It never says when the
 * computer was last connected, which would tell anyone who knows the address when its owner's machine is
 * asleep or off, and never the owner, the machine, the version or a project. The relay's reason for a
 * timeout stays in the plain-text answer the app reads; it is not printed on the page.
 *
 * IT RUNS ON THE BOARD'S OWN ORIGIN, so it loads nothing from anywhere else: style, script and the logo are
 * inline, and RELAY_UNAVAILABLE_CSP lets in exactly those and a request back to this address. The style and
 * script are constants so the policy can name them by hash; what varies per answer rides in the markup.
 * `relay-unavailable-page.test.ts` fails when either changes without its hash.
 *
 * It says "this address", never "board": a frizz.sh address serves the whole Frizz on that computer, every
 * project on it, while a board is one project's view.
 */

/** The three answers the relay draws this page for. */
export type RelayUnavailableKind = "offline" | "not-answering" | "unclaimed"

/** The relay's answer for a name nothing is serving. Sent before anything is forwarded. */
export const RELAY_BOARD_OFFLINE_TEXT = "This Frizz board is not running right now."
/** The relay's answer for a board whose claim was replaced. Sent before anything is forwarded. */
export const RELAY_OWNERSHIP_CHANGED_TEXT = "This board recently changed ownership; please retry."
/**
 * The relay's plain-text answers that prove the request never reached the board, so a write answered with one
 * did not happen (web api/rpc.ts). "The board did not answer: …" is not one: it can follow a request the board
 * already took.
 */
export const RELAY_UNSENT_TEXTS: ReadonlySet<string> = new Set([RELAY_BOARD_OFFLINE_TEXT, RELAY_OWNERSHIP_CHANGED_TEXT])

/** The app icon at 132px (44px at 3x), WebP. Made with `sips -Z 132 icon-512.png` and `cwebp -q 80 -alpha_q 100`. */
const LOGO =
  "data:image/webp;base64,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"

/** The page's whole stylesheet. Dark is the default, the board's own palette, so a phone in dark mode sees no flash when the board loads. */
const STYLE =
  `:root{color-scheme:dark;--bg:#0d0e10;--fg:#e6e7e9;--muted:#8b8f96;--faint:#6b6f76;--border:#26282d;--panel:#15161a;` +
  `--accent:#e8b923;--accent-fg:#17130a;--off:#6b7078;--warn:#e0913a;--code:#1b1d22}` +
  `@media (prefers-color-scheme:light){:root{color-scheme:light;--bg:#f7f7f7;--fg:#292929;--muted:#606060;--faint:#7a7a7a;` +
  `--border:#dedede;--panel:#fff;--accent:#416896;--accent-fg:#fff;--off:#9a9a9a;--warn:#b8651a;--code:#ececec}}` +
  `*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}` +
  `body{margin:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;background:var(--bg);color:var(--fg);` +
  `font:15px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;` +
  `padding:0 max(24px,env(safe-area-inset-right)) 0 max(24px,env(safe-area-inset-left))}` +
  `main,footer{width:100%;max-width:26rem;margin:0 auto}` +
  `main{flex:1;display:flex;flex-direction:column;align-items:flex-start;padding:max(18vh,48px) 0 32px}` +
  `.mark{width:44px;height:44px;border-radius:10px;margin-bottom:28px}` +
  `.host{display:inline-flex;align-items:center;gap:8px;max-width:100%;margin-bottom:16px;padding:5px 11px 5px 10px;` +
  `border:1px solid var(--border);border-radius:999px;color:var(--muted);font:13px/18px ui-monospace,SFMono-Regular,Menlo,monospace}` +
  `.host span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}` +
  `.dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--off)}` +
  `[data-kind=not-answering] .dot{background:var(--warn)}[data-kind=unclaimed] .dot{background:none;box-shadow:inset 0 0 0 1.5px var(--off)}` +
  `h1{margin:0 0 8px;font-size:22px;line-height:1.25;font-weight:600;letter-spacing:-.015em;text-wrap:balance}` +
  `p{margin:0;color:var(--muted);text-wrap:pretty}` +
  `.status{display:flex;align-items:center;gap:12px;margin-top:24px;min-height:36px}` +
  // The 1px under the label centers its cap band in the box: 0.6px low without it, 0.1px with it, across
  // viewport heights (ink-align, 2026-12-02).
  `button{font:inherit;font-size:14px;font-weight:500;height:36px;padding:0 14px 1px;border-radius:8px;cursor:pointer;` +
  `border:1px solid var(--border);background:var(--panel);color:var(--fg)}` +
  `button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}` +
  `.tick{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums}` +
  // `translate` (not `transform`, which the spin animates) lifts the ring 0.6px onto the label's cap band:
  // ink-align read it 0.63px low beside 13px system-ui, dark and light (2026-12-02).
  `.spin{width:12px;height:12px;border-radius:50%;border:1.5px solid var(--border);border-top-color:var(--muted);translate:0 -.6px;animation:spin .9s linear infinite}` +
  `@keyframes spin{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){.spin{animation:none}}` +
  `.stopped{display:none;font-size:13px;color:var(--muted)}[data-state=stopped] .stopped{display:inline}[data-state=stopped] .tick{display:none}` +
  `[data-state=stopped] button{background:var(--accent);color:var(--accent-fg);border-color:transparent}` +
  `details{align-self:stretch;margin-top:32px;padding-top:16px;border-top:1px solid var(--border)}` +
  `summary{display:flex;align-items:center;gap:10px;font-size:14px;cursor:pointer;list-style:none}summary::-webkit-details-marker{display:none}` +
  // `translate` drops the chevron 0.55px onto the label's cap band; it read 0.56px high (2026-12-02).
  `summary::before{content:"";width:6px;height:6px;margin-left:2px;border:solid var(--muted);border-width:0 1.5px 1.5px 0;translate:0 .55px;transform:rotate(-45deg)}` +
  `details[open] summary::before{transform:translateY(-2px) rotate(45deg)}` +
  `details p{margin-top:8px;font-size:14px}` +
  `pre{margin:10px 0 0;padding:10px 12px;border-radius:8px;background:var(--code);color:var(--fg);font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;user-select:all}` +
  `footer{display:flex;justify-content:space-between;padding:20px 0 max(28px,env(safe-area-inset-bottom));font-size:12px;color:var(--faint)}` +
  `footer a{color:inherit;text-decoration:none}footer a:hover{color:var(--muted)}`

/**
 * The whole script. Static, so the policy can allow it by hash; a page with no button (an unclaimed
 * address) has nothing to retry and it stops at once. The count it reads back from sessionStorage is
 * anything this origin wrote there, so anything but a whole number of checks from the last two minutes
 * starts over: a count that is not a number makes every wait NaN, which setTimeout runs at once, and the
 * page would check in a tight loop.
 *
 * IT CHECKS `/`, NEVER THE PAGE'S OWN URL. That URL can be a sign-in link, `?frizz_code=…`, and a board on
 * frizz-server 0.15.67 or older redeems the code on a HEAD: the check spent it, and the reload that followed
 * read "This link was already used" (security review of colinhacks/frizz#161, 2026-12-02).
 */
const SCRIPT =
  `(()=>{const d=document,b=d.body,btn=d.getElementById("retry"),l=d.getElementById("tick-text");if(!btn||!l)return;` +
  `const k="frizz-relay-retry",now=Date.now();let s=null;try{s=JSON.parse(sessionStorage.getItem(k)||"null")}catch{}` +
  `let n=s&&Number.isInteger(s.n)&&s.n>=0&&now-s.at>=0&&now-s.at<120000?Math.min(s.n,12):0,timer=0,tick=0,due=0,busy=false;` +
  `const save=()=>{try{sessionStorage.setItem(k,JSON.stringify({n,at:Date.now()}))}catch{}};` +
  `const stop=()=>{clearTimeout(timer);clearInterval(tick)};` +
  `const show=()=>{l.textContent="Checking again in "+Math.max(1,Math.ceil((due-Date.now())/1000))+"s"};` +
  `const plan=()=>{stop();if(n>=12){b.dataset.state="stopped";return}b.dataset.state="waiting";` +
  `const wait=Math.min(30000,1000*2**n)*(0.75+Math.random()/2);due=Date.now()+wait;timer=setTimeout(check,wait);show();tick=setInterval(show,1000)};` +
  `const check=async()=>{if(busy)return;busy=true;stop();b.dataset.state="checking";l.textContent="Checking\\u2026";let back=false;` +
  `try{const r=await fetch("/",{method:"HEAD",cache:"no-store",redirect:"manual"});back=r.type==="opaqueredirect"||r.status<500}catch{}` +
  `n++;save();if(back){location.reload();return}busy=false;plan()};` +
  `btn.addEventListener("click",()=>{if(n>=12)n=0;check()});addEventListener("online",()=>check());` +
  `d.addEventListener("visibilitychange",()=>{if(d.visibilityState==="visible"&&!busy){stop();timer=setTimeout(check,300)}});plan()})()`

/** `'sha256-…'` of STYLE and SCRIPT, for RELAY_UNAVAILABLE_CSP. The test recomputes both. */
const STYLE_HASH = "sha256-ireoQILjZFlDBDklc3Q6TOtcv5J1+sqqQXcPbweSYSc="
const SCRIPT_HASH = "sha256-P3qwncNVpEl0kVsj95ckRx1M/3/fVV9hbfnUbnl7eTk="

/**
 * The Content-Security-Policy the relay sends with the page: its own style and script by hash, its inline
 * logo, a check back to this address, and nothing else. No form, no frame, no base, no other origin.
 */
export const RELAY_UNAVAILABLE_CSP =
  `default-src 'none'; style-src '${STYLE_HASH}'; script-src '${SCRIPT_HASH}'; img-src data:; connect-src 'self'; ` +
  `base-uri 'none'; form-action 'none'; frame-ancestors 'none'`

/**
 * Every header the page is served with, by the relay Worker and by the board's relay agent alike. Each built
 * its own list until 2026-12-02, and the agent's already lacked `nosniff`; with one list, the policy cannot
 * ride on one path and not the other.
 */
export function relayUnavailableHeaders(): Array<[string, string]> {
  return [
    ["content-type", "text/html; charset=utf-8"],
    ["cache-control", "no-store"],
    ["x-content-type-options", "nosniff"],
    ["content-security-policy", RELAY_UNAVAILABLE_CSP],
    ["referrer-policy", "no-referrer"],
  ]
}

/** Exposed for the test that pins the hashes. */
export const RELAY_UNAVAILABLE_INLINE = { style: STYLE, script: SCRIPT, styleHash: STYLE_HASH, scriptHash: SCRIPT_HASH }

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

const COPY: Record<RelayUnavailableKind, { headline: string; detail: string; retries: boolean; ownerHint: boolean }> = {
  offline: {
    headline: "Offline",
    detail: "The computer behind this address isn't running Frizz.",
    retries: true,
    ownerHint: true,
  },
  // The address is connected and the request failed: the relay timed out on it, the board's relay agent could
  // not reach Frizz on its own machine (a restart, usually), or the address changed owner under a minute ago
  // and the relay is still refusing the old one. Each passes by itself, and starting Frizz is not the fix, so
  // it retries and gives no owner hint.
  "not-answering": {
    headline: "Not answering",
    detail: "Frizz is connected but didn't answer.",
    retries: true,
    ownerHint: false,
  },
  // Nothing will ever appear here by waiting, so no retry.
  unclaimed: {
    headline: "This address isn't claimed",
    detail: "Check it for a typo.",
    retries: false,
    ownerHint: false,
  },
}

/** The page for `kind` at `host`, the hostname the visitor asked for. Serve it with relayUnavailableHeaders(). */
export function relayUnavailablePage(kind: RelayUnavailableKind, host: string): string {
  const copy = COPY[kind]
  // The countdown and the note that the checks have run out share one slot beside the button.
  const retry = copy.retries
    ? `<div class="status"><button type="button" id="retry">Check now</button>` +
      `<span class="tick" aria-hidden="true"><span class="spin"></span><span id="tick-text">Checking again soon</span></span>` +
      `<span class="stopped" role="status">Stopped checking automatically.</span></div>`
    : ""
  const hint = copy.ownerHint
    ? `<details><summary>Is this address yours?</summary><p>Start Frizz on the computer that claimed it:</p>` +
      `<pre>npx frizz</pre></details>`
    : ""
  return frizzAddressPage({
    host,
    title: copy.headline,
    kind,
    body: `<h1>${escapeHtml(copy.headline)}</h1><p>${escapeHtml(copy.detail)}</p>${retry}${hint}`,
    script: SCRIPT,
  })
}

/**
 * The frame every page at a frizz.sh address is drawn in: the logo, the address, a heading, and frizz.sh at
 * the foot. The relay draws the three above, and the launcher the one a browser that is not signed in gets
 * (server supervisor-pages.ts signedOutPage), so they are one page to whoever reloads from one to the other.
 *
 * `style` follows STYLE in the same element, so the relay's pages, whose policy names STYLE by hash, pass none.
 * `body` is markup, escaped by whoever wrote it.
 */
export function frizzAddressPage(page: { host: string; title: string; body: string; script: string; style?: string; kind?: RelayUnavailableKind }): string {
  const name = escapeHtml(page.host)
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<meta name="color-scheme" content="dark light"><meta name="referrer" content="no-referrer">` +
    `<meta name="theme-color" content="#0d0e10" media="(prefers-color-scheme: dark)">` +
    `<meta name="theme-color" content="#f7f7f7" media="(prefers-color-scheme: light)">` +
    `<title>${escapeHtml(page.title)} · ${name}</title><link rel="icon" href="${LOGO}"><style>${STYLE}${page.style ?? ""}</style></head>` +
    `<body${page.kind ? ` data-kind="${page.kind}"` : ""}><main>` +
    `<img class="mark" src="${LOGO}" alt="Frizz" width="44" height="44">` +
    `<div class="host"><span class="dot" aria-hidden="true"></span><span>${name}</span></div>` +
    `${page.body}</main>` +
    `<footer><a href="https://frizz.sh">frizz.sh</a></footer>` +
    `<script>${page.script}</script></body></html>`
  )
}
