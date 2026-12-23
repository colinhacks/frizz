#!/bin/sh
# The cheap front of bash-background.mjs, for a runtime that can only be handed a COMMAND to run before
# each shell call (Codex; a Claude worker's own daemon asks the rules in-process, claude-worker-hooks.ts).
# Starting Node costs 120-160 ms of CPU, on every command an agent runs, and most commands cannot be refused:
# a background job needs an `&` that is not half of `&&`, `>&`, `<&` or `&>`. So this looks for one in the
# whole hook payload and starts the rules only when it finds it.
#
# IT DECIDES NOTHING. The one answer it gives by itself is "no objection", for a payload the rules have
# nothing to object to; every refusal, and its wording, is bash-background.mjs's. `mayStartBackgroundJob`
# there states the same condition and is the first thing the rules ask, so a rule added for a command
# without such an `&` fails their own tests rather than being skipped here. bash-background-hook.test.ts
# holds the two together over the whole corpus.
#
# Matching the raw JSON is safe because JSON escapes none of `&`, `<`, `>`; a writer that does anyway
# (`\u0026`) is sent to the rules, and so is a payload that could not be read. Shell builtins and one `cat`,
# so it runs the same under macOS sh, dash and busybox.
LC_ALL=C
payload=$(cat) || payload=
case $payload in
  '' | *[!\&\<\>]\&[!\&\>]* | *\\u0026*) printf '%s' "$payload" | node "${0%/*}/bash-background.mjs" "$@" ;;
  *) printf '{}' ;;
esac
