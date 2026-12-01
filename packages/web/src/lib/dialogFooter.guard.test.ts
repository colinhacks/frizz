import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import ts from "typescript"

// NO CANCEL BESIDE THE ×. ui/Dialog draws a × in every header, and Escape closes it too, so its footer holds
// only the real answers (maintainer 2026-11-24: "You don't need 'Cancel' when the X is right there"). Five
// dialogs still drew one on 2026-11-29, with nothing to stop a sixth from copying them.
//
// The scan reads the syntax tree of every file that imports ui/Dialog, and refuses the word as a label
// anywhere in it: a footer built above the JSX, or a label picked by a ternary, is the same button. It cannot
// see a button a footer takes from ANOTHER file. A surface without that × (sign-in, the phone's answer
// sheet) does not import ui/Dialog, so it is outside the rule. Add a project was one until 2026-11-30, when a
// phone began to open it: it is a ui/Dialog now, with its ×.

const src = fileURLToPath(new URL("../", import.meta.url))
const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

function importsDialog(tree: ts.SourceFile): boolean {
  return tree.statements.some((s) => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && /(^|\/)(ui\/)?Dialog\.tsx$/.test(s.moduleSpecifier.text) && !/\/[A-Z]\w+Dialog\.tsx$/.test(s.moduleSpecifier.text))
}

function cancelLabels(tree: ts.SourceFile): string[] {
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if ((ts.isJsxText(node) || ts.isStringLiteralLike(node)) && /^cancel$/i.test(node.text.trim())) {
      found.push(`${tree.fileName}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

const dialogs = globSync("**/*.tsx", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx$/.test(file) && !/-fixture\.tsx$/.test(file))
  .map((file) => parse(file, readFileSync(`${src}/${file}`, "utf8")))
  .filter(importsDialog)

test("no ui/Dialog carries a Cancel", () => {
  // The scan is only worth its answer while it finds the dialogs: an import it stopped recognising would
  // empty the list and pass.
  const names = dialogs.map((tree) => tree.fileName)
  for (const known of ["components/ThreadLifecycle.tsx", "components/PhoneDoneButton.tsx", "components/ProjectActions.tsx", "components/SnoozeMenu.tsx", "components/SignOutThisDeviceRow.tsx", "components/AddProjectDialog.tsx"]) {
    assert.ok(names.includes(known), `${known} is a dialog the scan must read (it read ${names.join(", ")})`)
  }
  assert.deepEqual(dialogs.flatMap(cancelLabels), [], "the header's × is the Cancel: drop the button, and name any other answer by what it does")
})

test("the scan sees a Cancel however it is written, and only a whole label", () => {
  const labels = (jsx: string) => cancelLabels(parse("x.tsx", `import { Dialog } from "./ui/Dialog.tsx"\n${jsx}`)).length
  assert.equal(labels("const a = <button>\n  Cancel\n</button>"), 1)
  assert.equal(labels(`const a = <button>{busy ? "Wait" : "Cancel"}</button>`), 1)
  assert.equal(labels("const label = `Cancel`"), 1)
  assert.equal(labels("// Cancel\nconst a = <button>Leave pinned</button>"), 0)
  assert.equal(labels(`const a = <p>Cancelled</p>; const b = onDismissCancel`), 0)
})

test("the header's × is drawn unconditionally, which is what lets the footer leave Cancel out", () => {
  const tree = parse("ui/Dialog.tsx", readFileSync(`${src}/components/ui/Dialog.tsx`, "utf8"))
  let found = 0
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(tree) === "RadixDialog.Close") {
      found++
      for (let up: ts.Node | undefined = node.parent; up && !ts.isReturnStatement(up); up = up.parent) {
        assert.ok(!ts.isConditionalExpression(up) && !ts.isBinaryExpression(up), "the × must not depend on a prop")
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.equal(found, 1)
})
