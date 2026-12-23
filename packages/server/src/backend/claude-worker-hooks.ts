// THE CHECKS FRIZZ RUNS AROUND EVERY COMMAND OF A CLAUDE WORKER, ANSWERED IN THIS PROCESS.
//
// Claude Code asks a hook before and after each tool call, and the worker plugin used to answer with
// `node <script>`: 120-160 ms of CPU to start Node, twice per command, for rules that take microseconds.
// On 2026-12-22 that was half to a whole core of the maintainer's Mac, 158 ms of delay before the median
// command and a second before one in twenty; two runs outlasted their timeout, and a guard that times out
// has let the command through. The agent host that holds the session is a Node process already, and the
// Agent SDK lets it answer a hook over the pipe it talks to Claude Code on, so nothing is started at all.
//
// EVERY CLAUDE THREAD ON THE MACHINE SHARES THAT PROCESS (agent-host-daemon.ts), so a check that is slow for one
// command is slow for all of them. A rule here answers in well under a millisecond and stays linear in the
// command, and what it reads from disk is bounded; bash-background-hook.test.ts times the rules on a long one.
//
// WHAT BELONGS HERE is any hook that fires per tool call or per message. The plugin's hooks.json keeps the
// rare ones (a session start, a compaction, a sub-agent launch), and agent-hook-cost.test.ts fails when one
// that fires around every command goes back to starting a process.
//
// THE RULES ARE NOT HERE. They are the plugin's own modules, the same ones its scripts run for the callers
// that can only run a command: hooks/bash-background.mjs (Codex) and lib/scratch-nudge.mjs (a plain
// `claude` in this repo). Being part of this bundle, they are as new as the host: a change to a rule
// reaches a live worker when it next starts, not when a newer Frizz boots beside it.
//
// Claude Code words an answer from here exactly as it words the same answer from a command hook, asks for a
// sub-agent's calls too, and keeps asking after a plugin reload (all measured on 2.1.357). One difference:
// `disableAllHooks` in a settings file turns a plugin's hooks off and leaves these on.
import { evaluateBashBackgroundHook } from "../../../../cc-worker/hooks/bash-background.mjs"
import { scratchNudge } from "../../../../cc-worker/lib/scratch-nudge.mjs"

import type { HookCallbackMatcher, HookInput, HookJSONOutput } from "@frizz/claude-agent-sdk-runtime"

export type ClaudeWorkerHookEvent = "PreToolUse" | "PostToolUse" | "UserPromptSubmit"
export type ClaudeWorkerHooks = Record<ClaudeWorkerHookEvent, HookCallbackMatcher[]>

/** What the plugin's hooks.json gives a hook, in seconds. */
const HOOK_TIMEOUT_S = 30

export function claudeWorkerHooks(options: {
  /** The worker's environment: the rules are inert without its FRIZZ_THREAD. */
  env: Record<string, string | undefined>
  /** What Claude Code hands a command hook as CLAUDE_PROJECT_DIR: the directory the session started in. */
  projectDir: string
  /** A rule threw. The call it was asked about goes ahead, as it does when a hook script crashes, and
   *  Claude Code writes nothing about it, so this is the only trace. */
  onFailure: (hook: string, event: ClaudeWorkerHookEvent, error: unknown) => void
}): ClaudeWorkerHooks {
  const { env, projectDir, onFailure } = options
  const answer = (hook: string, event: ClaudeWorkerHookEvent, rule: (input: HookInput) => HookJSONOutput) =>
    async (input: HookInput): Promise<HookJSONOutput> => {
      try {
        return rule(input)
      } catch (error) {
        onFailure(hook, event, error)
        return {}
      }
    }
  const nudge = (event: "PostToolUse" | "UserPromptSubmit") => ({
    timeout: HOOK_TIMEOUT_S,
    hooks: [answer("scratch-nudge", event, (input): HookJSONOutput => {
      const additionalContext = scratchNudge({ input, projectDir, sessionId: input.session_id, env })
      return additionalContext ? { hookSpecificOutput: { hookEventName: event, additionalContext } } : {}
    })],
  })
  return {
    PreToolUse: [{
      matcher: "Bash",
      timeout: HOOK_TIMEOUT_S,
      hooks: [answer("bash-background", "PreToolUse", (input) => evaluateBashBackgroundHook(input, env))],
    }],
    PostToolUse: [nudge("PostToolUse")],
    UserPromptSubmit: [nudge("UserPromptSubmit")],
  }
}
