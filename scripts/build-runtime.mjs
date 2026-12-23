// Invoked through Nub by artifacts.ts. Keeping the esbuild API in a tiny Node entry avoids asking
// Nub to execute esbuild's platform binary as though it were JavaScript, while retaining Nub's
// source-loader/runtime contract for the build itself.
import { basename, dirname, join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { DETACHED_DAEMON_ENTRIES } from "../packages/server/src/detached-daemons.ts";
import { RUNTIME_NATIVE_EXTERNALS } from "../src/runtime-native-externals.ts";

const [output, ...callerEntries] = process.argv.slice(2);
if (!output) throw new Error("usage: build-runtime.mjs <outfile> [detached-daemon-entry...]");

const shared = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node26",
  // Some bundled dependencies (including ws) retain CommonJS dynamic `require()` calls for
  // Node built-ins. In an ESM bundle esbuild otherwise installs a throwing require shim. Give
  // that shim a real, bundle-relative CommonJS resolver while preserving ESM/import.meta.
  banner: {
    js: 'import { createRequire as __frizzCreateRequire } from "node:module"; const require = __frizzCreateRequire(import.meta.url);',
  },
  external: ["better-sqlite3", ...RUNTIME_NATIVE_EXTERNALS, "vite"],
  logLevel: "silent",
};

await build({ ...shared, entryPoints: ["src/index.ts"], outfile: output });

// Detached daemons are spawned as their OWN `node <file>` process, so each needs a real file beside
// the bundle — an import edge is not enough. See packages/server/src/detached-daemons.ts, which owns
// this list and whose resolver looks for exactly these names. artifacts.ts asserts they landed.
//
// This source's own entries always, whatever the caller names. The caller is the RUNNING launcher, and
// one from before 2026-12-23 passes the list it was built with, so an update from it would leave out any
// daemon added since. Its own entries are still built, because it checks that those landed. One
// this source has since deleted is a stub: nothing here starts it, and a build error would refuse the update.
for (const entry of new Set([...DETACHED_DAEMON_ENTRIES, ...callerEntries])) {
  const outfile = join(dirname(output), basename(entry).replace(/\.ts$/, ".js"));
  if (!DETACHED_DAEMON_ENTRIES.includes(entry) && !existsSync(entry)) {
    writeFileSync(outfile, `throw new Error("Nothing runs this file. It is here because an older Frizz launcher looks for it.")\n`);
    continue;
  }
  await build({
    ...shared,
    // Small, as a release bundles them (DAEMON_BUILD_OPTIONS in scripts/lib/package-build.mjs says why).
    minifyWhitespace: true,
    charset: "ascii",
    entryPoints: [entry],
    outfile,
  });
}
