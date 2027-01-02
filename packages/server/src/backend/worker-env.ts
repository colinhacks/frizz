// THE one rule for what a dispatched worker's process environment contains: everything frizz itself was
// started with, MINUS frizz's own control-plane variables. One module, used by every transport, because
// the thing this replaced was three independent ALLOWLISTS that had already drifted apart.
//
// ── WHY THIS IS A DENYLIST NOW ─────────────────────────────────────────────────────────────────
// Until 2026-08-02 each transport curated its own allowlist of variables to forward: ENV_ALLOWLIST
// (claude broker, 16 keys), EXPLICIT_CLAUDE_ENV_KEYS (the SDK layer, which THREW on anything else) and
// CODEX_APP_SERVER_ENV_KEYS (~35 keys). The stated rationale was that an agent's tool subprocesses
// inherit its environment, so forwarding host secrets broadens agent authority.
//
// That reasoning does not survive contact with what an agent can already do. A worker has a shell and
// full filesystem read: anything in the environment worth stealing is also sitting in ~/.aws/credentials,
// ~/.config/gh/hosts.yml or ~/.npmrc. Withholding GITHUB_TOKEN from a process that can run
// `gh auth token` is not a boundary.
//
// Meanwhile the cost was real and had already produced a defect. The three lists diverged: HTTP_PROXY,
// HTTPS_PROXY, NO_PROXY and SSL_CERT_FILE reached a CODEX worker and not a CLAUDE one, so behind a
// corporate proxy the same task succeeded or failed depending on which backend the operator picked.
// Neither list carried SSH_AUTH_SOCK (no ssh-agent, so no git over SSH), NODE_EXTRA_CA_CERTS (custom
// CAs), or any toolchain variable — NVM_DIR, GOPATH, CARGO_HOME, JAVA_HOME, PYENV_ROOT — so a build run
// inside a worker could behave differently from the identical build in the operator's own shell, for
// reasons nothing in the logs would explain. Every new variable also cost two edits in two files.
//
// t3code, the closest comparable tool (a GUI wrapping the same provider CLIs), passes process.env
// through verbatim and merges user overrides on top — see mergeProviderInstanceEnvironment. So does
// essentially every other developer tool. Matching that is the least-surprise behavior: if you export
// something before launching frizz, your agents see it.
//
// ── WHAT IS STILL DENIED, AND WHY ──────────────────────────────────────────────────────────────
// Frizz's OWN variables, by the `FRIZZ_` prefix. These are control plane, not developer environment:
//   · FRIZZ_AGENT_HOST / FRIZZ_CODEX_APP_SERVER_DAEMON carry a daemon's entire config as JSON,
//     including socket paths and the record path it publishes to.
//   · FRIZZ_LAUNCH_OWNER_TOKEN, FRIZZ_SERVER_LOCK and the FRIZZ_LAUNCH_* set are the launch identity that
//     decides which server owns which project.
//   · FRIZZ_THREAD / FRIZZ_PERM_DIR / FRIZZ_NATIVE_ASK / FRIZZ_PERM_POLICY are what the cc-worker hooks
//     gate on. A worker dispatched to work ON frizz would otherwise inherit the SERVER's values and the
//     hooks would read another thread's identity.
// Denying the whole prefix rather than a hand-kept list is deliberate: it is the same "cannot drift"
// property the allowlists failed to hold, pointing the other way. The handful of FRIZZ_ variables a
// worker genuinely needs are re-added explicitly afterwards, because every caller merges its own
// `workerEnv` ON TOP of this (see the broker's `env:` and the bridge's `attach`).
//
// This is NOT a secrets boundary and must not be described as one. It keeps frizz's plumbing out of a
// worker's environment; it does not keep the operator's credentials out, and it never could.
const FRIZZ_INTERNAL_PREFIX = "FRIZZ_"

// Names the directory one Claude Code process reads its sign-in from, in its Keychain item for that
// directory or in `.credentials.json` there. Settings, skills and transcripts stay where they were.
const CLAUDE_CREDENTIAL_DIR = "CLAUDE_SECURESTORAGE_CONFIG_DIR"
// What Claude Code uses ahead of any sign-in it has stored.
const CLAUDE_CREDENTIAL_OVERRIDES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]

/**
 * `env` for a Claude Code process that runs as one named account (account-helper.ts), whose sign-in is in
 * `credentialDir`. A key or token the operator exported would outrank that sign-in, and the thread would run
 * as somebody else without a word, so those go. A `claude` the worker starts itself inherits the account.
 */
export function onNamedAccount(env: Record<string, string>, credentialDir: string): Record<string, string> {
  const out: Record<string, string> = { ...env, [CLAUDE_CREDENTIAL_DIR]: credentialDir }
  for (const key of CLAUDE_CREDENTIAL_OVERRIDES) delete out[key]
  return out
}

/** Whether `key` is one of frizz's own control-plane variables — the only thing a worker does not
 *  inherit. Exported so the transports and their tests share one predicate rather than three. */
export function isFrizzInternalEnvKey(key: string): boolean {
  return key.startsWith(FRIZZ_INTERNAL_PREFIX)
}

/**
 * The environment a daemon of Frizz's own starts from: this process's, without the mark that says which thread
 * a process belongs to. A server started from an agent's shell carries that agent's `FRIZZ_THREAD`. A daemon
 * that kept it would be that thread's to the orphan reaper (orphan-reaper.ts), which ends what a thread leaves
 * behind once its agent is gone: the agent host, with every thread's turn in it, soon after the thread that
 * started the server went to sleep.
 */
export function daemonEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { FRIZZ_THREAD: _tag, ...env } = source
  return env
}

/** The environment a dispatched worker starts from: `source` (frizz's own process env by default) with
 *  frizz's control-plane variables removed and undefined values dropped. Callers merge their per-thread
 *  `workerEnv` on top — that is what puts the FRIZZ_ variables a worker DOES need back, with this
 *  thread's values rather than the server's. */
export function inheritWorkerEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || isFrizzInternalEnvKey(key)) continue
    // A server started from the shell of a thread on a named account carries that thread's account
    // (account-helper.ts). Set by the operator instead, it is theirs and passes through like the rest.
    if (key === CLAUDE_CREDENTIAL_DIR && source.FRIZZ_THREAD) continue
    env[key] = value
  }
  return env
}
