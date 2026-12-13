import type { AccountBackend } from "@frizz/shared"

// The exact CLI command that (re-)authenticates each provider. The sign-in card runs the sign-in itself
// (server backend/account-login.ts) and keeps this beneath it, copyable, for anyone who would rather use
// their own terminal. Verified against `claude auth --help` / `codex login --help`.
export const SIGN_IN_COMMAND: Record<AccountBackend, string> = {
  claude: "claude auth login",
  codex: "codex login",
}

// What the sign-in card asks of the person, which follows from how each provider ends its sign-in.
// Claude's page shows a code its CLI reads, so the card has a box for it. Codex takes nothing pasted: its
// page redirects to a listener on 127.0.0.1, which finishes the sign-in by itself when the card is open on
// the machine running Frizz, and anywhere else the card asks Codex for a device code instead, typed on
// that page. A ChatGPT account has to turn device codes on first, which is why the machine keeps the
// browser flow.
export const CLAUDE_CODE_FIELD = {
  label: "Sign-in code",
  placeholder: "Paste the code",
  hint: "Paste the code the page shows once you approve.",
}
export const CODEX_SIGN_IN_HINT = {
  browser: "The page finishes the sign-in by itself.",
  device: "Enter this code on that page. If it's refused, turn on device code login in ChatGPT's security settings.",
}

// Human label for each backend, for sign-in copy ("You're signed out of Claude").
export const PROVIDER_LABEL: Record<AccountBackend, string> = {
  claude: "Claude",
  codex: "Codex",
}

// What a dispatch may wait on a download for: the two runtimes a boot can leave for their first thread,
// and OpenCode and Antigravity, which Frizz fetches on their first thread where the machine has none.
export type DownloadingBackend = AccountBackend | "opencode" | "antigravity"
const DOWNLOAD_LABEL: Record<DownloadingBackend, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity" }

// The toast over a dispatch whose runtime is coming down, from what runtimes.ts reports. Undefined for
// everything but the download itself: resolving the package takes a moment and needs no words.
export function runtimeDownloadNote(backend: DownloadingBackend, progress: string | undefined): string | undefined {
  if (!progress?.startsWith("downloading")) return undefined
  const label = DOWNLOAD_LABEL[backend]
  const detail = progress.slice("downloading".length).replace(/^[, ]+/u, "")
  return detail ? `Downloading ${label}: ${detail}` : `Downloading ${label}…`
}

/** What `/login` on an OpenCode or Antigravity thread says: they sign in through their own CLI, run as
 *  `command` (the server's answer: the bare name, or the full path of the copy Frizz fetched). */
export function agentSignInNote(backend: "opencode" | "antigravity", command: string | undefined): string {
  return backend === "opencode"
    ? `OpenCode signs in through its own CLI: run \`${command ?? "opencode"} auth login\``
    : `Antigravity signs in through its own CLI: run \`${command ?? "agy"}\` and sign in there`
}

/** Ask the server how this machine runs OpenCode or Antigravity in a terminal, for agentSignInNote.
 *  Undefined when it cannot say, and the note falls back to the bare name. */
export async function agentCommand(
  api: { acpAgents(): Promise<Array<{ id: string; command: string }>>; antigravityModels(input: { installedOnly: true }): Promise<{ command?: string }> },
  backend: "opencode" | "antigravity",
): Promise<string | undefined> {
  try {
    if (backend === "opencode") return (await api.acpAgents()).find((agent) => agent.id === "opencode")?.command
    return (await api.antigravityModels({ installedOnly: true })).command
  } catch {
    return undefined
  }
}

// `/login` and `/logout` are FRIZZ-OWNED aliases for the typed provider account actions — they are
// intercepted at the composer submit boundary and NEVER sent to a thread as prompt text (a leading
// slash is not a stable provider command transport: live input is pasted into a TUI while a dead
// session resumes with the text as a positional prompt). Only the complete, exact input counts;
// "/login please" or any other "/word" remains an ordinary prompt — frizz does not confiscate syntax
// it cannot prove is a command.
export function parseAccountAlias(text: string): "login" | "logout" | null {
  const t = text.trim()
  if (t === "/login") return "login"
  if (t === "/logout") return "logout"
  return null
}
