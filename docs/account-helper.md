# Account helper

Frizz can call an account helper to list Claude or Codex accounts beside the quota gauge and switch accounts at a usage limit. Frizz holds no credentials; the helper signs the CLI in through the Keychain, `~/.claude/.credentials.json`, or `~/.codex/auth.json`.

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
  "ops": ["accounts", "handover"]
}
```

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

Valid `state` values are `ok`, `spent`, `reserved`, `needs-login`, and `error`. An `ok`, `spent` or `reserved` account shows the percentages in its `windows`, so send them in every state. `reserved` is for your helper's own use, such as keeping the last 5% of a week back: Frizz treats it like `ok`. Labels render as written, and `detail` and `renewsAt` appear when you point at the address, or tap the account on a phone. An `error` account that Frizz has read itself shows Frizz's numbers. Window keys match the gauge (`5h`, `weekly`, and so on); an account missing the gauge's window shows no percentage.

An account whose plan has no cap on a window can say so with the optional `unlimited` field, a list of window spans (`5h`, `weekly`), and leave that window out of `windows`: `"unlimited": ["5h"]` for a Claude plan with no five-hour limit. Without it, a missing window reads as one the helper could not read.

The optional `renewsAt` field is when the account's plan next renews, in unix seconds. Leave it out when the helper cannot tell.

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

The `window` field is `session`, `weekly`, `model` (with a `model` field naming it), or `unknown`. When the helper switches accounts, return `switched`:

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

## Behavior

Frizz uses the helper in the quota gauge and on usage limits:

- **Quota gauge.** The gauge's hover panel and the phone's Settings › Usage list every account with its `5h` and `weekly` windows side by side, mark the active one, and cache the list for one minute. A dash means that account's answer has no reading for that window, and `No limit` means the account lists that window's span in `unlimited` and carries no window for it (a window it does carry wins). A column no account reports, with a reading or as unlimited, is left out. A per-model cap such as `weekly-opus` counts as weekly only while that model is selected.
- **Usage limits.** Frizz requests a handover in the background. On `switched`, it restarts the thread in a fresh process under the new account, the thread picks up where it left off, and the transcript shows a "Weekly usage limit — switched account" line.
- **Model caps and resets.** A capped model requests a handover before Frizz steps the thread down to the next model. A limit whose window has already reset skips handover.

## Bounds and errors

One helper serves the whole Frizz server, so a shared limit triggers a single request across all projects:

- **Backoff.** After `none` or a failure, Frizz waits 5 minutes before asking again.
- **Rate cap.** At most 4 switches per provider per hour.
- **Post-switch grace.** A thread that hits the same limit after a switch (the same window and reset time, or within 10 minutes when the provider named no reset time) is treated as still on the old account and resumed without switching again.
- **Isolation.** The helper runs in its own process group with your environment minus Frizz's `FRIZZ_` variables. Frizz kills that group on timeout.
- **Fallback.** A non-zero exit, timeout, output over 1 MB, invalid JSON, or a malformed response is treated as no helper.
