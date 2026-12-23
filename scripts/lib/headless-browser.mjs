// THE ONE PLACE THIS REPO LAUNCHES A BROWSER TO AUTOMATE. Every script and every e2e test calls
// `launchHeadless()`; nothing else calls `puppeteer.launch`, and `scripts/browser-launch-policy.test.mjs`
// fails the suite if something does. Five decisions live here so that no call site can get them wrong.
//
// 1. THE BROWSER IS PUPPETEER'S `chrome-headless-shell`, NEVER THE INSTALLED GOOGLE CHROME.
//    An agent must not run the maintainer's real browser binary, on any profile (AGENTS.md § Agents
//    never launch the maintainer's real Chrome). The signed Google Chrome is the one program macOS lets
//    read the "Chrome Safe Storage" keychain item without asking, so that binary pointed at a COPY of
//    the real profile, with a debugging pipe attached, is a logged-in session nobody consented to.
//    `executablePath` and `channel` are therefore refused here rather than forwarded, and a
//    `PUPPETEER_EXECUTABLE_PATH` that names an installed Chrome is refused after launch.
//
// 2. IT IS THE HEADLESS SHELL RATHER THAN "NEW" HEADLESS, for two measured reasons.
//    · No Dock. `headless: "new"` (and `true`, the same thing since puppeteer 22) runs the full
//      "Google Chrome for Testing.app", which macOS registers as a foreground app before Chrome
//      demotes itself a few milliseconds later: the Dock opens a gap for a tile and closes it again.
//      Measured 2026-10-11 with `lsappinfo listen +all forever`: 187 of those in 40 minutes, 25 a
//      minute at the peak, from a dozen agents taking screenshots (maintainer). The shell is a bare executable
//      and registers as background-only from birth.
//    · It keeps drawing while the display sleeps. New headless stops producing frames then, and every
//      screenshot and rAF-polled wait hangs (headless-browser skill § 3b); the shell drew 6 of 6 in
//      the same test on 2026-10-05.
//    Same Chromium build either way — puppeteer downloads both — but NOT byte-identical pixels,
//    because the two composite differently. Measured 2026-10-11 against new headless: on
//    `composer-icons-fixture.html` at dsf 4, every element's box, colour and font matched exactly and
//    0.0065% of pixels differed by more than 8/255 (antialiased edges); a synthetic gradient +
//    backdrop-blur page differed that much in about 1%. The whole e2e suite agrees between the two.
//
// 3. THE PAGE SEES A DARK SYSTEM UNLESS TOLD OTHERWISE. Full Chrome followed macOS, which is Dark on
//    the maintainer's machine, so every shot and colour assertion here was written against dark. The
//    shell has no system appearance to follow and reports `prefers-color-scheme: light`, which turned
//    `agentRowIndicators.e2e.test.ts`'s failure red from (229, 83, 75) into the light theme's
//    (207, 34, 46). Pinning it makes a result independent of the machine that produced it. Pass
//    `colorScheme: "light"` for the other, or emulate per page with `page.emulateMediaFeatures`.
//
// 4. ONLY SO MANY RUN AT ONCE ON THIS MAC, across every project, because each busy one goes ahead of all
//    the ordinary work on it. The launch waits for a slot and says on stderr what it is waiting for;
//    lib/browser-slots.mjs has the number, the measurements behind it and why it cannot deadlock.
//
// 5. `close()` ENDS THE BROWSER. Puppeteer asks it to close and then waits for its process to exit, with
//    no limit, and on a busy Mac the headless shell often does not: its children are gone within half a
//    second and the empty process stays. Measured 2026-12-22, 8 closes of 8 took over six seconds, and
//    in ten minutes of everyone's browsers the stuck ones lasted up to 157s and were a quarter of all
//    browser time, with the script behind each one waiting too. SIGTERM does not end it. So it is killed
//    once it has had CLOSE_GRACE_MS, by when a temp profile holds nothing anyone will read.
//
// The flags are not where the CPU goes. Three real pages cost 1.40s of CPU with the set below and 1.38s
// to 1.51s with `--disable-gpu`, no software rasterizer, one raster thread or the real GPU (which also
// changes the pixels), measured 2026-12-22: software WebGL costs nothing on a page that draws none.
//
// `args` are ADDED to the base set, so a call site names only what is special about it:
//
//   const browser = await launchHeadless()
//   const browser = await launchHeadless({ protocolTimeout: 30_000, args: ["--disable-gpu"] })
//
// Puppeteer itself passes `--use-mock-keychain` (AGENTS.md § Never put a macOS keychain dialog on the
// maintainer's screen), a fresh temp profile per launch, and tears the profile down on close.
import puppeteer from "puppeteer"
import { takeBrowserSlot } from "./browser-slots.mjs"

const BASE_ARGS = ["--no-sandbox", "--force-color-profile=srgb"]
// Blink's PreferredColorScheme enum: 0 is dark, 1 is light. `--force-dark-mode` does nothing to the shell.
const COLOR_SCHEME_ARG = { dark: "--blink-settings=preferredColorScheme=0", light: "--blink-settings=preferredColorScheme=1" }
const CLOSE_GRACE_MS = 1_000
// A profile the caller named is read again later, so it gets time to be written out.
const KEPT_PROFILE_GRACE_MS = 10_000
const REFUSED = {
  executablePath: "the browser is puppeteer's chrome-headless-shell, never one you name",
  channel: "a channel is an INSTALLED Chrome",
  headless: "this launcher is headless-only; a window on the maintainer's screen is never necessary",
}

/** True for a Google Chrome installed on the machine, as opposed to a browser puppeteer downloaded. */
export function isInstalledChrome(executable) {
  return (
    /\/Google Chrome( Beta| Dev| Canary)?\.app\//.test(executable) ||
    /[\\/]Google[\\/]Chrome[^\\/]*[\\/]Application[\\/]chrome\.exe$/i.test(executable) ||
    /\/google-chrome[^/]*$/.test(executable)
  )
}

/** Make `close()` kill the browser's process group when it has not exited `graceMs` after being asked to. */
export function endOnClose(browser, graceMs) {
  const close = browser.close.bind(browser)
  const { pid } = browser.process()
  browser.close = async () => {
    const kill = setTimeout(() => {
      try {
        process.kill(process.platform === "win32" ? pid : -pid, "SIGKILL")
      } catch {
        // It exited in the meantime.
      }
    }, graceMs)
    try {
      await close()
    } finally {
      clearTimeout(kill)
    }
  }
}

// A browser test waits for its slot HERE, as the file loads, and keeps it until the file ends. No test has
// started then, so the wait is not charged to a test's own timeout.
if (/\.e2e\.test\.ts$/.test(process.argv[1] ?? "") && Object.keys(process.env).some((name) => /^FRIZZ_\w*_E2E_URL$/.test(name))) await takeBrowserSlot()

/** @param {Omit<import("puppeteer").LaunchOptions, "executablePath" | "channel" | "headless"> & { colorScheme?: "dark" | "light" }} [options] */
export async function launchHeadless({ args = [], colorScheme = "dark", ...options } = {}) {
  for (const [key, why] of Object.entries(REFUSED)) {
    if (key in options) throw new Error(`launchHeadless: \`${key}\` is not accepted — ${why}. See scripts/lib/headless-browser.mjs.`)
  }
  if (!(colorScheme in COLOR_SCHEME_ARG)) throw new Error(`launchHeadless: colorScheme must be "dark" or "light", not ${JSON.stringify(colorScheme)}`)
  const slot = await takeBrowserSlot()
  let browser
  try {
    browser = await puppeteer.launch({ ...options, headless: "shell", args: [...BASE_ARGS, COLOR_SCHEME_ARG[colorScheme], ...args] })
  } catch (error) {
    slot.release()
    throw error
  }
  slot.heldBy(browser.process().pid)
  browser.process().once("exit", slot.release)
  endOnClose(browser, options.userDataDir || args.some((arg) => arg.startsWith("--user-data-dir")) ? KEPT_PROFILE_GRACE_MS : CLOSE_GRACE_MS)
  const executable = browser.process().spawnfile
  if (isInstalledChrome(executable)) {
    await browser.close()
    throw new Error(`launchHeadless: refusing to drive the installed Chrome at ${executable} — unset PUPPETEER_EXECUTABLE_PATH. See scripts/lib/headless-browser.mjs.`)
  }
  return browser
}
