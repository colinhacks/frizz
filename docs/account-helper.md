# Account helper

Frizz can call an account helper to list Claude or Codex accounts beside the quota gauge, switch accounts at a usage limit or when an account's plan has ended, switch to an account you pick, and start a Claude thread on an account of its own. Frizz holds no credentials; the helper signs the CLI in through the Keychain, `~/.claude/.credentials.json`, or `~/.codex/auth.json`.

## Configuration

Add `accountHelper` to `config.json` in Frizz's data folder: `~/.frizz/` if that folder exists, otherwise `$XDG_DATA_HOME/frizz/` when that variable is set, and otherwise `~/Library/Application Support/Frizz/` on macOS, `~/.local/share/frizz/` on Linux, or `%LOCALAPPDATA%\Frizz\Data\` on Windows.

```json
{
  "accountHelper": {
    "command": ["my-accounts", "frizz-helper"],
    "timeoutMs": 30000
  }
}
```

This setting lives only in machine config, so a cloned repo cannot name a command for Frizz to run. Pass `command` as an argv array with no shell; `timeoutMs` is optional (default `30000`, maximum `120000`).

## Choosing a thread's account

Every thread runs on the active account unless you turn this on:

```json
{
  "accountHelper": {
    "command": ["my-accounts", "frizz-helper"],
    "threadAccounts": true
  }
}
```

The model menu of a new thread then lists the accounts in its Claude Code heading, beside the gear. A worker picks one with a flag, and `frizzctl models claude` lists the names:

```sh
frizzctl spawn-thread --model opus --account research@example.com --prompt-file task.md
frizzctl spawn-child --model opus --account research@example.com --prompt-file task.md
```

The thread stays on that account until it's done. It needs a helper that answers [`session`](#session), and only Claude threads have the choice.

## Protocol

Each request spawns the command once, sends one JSON object on stdin, reads one JSON object from stdout, and expects exit code `0`. Every request carries `"protocol": 1`, and Frizz only calls providers and operations returned by `describe`.

### `describe`

Frizz calls `describe` first to see what the helper supports:

```json
{"op": "describe", "protocol": 1}
```

Return the helper name, providers, and operations:

```json
{
  "protocol": 1,
  "name": "my-accounts",
  "providers": ["claude", "codex"],
  "ops": ["accounts", "handover", "use", "session"],
  "handoverReasons": ["limit", "plan"]
}
```

`use` and `session` are optional. Without `use`, Frizz offers no "Use this account", and without `session` no thread can have an account of its own. `handoverReasons` lists the kinds of reason your `handover` understands. Leave it out and Frizz sends `limit` alone.

### `accounts`

Frizz requests one provider's accounts at a time:

```json
{"op": "accounts", "protocol": 1, "provider": "claude"}
```

Return the active account id, status, and usage windows:

```json
{
  "active": "work",
  "accounts": [
    {
      "id": "work",
      "label": "work@example.com",
      "state": "ok",
      "detail": "optional reason",
      "windows": [
        {"key": "5h", "label": "5h", "usedPercent": 12},
        {"key": "weekly", "label": "Weekly", "usedPercent": 31}
      ]
    }
  ]
}
```

Valid `state` values are `ok`, `spent`, `reserved`, `needs-login`, and `error`. An `ok`, `spent` or `reserved` account shows the percentages in its `windows`, so send them in every state. `reserved` is for your helper's own use, such as keeping the last 5% of a week back: Frizz treats it like `ok`. Labels render as written, and `detail` appears on hover. An `error` account that Frizz has read itself shows Frizz's numbers. Window keys match the gauge (`5h`, `weekly`, and so on); an account missing the gauge's window shows no percentage.

An account whose plan has no cap on a window can say so with the optional `unlimited` field, a list of window spans (`5h`, `weekly`), and leave that window out of `windows`: `"unlimited": ["5h"]` for a Claude plan with no five-hour limit. Without it, a missing window reads as one the helper could not read.

An `error` account whose plan has ended, or whose payment is past due, can say so with `"problem": "no-plan"`. Its row then reads "No active plan", and while it is the active account the gauge shows no reading instead of the last one Frizz took. Frizz ignores a `problem` it does not know.

### `handover`

When a thread hits a usage limit, Frizz asks the helper to switch accounts:

```json
{
  "op": "handover",
  "protocol": 1,
  "provider": "claude",
  "reason": {
    "kind": "limit",
    "window": "weekly",
    "at": "2026-12-02T10:00:00.000Z"
  }
}
```

When Claude refuses the account itself because its plan has ended or a payment is past due, and `handoverReasons` lists `plan`, the reason is `{"kind": "plan", "at": "2026-12-02T10:00:00.000Z"}`.

For a `limit`, the `window` field is `session`, `weekly`, `model` (with a `model` field naming it), or `unknown`. When the helper switches accounts, return `switched`:

```json
{
  "outcome": "switched",
  "active": {"id": "personal", "label": "personal@example.com"}
}
```

When no account can take over, return `none` with refusal reasons:

```json
{
  "outcome": "none",
  "refusals": [
    {"id": "personal", "label": "personal@example.com", "reason": "needs login"}
  ]
}
```

### `use`

When someone picks "Use this account", Frizz sends that account's id from `accounts`:

```json
{"op": "use", "protocol": 1, "provider": "claude", "id": "personal"}
```

Make it the active account and return `switched`, as for `handover`. When you can't, return `none` with a sentence saying why, which Frizz shows under the button as you wrote it:

```json
{"outcome": "none", "reason": "personal@example.com needs a sign-in"}
```

### `session`

Each time Frizz starts the process of a thread that has its own account, it asks for that account's sign-in:

```json
{"op": "session", "protocol": 1, "provider": "claude", "id": "research"}
```

Return a directory holding a `.credentials.json` for that account, and leave the active account alone:

```json
{
  "outcome": "ready",
  "account": {"id": "research", "label": "research@example.com"},
  "credentialDir": "/Users/me/.my-accounts/research"
}
```

Claude Code reads its sign-in and its MCP sign-ins from there, through `CLAUDE_SECURESTORAGE_CONFIG_DIR`. Settings, skills, and transcripts still come from `~/.claude`. Keep the access token in that file current while threads run, because Claude Code rereads it.

When you can't sign the account in, return `none`. Frizz starts nothing and shows your reason:

```json
{"outcome": "none", "reason": "the sign-in has expired"}
```

## Behavior

Frizz uses the helper in the quota gauge and on usage limits:

- **Quota gauge.** The gauge's hover panel and the phone's Settings › Usage list every account with its `5h` and `weekly` windows side by side, mark the active one, and cache the list for one minute. A dash means that account's answer has no reading for that window, and `No limit` means the account lists that window's span in `unlimited` and carries no window for it (a window it does carry wins). A column no account reports, with a reading or as unlimited, is left out. A per-model cap such as `weekly-opus` counts as weekly only while that model is selected.
- **Usage limits.** Frizz requests a handover in the background. On `switched`, it restarts the thread in a fresh process under the new account, the thread picks up where it left off, and the transcript shows a "Weekly usage limit — switched account" line.
- **Ended plans.** A thread Claude refuses because the account's plan has ended is handed over the same way, at once. Without a helper that can take over, the thread says there is no active plan, and continues by itself once Frizz can read the account's usage again: the plan was renewed, or another account signed in.
- **Use this account.** With `use`, each account in the gauge's panel and in the phone's Settings › Usage opens to a "Use this account" button. A switch shows in the gauge at once, and threads the old account stopped continue on the new one.
- **A thread's own account.** Such a thread never changes account. At a usage limit it waits for its own account's reset, and after an ended plan it waits for that plan to be renewed. Handovers and "Use this account" leave it where it is. A fork stays on the same account, and so does a child unless `--account` names another. Turning `threadAccounts` off hides the choice, and threads that already have an account keep it.
- **Model caps and resets.** A capped model requests a handover before Frizz steps the thread down to the next model. A limit whose window has already reset skips handover.

## Bounds and errors

One helper serves the whole Frizz server, so a shared limit triggers a single request across all projects:

- **Backoff.** After `none` or a failure, Frizz waits 5 minutes before asking again. Limits and ended plans wait separately.
- **Rate cap.** At most 4 switches per provider per hour. An account someone picks is not counted, and is never held back by this or by the wait above.
- **Post-switch grace.** A thread that hits the same limit after a switch (the same window and reset time, or within 10 minutes when the provider named no reset time) is treated as still on the old account and resumed without switching again. After an account someone picked, that covers any limit or ended plan within 10 minutes.
- **Isolation.** The helper runs in its own process group with your environment minus Frizz's `FRIZZ_` variables. Frizz kills that group on timeout.
- **Fallback.** A non-zero exit, timeout, output over 1 MB, invalid JSON, or a malformed response is treated as no helper.
