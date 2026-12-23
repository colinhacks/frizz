// The packages the runtime bundle leaves external because each loads a native binary. An artifact build
// copies them, with everything they depend on, into its dependency cell (artifacts.ts), and
// scripts/build-runtime.mjs keeps them out of the bundle, as scripts/lib/package-build.mjs does for the
// `frizz` shell.
//
// @parcel/watcher ships each platform's binary as its own optional package, copied with the rest of its
// closure. It was one of three until the database moved to node:sqlite and sign-in moved off node-pty,
// both of which published every OS's prebuilds inside one package and needed a host filter there.
//
// A build reads this list out of the source it is building, like the other lists that describe that
// source (`readSourceBuildLists`, artifacts.ts).
export const RUNTIME_NATIVE_EXTERNALS = ["@parcel/watcher"] as const;
