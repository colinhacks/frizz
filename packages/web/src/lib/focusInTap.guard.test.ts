import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import ts from "typescript"

// A FIELD PUT UP FOR TYPING IS FOCUSED INSIDE THE TAP (lib/focusInTap.ts). iOS raises its keyboard only for
// a focus made while the tap is being handled, so a `.focus(` made a frame later, on a timer, after a promise
// settles, after an `await`, or after a sheet's history pop (`dismiss(then)`, lib/backDismiss.ts) leaves the
// keyboard down. Five phone flows did that until 2026-12-01 (colinhacks/frizz#155 and its sweep).
//
// The scan reads every source file's syntax tree and finds each `.focus(` made from one of those places. The
// ones below bring up no field for typing on a phone (they restore focus to an opener, move it within a list,
// or answer a desktop key), so they may stay deferred. A new one either focuses in the tap, or earns its line
// here with the reason. It cannot see a callback defined in one place and handed to a timer in another.

const src = fileURLToPath(new URL("../", import.meta.url))
const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

const DEFERRING_CALLS = new Set(["requestAnimationFrame", "setTimeout", "queueMicrotask", "then", "catch", "finally", "dismiss"])

function calleeName(call: ts.CallExpression): string | undefined {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return callee.text
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text
  return undefined
}

/** Each `.focus(` the file makes outside the call stack of the event that asked for it, as `file:line`. */
function deferredFocuses(tree: ts.SourceFile): string[] {
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isFocus(node) && isDeferred(node)) {
      found.push(`${tree.fileName}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

// `.focus(`, and the helper that makes one: focusInTap called from a timer is the same late focus.
function isFocus(call: ts.CallExpression): boolean {
  const callee = call.expression
  return (ts.isPropertyAccessExpression(callee) && callee.name.text === "focus") || (ts.isIdentifier(callee) && callee.text === "focusInTap")
}

function isDeferred(focus: ts.CallExpression): boolean {
  for (let up: ts.Node = focus; up.parent; up = up.parent) {
    if (!ts.isArrowFunction(up) && !ts.isFunctionExpression(up) && !ts.isFunctionDeclaration(up) && !ts.isMethodDeclaration(up)) continue
    const call = up.parent
    if (ts.isCallExpression(call) && call.arguments.includes(up as ts.Expression) && DEFERRING_CALLS.has(calleeName(call) ?? "")) return true
    if (up.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) && awaitsBefore(up, focus.getStart())) return true
  }
  return false
}

function awaitsBefore(fn: ts.Node, position: number): boolean {
  let found = false
  const visit = (node: ts.Node) => {
    if (found || node.getStart() >= position) return
    // An await inside a nested function does not suspend this one.
    if (node !== fn && ts.isFunctionLike(node)) return
    if (ts.isAwaitExpression(node)) found = true
    else ts.forEachChild(node, visit)
  }
  ts.forEachChild(fn, visit)
  return found
}

// Deferred focuses that bring up no field for typing on a phone, counted per file so that a new one fails.
const NOT_A_FIELD: Record<string, { focuses: number; why: string }> = {
  "hooks/useThreadRename.ts": { focuses: 1, why: "a refused name reopens the editor after the server's answer, with no tap left" },
  "components/Composer.tsx": { focuses: 2, why: "the caret comes back once an upload settles, with no tap left" },
  "components/ContextMeter.tsx": { focuses: 1, why: "Enter on the dial moves focus to a button in its panel" },
  "components/FileViewerPanel.tsx": { focuses: 1, why: "⌘I, a desktop key, puts the caret after the new reference" },
  "components/InteractionCards.tsx": { focuses: 2, why: "a question card takes focus as a card, not as a field" },
  "components/NewThreadModal.tsx": { focuses: 1, why: "focus goes back to the button that opened the modal" },
  "components/ProjectGrid.tsx": { focuses: 1, why: "Alt+arrow moves a tile, and focus follows it" },
  "components/ProjectRail.tsx": { focuses: 1, why: "Alt+arrow moves a square, and focus follows it" },
  "components/QueueOpsSummary.tsx": { focuses: 1, why: "Enter on a count moves focus to a button in its panel" },
  "components/Sidebar.tsx": { focuses: 1, why: "Alt+arrow moves a pinned row, and focus follows it" },
  "components/ThreadPane.tsx": { focuses: 1, why: "the desktop pane hands the prompt box the caret it had" },
}

const files = globSync("**/*.{ts,tsx}", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx?$/.test(file) && !/fixture/.test(file))
  .map((file) => parse(file, readFileSync(`${src}/${file}`, "utf8")))

test("a field is focused inside the tap that brings it up", () => {
  const found: Record<string, number> = {}
  for (const tree of files) {
    const at = deferredFocuses(tree)
    if (at.length) found[tree.fileName] = at.length
  }
  const where = files.flatMap(deferredFocuses).join("\n  ")
  assert.deepEqual(found, Object.fromEntries(Object.entries(NOT_A_FIELD).map(([file, { focuses }]) => [file, focuses])), `deferred focuses:\n  ${where}`)
})

test("the scan sees a focus deferred every way it is written, and leaves one made in the tap", () => {
  const count = (code: string) => deferredFocuses(parse("x.tsx", code)).length
  assert.equal(count("requestAnimationFrame(() => ref.current?.focus())"), 1)
  assert.equal(count("window.setTimeout(() => { el.focus() }, 0)"), 1)
  assert.equal(count("queueMicrotask(function () { el.focus() })"), 1)
  assert.equal(count("save().then(() => el.focus())"), 1)
  assert.equal(count("save().finally(() => el.focus())"), 1)
  assert.equal(count("dismiss(() => field.focus())"), 1)
  assert.equal(count("async function go() { await save(); el.focus() }"), 1)
  assert.equal(count("requestAnimationFrame(() => rows.forEach((row) => row.focus()))"), 1)
  assert.equal(count("save().then(() => focusInTap(() => ref.current))"), 1)
  assert.equal(count("function onClick() { flushSync(() => setOpen(true)); el.focus() }"), 0)
  assert.equal(count("async function go() { el.focus(); await save() }"), 0)
  assert.equal(count("async function go() { const f = async () => { await x() }; el.focus() }"), 0)
  assert.equal(count("useEffect(() => { el.focus() }, [open])"), 0)
})
