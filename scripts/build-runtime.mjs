// Invoked through Nub by artifacts.ts. Keeping the esbuild API in a tiny Node entry avoids asking
// Nub to execute esbuild's platform binary as though it were JavaScript, while retaining Nub's
// source-loader/runtime contract for the build itself.
import { basename, dirname, join } from "node:path";
import { build } from "esbuild";

const [output, ...daemonEntries] = process.argv.slice(2);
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
  external: ["better-sqlite3", "@parcel/watcher", "vite"],
  logLevel: "silent",
};

await build({ ...shared, entryPoints: ["src/index.ts"], outfile: output });

// Detached daemons are spawned as their OWN `node <file>` process, so each needs a real file beside
// the bundle — an import edge is not enough. See packages/server/src/detached-daemons.ts, which owns
// this list and whose resolver looks for exactly these names. artifacts.ts asserts they landed.
for (const entry of daemonEntries) {
  await build({
    ...shared,
    // Small, as a release bundles them (DAEMON_BUILD_OPTIONS in scripts/lib/package-build.mjs says why).
    minifyWhitespace: true,
    charset: "ascii",
    entryPoints: [entry],
    outfile: join(dirname(output), basename(entry).replace(/\.ts$/, ".js")),
  });
}
