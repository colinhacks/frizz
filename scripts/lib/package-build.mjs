// How the two registry artifacts are bundled (scripts/build-package.mjs writes them). The options
// live here, apart from the script that empties and fills `dist/`, so a test can bundle the shell in
// memory exactly as a release does and then start it (scripts/build-package.test.mjs).
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import reylo from "reylo/esbuild"
import { RUNTIME_NATIVE_EXTERNALS } from "../../src/runtime-native-externals.ts"

export const WORKSPACE = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

/** The stable shell is this one file. */
export const SHELL_ENTRIES = { "frizz.js": "src/production.ts" }

/** The server's control-plane child. Its detached daemons are bundled beside it (build-package.mjs). */
export const SERVER_CHILD_ENTRY = { "dev-child.js": "packages/server/src/dev-child.ts" }

const common = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22.13",
  absWorkingDir: WORKSPACE,
  // `require` for the CommonJS a bundle carries, resolved from where the bundle is installed.
  banner: {
    js: 'import { createRequire as __frizzCreateRequire } from "node:module"; const require = __frizzCreateRequire(import.meta.url);',
  },
  logLevel: "silent",
  // Turns each .sql import into the query it runs, typed and checked as the bundle is built.
  plugins: [reylo()],
}

// The shell installs nothing. It may name a native package and Vite only in an `import()` it never runs.
export const SHELL_BUILD_OPTIONS = { ...common, external: [...RUNTIME_NATIVE_EXTERNALS, "vite"] }

// THE SERVER CARRIES THE WATCHER'S JAVASCRIPT. `@parcel/watcher` is not external here, so its loader
// and the four packages that loader needs (picomatch, is-glob, is-extglob, detect-libc) are bundled at
// the versions this workspace's lockfile holds. What is left for the user's machine to install is the
// platform's binary, which the loader asks for by name (`@parcel/watcher-darwin-arm64`, …) through
// the banner's `require`, and which packages/server-release/package.json pins exactly.
//
// Until 2026-11-10 the watcher was external and `frizz-server` depended on it, so every install and
// every update resolved four semver ranges (`picomatch ^4.0.3`, …) on the user's machine, with the
// launcher's `--min-release-age=0` lifting their release-age guard for all of it.
//
// `*.node` stays external: the loader's fallbacks name a locally built binary by path, inside a `try`.
export const SERVER_BUILD_OPTIONS = { ...common, external: ["vite", "*.node"] }

// THE DAEMONS ARE BUNDLED SMALL, because each running one keeps its whole source in memory. V8 stores a
// source as one byte a character only while every character fits in Latin-1, and as two otherwise: 44
// characters of dashes and arrows, nearly all in comments, doubled the Claude broker's 1.6 MB when there was
// one of those per thread. So comments and whitespace go and what is left is escaped to ASCII, which took
// that broker from 3.3 MB to 1.3. Names stay, for the stack traces a dying daemon leaves in its record.
export const DAEMON_BUILD_OPTIONS = { ...SERVER_BUILD_OPTIONS, minifyWhitespace: true, charset: "ascii" }

// FILES A RELEASE CARRIES ONLY BECAUSE A LAUNCHER LOOKS FOR THEM. An installed `frizz` refuses a server
// release that lacks the files it knew of when IT was released (`validateServerGeneration` in src/server-release.ts),
// and most machines keep their launcher for many server releases. Until 2026-12-22 each Claude thread ran in
// a `claude-agent-broker.js` of its own; agent-host-daemon.js runs them all now, and nothing starts this one.
export const LAUNCHER_REQUIRED_STUBS = {
  "claude-agent-broker.js": `throw new Error("Nothing runs this file. It is here because older Frizz launchers look for it; see agent-host-daemon.js.")\n`,
}
