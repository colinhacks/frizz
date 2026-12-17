// A FILE'S IDENTITY, apart from its contents: the same path rewritten in place keeps it, a file replaced at
// that path (a rotated or recompressed transcript) does not. Its own module so a process that only stats
// files (the transcript search daemon) can compare identities without loading transcript.ts.

export function fileKeyOf(st: { dev: number; ino: number; birthtimeMs: number }): string {
  return `${st.dev}:${st.ino}:${Math.trunc(st.birthtimeMs)}`
}
