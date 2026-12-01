import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import ts from "typescript"

// EVERY SCROLLER SAYS WHICH VIEW IT HOLDS. A scroller that stays mounted while what it shows changes keeps
// its offset across the change, so the next view opens as far down as the last one was left. Seven
// scrollers had that bug on 2026-11-30 (colinhacks/frizz#115): the phone's question and ⋯ sheets, the file
// viewer's Rendered/Source toggle, a sent message's context quote, the phone's effort row, and the phone
// board and the desktop sidebar, which share the window or a sidebar across views.
//
// Nothing in the source can tell a view swap from an ordinary conditional, and three of those swaps changed
// data, not JSX. So the rule is a declaration rather than an inference. Every element whose class makes it a
// vertical scroller says which view it holds, one of three ways:
//
// - `key={…}` on it, or on an element around it in the same JSX, naming what it shows: a new view remounts
//   it at its top.
// - `data-scroll-view={…}` naming the view, for a scroller that puts itself back at its top when that value
//   changes, where a remount would cost something (MobileBottomSheet's `scrollKey`, the GitHub picker's
//   infinite list). The reset sits beside it.
// - `data-scroll-view="one"`: it only ever shows one view.
//
// A tab, a step or a toggle added inside a scroller marked "one" is then a line a reviewer can see is no
// longer true. What it cannot see: content handed in from another file (MobileBottomSheet's callers pass a
// required `scrollKey` instead), the window, sideways rows, and whether a declaration is still true.

const src = fileURLToPath(new URL("../", import.meta.url))
const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

// A class that scrolls vertically, with or without a variant (`split:`) or an important mark (`!`).
const SCROLLS = /(?:^|[\s"'`])(?:[\w-]+:)*!?(?:overflow-y-auto|overflow-auto|overflow-y-scroll|overflow-scroll|\[overflow-y:auto\])(?=[\s"'`]|$)/

/** Every piece of string in an expression, following an identifier to the const it names in this file. */
function strings(node: ts.Node, tree: ts.SourceFile, seen = new Set<string>()): string {
  const out: string[] = []
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) out.push(n.text)
    else if (ts.isIdentifier(n) && !seen.has(n.text)) {
      seen.add(n.text)
      const decl = declaration(tree, n.text)
      if (decl) out.push(strings(decl, tree, seen))
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return out.join(" ")
}

function declaration(tree: ts.SourceFile, name: string): ts.Expression | undefined {
  let found: ts.Expression | undefined
  const visit = (n: ts.Node) => {
    if (found) return
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer) found = n.initializer
    else ts.forEachChild(n, visit)
  }
  visit(tree)
  return found
}

const attribute = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement, tree: ts.SourceFile, name: string) =>
  node.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(tree) === name)

/** A `key` on the element or on any element around it: either remounts it when what it shows changes. */
function keyed(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement, tree: ts.SourceFile): boolean {
  if (attribute(node, tree, "key")) return true
  for (let up: ts.Node | undefined = node.parent; up; up = up.parent) {
    if (ts.isJsxElement(up) && up.openingElement !== node && attribute(up.openingElement, tree, "key")) return true
  }
  return false
}

/** `data-scroll-view="one"`, or `data-scroll-view={…}` naming the view the scroller resets itself on. */
function named(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement, tree: ts.SourceFile): boolean {
  const view = attribute(node, tree, "data-scroll-view")?.initializer
  if (!view) return false
  return ts.isStringLiteral(view) ? view.text === "one" : ts.isJsxExpression(view) && view.expression !== undefined && !ts.isStringLiteralLike(view.expression)
}

/** The scrollers in a file that say neither what they show nor that they show one view. */
function undeclared(tree: ts.SourceFile): string[] {
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const cls = attribute(node, tree, "className")
      if (cls?.initializer && SCROLLS.test(strings(cls.initializer, tree)) && !keyed(node, tree) && !named(node, tree)) {
        found.push(`${tree.fileName}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

const files = globSync("**/*.tsx", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx$/.test(file) && !/-fixture\.tsx$/.test(file))
  .map((file) => parse(file, readFileSync(`${src}/${file}`, "utf8")))

test("every vertical scroller is keyed on what it shows, or says it only ever shows one view", () => {
  // The scan is only worth its answer while it finds the scrollers: one it stopped recognising would pass.
  const scrolling = files.filter((tree) => SCROLLS.test(tree.text)).map((tree) => tree.fileName)
  for (const known of ["components/FileViewerPanel.tsx", "components/MobileAnswerSheet.tsx", "components/ChatView.tsx", "components/MobileBottomSheet.tsx", "components/SettingsDrawer.tsx"]) {
    assert.ok(scrolling.includes(known), `${known} holds a scroller the scan must read`)
  }
  assert.deepEqual(files.flatMap(undeclared), [], `key the scroller on what it shows, so a new view opens at its top, or mark it data-scroll-view="one" if it only ever shows one view`)
})

test("the scan finds a scroller however its class is written, and accepts only a key, a named view or a one", () => {
  const count = (jsx: string) => undeclared(parse("x.tsx", jsx)).length
  assert.equal(count(`const a = <div className="h-full overflow-y-auto" />`), 1)
  assert.equal(count("const a = <div className={`flex ${open ? \"overflow-auto\" : \"\"}`} />"), 1)
  assert.equal(count(`const BODY = "min-h-0 overflow-y-scroll"\nconst a = <div className={BODY}>x</div>`), 1)
  assert.equal(count(`const a = <div className="split:!overflow-y-auto" />`), 1)
  assert.equal(count(`const a = <div className="[overflow-y:auto]" />`), 1)
  assert.equal(count(`const a = <div className="overflow-y-auto" data-scroll-view="many" />`), 1)
  assert.equal(count(`const a = <div className="overflow-y-auto" key={view} />`), 0)
  assert.equal(count(`const a = <div className="overflow-y-auto" data-scroll-view="one" />`), 0)
  assert.equal(count(`const a = <div className="overflow-y-auto" data-scroll-view={tab} />`), 0)
  assert.equal(count(`const a = <div className="overflow-y-auto" data-scroll-view={"tab"} />`), 1)
  assert.equal(count(`const a = <span key={item.id}><b>{item.title}</b><span className="overflow-y-auto">{item.text}</span></span>`), 0)
  assert.equal(count(`const a = <div><span key={item.id} /><span className="overflow-y-auto">{item.text}</span></div>`), 1)
  assert.equal(count(`const a = <div className="overflow-x-auto overflow-y-hidden" />`), 0)
  assert.equal(count(`const a = <div className="overflow-hidden" />`), 0)
})
