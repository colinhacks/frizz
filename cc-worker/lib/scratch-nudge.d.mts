export function scratchNudge(call: {
  input: { agent_id?: unknown; agentId?: unknown; transcript_path?: unknown }
  projectDir: string
  sessionId: string | null
  env: Record<string, string | undefined>
}): string | null
