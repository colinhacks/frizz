import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import ts from "typescript"

// EVERY ELEMENT THAT GROWS WITH ITS TEXT IS MEASURED THROUGH fitTextareaHeight (lib/textareaHeight.ts). Collapsing
// one in place to measure it lays out the page around it at the collapsed size, and that moved the transcript
// under a reader at its bottom on every keystroke (composerGrowTail.e2e.test.ts).
//
// What it looks for is the measurement, not the reset: a collapse — `x.style.height = "auto"`, or `"0px"` / `"0"`
// (the transcript's comment box did that) — followed, in the same function, by a read of `x.scrollHeight`. A
// height put back to `auto` and left there measures nothing, and is fine.

const src = fileURLToPath(new URL("../", import.meta.url))

const COLLAPSES = new Set(["auto", "0", "0px"])

/** `x.style.height = "auto"` (or `"0px"`, `"0"`) → the text of `x`; anything else → null. */
function collapsed(node: ts.Node, tree: ts.SourceFile): string | null {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null
  if (!ts.isStringLiteralLike(node.right) || !COLLAPSES.has(node.right.text)) return null
  const height = node.left
  if (!ts.isPropertyAccessExpression(height) || height.name.text !== "height") return null
  const style = height.expression
  if (!ts.isPropertyAccessExpression(style) || style.name.text !== "style") return null
  return style.expression.getText(tree)
}

/** The places in a file that collapse an element and then read its scrollHeight in the same function. */
function measuresByCollapsing(file: string, text: string): string[] {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found: string[] = []
  const visit = (node: ts.Node) => {
    const target = collapsed(node, tree)
    if (target !== null) {
      let scope: ts.Node = node
      while (scope.parent && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent
      let reads = false
      const look = (inner: ts.Node) => {
        if (reads) return
        if (inner.pos >= node.end && ts.isPropertyAccessExpression(inner) && inner.name.text === "scrollHeight" && inner.expression.getText(tree) === target) reads = true
        else ts.forEachChild(inner, look)
      }
      look(scope)
      if (reads) found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

test("no element is collapsed to measure it outside lib/textareaHeight.ts", () => {
  const offenders = globSync("**/*.{ts,tsx}", { cwd: src })
    .filter((file) => !file.endsWith(".test.ts") && file !== "lib/textareaHeight.ts")
    .flatMap((file) => measuresByCollapsing(file, readFileSync(`${src}${file}`, "utf8")))
  assert.deepEqual(offenders, [], "measure it with fitTextareaHeight instead")
})

test("the guard finds a collapse that is measured, and leaves a plain reset and a comment alone", () => {
  const measured = `function f(el: HTMLTextAreaElement) {\n  el.style.height = "auto"\n  el.style.height = \`\${el.scrollHeight}px\`\n}`
  assert.deepEqual(measuresByCollapsing("a.tsx", measured), ["a.tsx:2"])
  assert.deepEqual(measuresByCollapsing("z.tsx", measured.replace('"auto"', '"0px"')), ["z.tsx:2"])
  const reset = `function f(panel: HTMLElement, other: HTMLElement) {\n  // el.style.height = "auto" then el.scrollHeight\n  panel.style.height = "auto"\n  return other.scrollHeight\n}`
  assert.deepEqual(measuresByCollapsing("b.tsx", reset), [])
})
