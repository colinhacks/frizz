// The environment variables each agent CLI signs in with besides its own saved login, in one place. The
// server's sign-in gate (backend/auth-status.ts), its quota and network-block readers, and the launcher's
// `--away-check` (src/away-probes.ts) all read these lists, so a variable a provider adds is added once
// and none of them can call a machine signed out that the others call signed in. A leaf module: the
// launcher bundles it, so it imports nothing.

/** The Claude Code routes to a cloud provider instead of Anthropic's API. */
export const CLAUDE_CLOUD_PROVIDER_ENV = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"] as const

/** Everything Claude Code signs in with from the environment, a `claude setup-token` token included. */
export const CLAUDE_CREDENTIAL_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", ...CLAUDE_CLOUD_PROVIDER_ENV] as const

/** The keys Codex signs in with from the environment, before its `auth.json`. */
export const CODEX_CREDENTIAL_ENV = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"] as const
