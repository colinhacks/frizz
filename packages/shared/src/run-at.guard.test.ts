import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import ts from "typescript"

// A TIMER ARMED FOR A CLOCK INSTANT GOES THROUGH `runAt` (run-at.ts), whose header has the three bugs
// behind this. A delay worked out by subtraction (`at - Date.now()`, `deadline - now`, `MARK - elapsed`)
// is a timer aimed at an instant, and a bare one can wake before the clock reads it: whatever then asks
// the clock "is it due?" hears no. This fails on every such timer outside the sites below, each of which
// was read and is safe for the reason given. A new one belongs in `runAt`; if it truly cannot be, add it
// here with the reason it survives an early wake.
//
// The other shape of the same bug is not caught: a timer whose firing is later compared with a measured
// duration (colinhacks/frizz#118, the stuck-close warning against a `performance.now()` sum). Its delay
// is a constant, so nothing here can tell it apart from a plain timeout.

const SAFE: Record<string, string> = {
  "packages/server/src/board.ts armSnoozeWake": "pads the delay by 1ms, and its wake re-assembles the board on a fresh clock, which re-arms for what is left",
  "packages/server/src/board.ts refreshSoon": "a throttle: its wake refreshes whatever the clock reads",
  "packages/server/src/dev-supervisor.ts checkProgress": "a poll that re-checks both deadlines on every wake and re-arms until one has passed",
  "packages/server/src/runtimes.ts downloadTarball": "a backoff loop that re-checks `Date.now() < until` after every wake",
  "packages/server/src/tailer.ts nudge": "a throttle: its wake runs the tick whatever the clock reads",
  "packages/web/src/components/ChatView.tsx useBashDuration": "aligns a once-a-second tick to the second; the tick reads the clock and acts whatever it says",
}

const repo = fileURLToPath(new URL("../../../", import.meta.url))
const files = globSync("{packages/server/src,packages/web/src,packages/shared/src,src}/**/*.{ts,tsx}", { cwd: repo })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx?$/.test(file) && !/-fixture\.tsx$/.test(file) && file !== "packages/shared/src/run-at.ts")

const subtracts = (node: ts.Node): boolean =>
  (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.MinusToken) || (ts.forEachChild(node, (child) => subtracts(child) || undefined) ?? false)

/** The name a reader would look for: the nearest named function, method or variable holding a function. */
function enclosingName(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at) || ts.isFunctionExpression(at)) && at.name) return at.name.getText()
    if ((ts.isVariableDeclaration(at) || ts.isPropertyAssignment(at)) && at.initializer && (ts.isArrowFunction(at.initializer) || ts.isFunctionExpression(at.initializer))) return at.name.getText()
  }
  return "<top level>"
}

/** What a name was set to inside the function holding `from`: `const delay = next - now`, `now = Date.now()`. */
function assignedTo(name: string, from: ts.Node): ts.Node[] {
  let scope: ts.Node | undefined = from.parent
  while (scope && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent
  const found: ts.Node[] = []
  const look = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === name && node.initializer) found.push(node.initializer)
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && node.left.getText() === name) found.push(node.right)
    ts.forEachChild(node, look)
  }
  if (scope) look(scope)
  return found
}

/** The delay as written, or what the variable holding it was set to. */
const delayExpressions = (delay: ts.Expression): ts.Node[] => (ts.isIdentifier(delay) ? assignedTo(delay.text, delay) : [delay])

/** Whether an expression reads a clock (`Date.now()`, `performance.now()`, an injected `now()`), itself or
 *  through a variable set in the same function. A backoff that subtracts a retry count reads none. */
function readsClock(node: ts.Node, depth = 2): boolean {
  if (ts.isCallExpression(node) && /(^|\.)now$/.test(node.expression.getText())) return true
  if (depth > 0 && ts.isIdentifier(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && assignedTo(node.text, node).some((value) => value !== node && readsClock(value, depth - 1))) return true
  return ts.forEachChild(node, (child) => readsClock(child, depth) || undefined) ?? false
}

const aimed = (delay: ts.Expression): boolean => delayExpressions(delay).some((expression) => subtracts(expression) && readsClock(expression))

function aimedTimers(): Map<string, string> {
  const sites = new Map<string, string>()
  for (const file of files) {
    const text = readFileSync(`${repo}/${file}`, "utf8")
    if (!/set(Timeout|Interval)/.test(text)) continue
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && /(^|\.)set(Timeout|Interval)$/.test(node.expression.getText()) && node.arguments[1] && aimed(node.arguments[1])) {
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
        sites.set(`${file} ${enclosingName(node)}`, `${file}:${line}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return sites
}

test("a timer aimed at a clock instant goes through runAt", () => {
  const sites = aimedTimers()
  const unsafe = [...sites].filter(([key]) => !(key in SAFE)).map(([, where]) => where)
  assert.deepEqual(unsafe, [], `arm these through runAt (@frizz/shared), which re-arms until the clock agrees: ${unsafe.join(", ")}`)
})

test("every site the guard lets through is still there", () => {
  const sites = aimedTimers()
  const gone = Object.keys(SAFE).filter((key) => !sites.has(key))
  assert.deepEqual(gone, [], "drop these from SAFE in run-at.guard.test.ts: the timer moved or went")
})

test("the guard sees a clock through a variable, and passes a constant delay and a retry backoff", () => {
  const source = ts.createSourceFile("probe.ts", [
    "function aimed(next: number) { const delay = next - Date.now(); setTimeout(() => {}, delay) }",
    "function plain() { const delay = 250; setTimeout(() => {}, delay) }",
    "function backoff(failures: number) { const delay = Math.min(1000 * 2 ** (failures - 1), 15_000); setTimeout(() => {}, delay) }",
    "function lagged(next: number) { const at = now(); setTimeout(() => {}, next - at + 1) }",
  ].join("\n"), ts.ScriptTarget.Latest, true)
  const verdicts: Record<string, boolean> = {}
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText() === "setTimeout") verdicts[enclosingName(node)] = aimed(node.arguments[1]!)
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.deepEqual(verdicts, { aimed: true, plain: false, backoff: false, lagged: true })
})
