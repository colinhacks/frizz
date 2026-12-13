/**
 * `frizz status` asks the running board how this machine would fare once you leave it (away-check.ts)
 * over `POST /_frizz/control/away`, and prints the lines it gets back. The server writes every line, so
 * a new check or a reworded fix ships in a server release; the launcher only carries them to the
 * terminal. Token-bound like the launch route (launch-routing.ts): the answer names the login service,
 * the sleep settings and when Claude's sign-in lapses, which is this OS user's business alone.
 */

/** The request and the answer are versioned together; a launcher prints nothing for an answer it cannot read. */
export const AWAY_PROTOCOL = 1

/** Under `/_frizz`, beside the launch route. */
export const AWAY_ROUTE_PATH = "/control/away"

export interface AwayRouteRequest {
  protocol: typeof AWAY_PROTOCOL
  /** How the person runs the launcher, for the fixes that name it: `npx frizz`, `frizz` or `frizz-dev`. */
  command?: string
  /** Whether the terminal draws color. */
  color?: boolean
  /** The port the board answers on, which a tunnel or proxy has to forward to. The child serves on a private one. */
  port?: number
}

export interface AwayRouteAnswer {
  protocol: typeof AWAY_PROTOCOL
  lines: string[]
}

/** The launcher's own name, as a fix line may print it: a word or two of plain characters, nothing a terminal would act on. */
export function launcherCommand(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w@./-]+(?: [\w@./-]+)?$/u.test(value) && value.length <= 40 ? value : undefined
}

export function parseAwayRouteRequest(value: unknown): AwayRouteRequest | { error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "expected a JSON object" }
  const body = value as Record<string, unknown>
  if (body.protocol !== AWAY_PROTOCOL) return { error: `unsupported protocol ${String(body.protocol)}` }
  const command = launcherCommand(body.command)
  const port = Number.isInteger(body.port) && (body.port as number) > 0 && (body.port as number) <= 65_535 ? (body.port as number) : undefined
  return { protocol: AWAY_PROTOCOL, ...(command ? { command } : {}), ...(body.color === true ? { color: true } : {}), ...(port ? { port } : {}) }
}

const MAX_LINES = 60
const MAX_LINE = 600
// Color is the one escape a line may carry: an SGR sequence. Anything else that would move the cursor or
// rewrite the terminal is dropped, so a line can only ever print.
const SGR = /\x1b\[[0-9;]*m/gu
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/gu

/** What the launcher prints from an answer, or undefined when the answer is not one it can read. */
export function parseAwayRouteAnswer(value: unknown): string[] | undefined {
  if (!value || typeof value !== "object") return undefined
  const body = value as { protocol?: unknown; lines?: unknown }
  if (body.protocol !== AWAY_PROTOCOL || !Array.isArray(body.lines)) return undefined
  return body.lines
    .filter((line): line is string => typeof line === "string")
    .slice(0, MAX_LINES)
    .map((line) => {
      const kept: string[] = []
      let last = 0
      for (const match of line.matchAll(SGR)) {
        kept.push(line.slice(last, match.index).replace(CONTROL, ""), match[0])
        last = match.index + match[0].length
      }
      kept.push(line.slice(last).replace(CONTROL, ""))
      return kept.join("").slice(0, MAX_LINE)
    })
}
