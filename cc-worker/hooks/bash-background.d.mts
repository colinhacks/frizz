export const BACKGROUND_JOB_REFUSAL: string
export function hasEscapingBackgroundJob(raw: unknown): boolean
export function mayStartBackgroundJob(text: string): boolean
export function evaluateBashBackgroundHook(
  input: unknown,
  env?: Record<string, string | undefined>,
  runtime?: { codex?: boolean },
): { hookSpecificOutput?: { hookEventName: "PreToolUse"; permissionDecision: "deny"; permissionDecisionReason: string } }
export function isDirectHookExecution(argv1: unknown, moduleUrl: string, realpath?: (path: string) => string): boolean
