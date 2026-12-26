// The explanations behind the "?" on the settings that live where they apply: the model picker's agent
// settings. One table, so a setting reads the same wherever it is surfaced.
export const SETTINGS_HELP = {
  permissionMode: "The permission mode new Claude Code threads in this project launch with. Auto: Claude Code's classifier reviews each action and refuses the ones it judges dangerous, and the worker carries on without them. What it will not decide becomes an approval card in the thread, denied after 5m if nobody answers. A classifier makes mistakes in both directions, so it is not a sandbox. Bypass launches the worker with --dangerously-skip-permissions: nothing waits on you and nothing is checked, and it is the only mode where a thread can have the server run a monitor for it. Takes effect on the next thread you dispatch; to change a thread that already exists, use the picker beside its model in the prompt box. New Codex threads start with full access and are unaffected, because Codex's sandbox has no network and would cut a worker off from Frizz.",
  promptCacheTtl: "How long a new Claude thread's prompt cache lasts. An hour costs twice the input price to write, and 5 minutes costs 1.25 times. An hour is usually cheaper overall: a thread often waits longer than 5 minutes between turns, and an expired cache is written again in full. Automatic leaves the choice to Claude Code, which picks an hour on a subscription. Takes effect on the next thread you dispatch and on a thread that resumes after its worker exited.",
  // One sentence per question an operator has before typing a prefix: what it does, what the command
  // must do, how it is parsed, when it applies, and the one guard it relaxes. The two differ only in
  // their example and in WHEN, because Codex's prefix wraps a shared process, not one worker.
  launchPrefixClaude: "A command each new Claude Code worker starts through, to bring your own secret injector, token proxy or sandbox. With op run --env-file .env -- here, a worker starts as op run --env-file .env -- claude, followed by Claude Code's own arguments. The command receives the worker's environment and must run the command that follows it, passing stdin and stdout through, and stay running until that command exits (exec does both). It is split into words the way a shell would split it, but not run in one: for variables or pipes, wrap it as sh -c '…' sh. Takes effect on the next thread you dispatch and on a thread that resumes after its worker exited; a running worker keeps how it was started. With a prefix set, Frizz dispatches even when it finds no Claude sign-in on this machine, since the prefix may supply the credentials.",
  launchPrefixCodex: "A command this project's Codex app-server, which its Codex threads share, starts through, to bring your own secret injector, token proxy or sandbox. With op run --env-file .env -- here, it starts as op run --env-file .env -- codex app-server, followed by its own arguments. The command receives the app-server's environment and must run the command that follows it, passing stdin and stdout through, and stay running until that command exits (exec does both). It is split into words the way a shell would split it, but not run in one: for variables or pipes, wrap it as sh -c '…' sh. After a change, Frizz restarts the app-server as soon as no Codex turn is running. With a prefix set, Frizz dispatches even when it finds no Codex sign-in on this machine, since the prefix may supply the credentials.",
} as const

// The line under each row of the Settings drawer and the phone's Settings sheet (SettingsParts.tsx). One
// clause, said where the setting is: these replaced the "?" tooltips the drawer carried until 2026-12-01,
// which a phone could not open, so its page explained nothing.
export const SETTINGS_DESCRIPTION = {
  github: "Read-only. The PR and issue watchers, the GitHub cards and the issue picker use it",
  githubSignedOut: "Signed out, so the PR and issue watchers are off",
  palette: "Recolors surfaces and text, in light and dark",
  threadWidth: "How wide a thread grows when the window has room",
  projectRail: "Every project down the left edge",
  wrapCode: "Long lines wrap instead of scrolling sideways",
  queueOrder: "Which waiting thread comes up first",
  queuePinnedThreads: "Show waiting threads in both Pinned and Queue",
  dictation: "A microphone in the prompt box that transcribes on this device, in Chrome and Edge",
  notifications: "When work needs you while this window is hidden",
  localFileOpener: "Where a local file opens. Markdown still opens in Frizz's reader",
  childThreads: "Workers can start threads that report back to them instead of to you",
  questionsRow: "Every open question in one list, from a row atop the sidebar or a switch atop a phone's Queue",
  threadLabels: "Label threads and filter by label",
  transcriptSearch: "Search finds threads by what was said in them, not only by their titles",
  interactivePages: "A page an agent links follows its rewrites, and can take your comments and edits",
  signOffFile: "New threads keep one sign-off up to date, instead of writing another each time",
} as const
