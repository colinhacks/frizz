import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import ts from "typescript"

// EVERY PHONE SHEET LEAVES AS IT ARRIVED, so every one that is mounted by a flag is mounted inside
// <SheetPresence> (lib/sheetMotion). A sheet outside one still rose, but vanished in one frame on close, and
// a swipe slid it partway down before its owner unmounted it: three sheets that arrived the same day as the
// motion (the queued message, a comment, the comment list) were missed by hand on 2026-12-01.
//
// A SHEET is a component that calls useSheetPhase, or that draws a sheet as what it is (not behind a
// condition): MobileBottomSheet is one, and so is every component that returns a MobileBottomSheet. A sheet
// drawn behind a condition (`open && …`, `a ? … : …`) is being mounted by a flag there, and that condition
// must sit inside a <SheetPresence>. The scan reads names as written, so a sheet imported under another
// name is not followed.

const src = fileURLToPath(new URL("../", import.meta.url))
const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

type Component = { name: string; body: ts.Node; file: ts.SourceFile }

function componentsOf(tree: ts.SourceFile): Component[] {
  const found: Component[] = []
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && /^[A-Z]/.test(node.name.text) && node.body) found.push({ name: node.name.text, body: node.body, file: tree })
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && /^[A-Z]/.test(node.name.text) && node.initializer) {
      found.push({ name: node.name.text, body: node.initializer, file: tree })
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

const tagOf = (node: ts.Node, tree: ts.SourceFile): string | null =>
  ts.isJsxElement(node) ? node.openingElement.tagName.getText(tree) : ts.isJsxSelfClosingElement(node) ? node.tagName.getText(tree) : null

/** Whether `node` is drawn behind a condition inside `body`. */
function conditional(node: ts.Node, body: ts.Node): boolean {
  for (let up = node.parent; up && up !== body; up = up.parent) {
    if (ts.isConditionalExpression(up)) return true
    if (ts.isBinaryExpression(up) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(up.operatorToken.kind)) return true
  }
  return false
}

function insidePresence(node: ts.Node, tree: ts.SourceFile): boolean {
  for (let up = node.parent; up; up = up.parent) if (tagOf(up, tree) === "SheetPresence") return true
  return false
}

type Usage = { tag: string; node: ts.Node; owner: Component }

function usagesIn(component: Component): Usage[] {
  const found: Usage[] = []
  const visit = (node: ts.Node) => {
    const tag = tagOf(node, component.file)
    if (tag) found.push({ tag, node, owner: component })
    ts.forEachChild(node, visit)
  }
  visit(component.body)
  return found
}

function callsSheetPhase(component: Component): boolean {
  let calls = false
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useSheetPhase") calls = true
    ts.forEachChild(node, visit)
  }
  visit(component.body)
  return calls
}

/** The sheets, and every mount of one behind a condition with no <SheetPresence> around it. */
function scan(trees: ts.SourceFile[]): { sheets: Set<string>; bare: string[] } {
  const components = trees.flatMap(componentsOf)
  const usages = components.flatMap(usagesIn)
  const sheets = new Set(components.filter(callsSheetPhase).map((c) => c.name))
  for (let grew = true; grew;) {
    grew = false
    for (const u of usages) {
      if (sheets.has(u.tag) && !sheets.has(u.owner.name) && !conditional(u.node, u.owner.body)) {
        sheets.add(u.owner.name)
        grew = true
      }
    }
  }
  const bare = usages
    .filter((u) => sheets.has(u.tag) && conditional(u.node, u.owner.body) && !insidePresence(u.node, u.owner.file))
    .map((u) => `${u.owner.file.fileName}:${u.owner.file.getLineAndCharacterOfPosition(u.node.getStart(u.owner.file)).line + 1} <${u.tag}> in ${u.owner.name}`)
  return { sheets, bare }
}

const production = globSync("**/*.tsx", { cwd: src })
  .map((file) => file.split("\\").join("/"))
  .filter((file) => !/\.test\.tsx$/.test(file) && !/-fixture\.tsx$/.test(file))
  .map((file) => parse(file, readFileSync(`${src}/${file}`, "utf8")))

test("every phone sheet mounted by a flag is mounted inside <SheetPresence>", () => {
  const { sheets, bare } = scan(production)
  // The scan is only worth its answer while it finds the sheets.
  for (const known of ["MobileBottomSheet", "MobileModelSheet", "MobileAnswerSheet", "NewThreadDialog", "ThreadActionsSheet", "CommentSheet", "QueuedMessageSheet", "RegisteredAnswerSheet", "PhoneApprovalSheet"]) {
    assert.ok(sheets.has(known), `${known} is a sheet the scan must find (it found ${[...sheets].join(", ")})`)
  }
  assert.deepEqual(bare, [], "wrap the flag and the sheet in <SheetPresence> (lib/sheetMotion), so the sheet leaves as it arrived")
})

// EVERY PHONE SHEET TAKES A HISTORY ENTRY, so Back (an edge swipe, Android's button) closes it before the page
// under it (lib/backDismiss). Five sheets and pages shipped without one, the Settings sheet, its changelog and a
// release's page, the model picker and the legacy answer sheet, and the new-thread page made six: Back went past
// them, closing the thread underneath or leaving Frizz (colinhacks/frizz#201, 2026-12-03).
//
// A sheet's DRAWER is the component that calls useSheetPhase or useSettingsSheetMotion, or draws a
// MobileBottomSheet. It holds the entry itself: useBackDismiss, useBackClosesLayer, or a <BackStep>.
// MobileBottomSheet is the primitive, and its drawers hold the entry for it; a sheet's body drawn only by
// components that hold one (PhoneApprovalSheet's) is held by them. A drawer (ui/Sheet) holds its own.
const BACK_HOOKS = new Set(["useBackDismiss", "useBackClosesLayer"])
const SHEET_HOOKS = new Set(["useSheetPhase", "useSettingsSheetMotion"])

function callsAny(component: Component, names: Set<string>): boolean {
  let calls = false
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text)) calls = true
    ts.forEachChild(node, visit)
  }
  visit(component.body)
  return calls
}

function sheetsWithoutEntry(trees: ts.SourceFile[]): string[] {
  const components = trees.flatMap(componentsOf)
  const usages = components.flatMap(usagesIn)
  const holds = (c: Component) => callsAny(c, BACK_HOOKS) || usagesIn(c).some((u) => u.tag === "BackStep")
  const heldByOwners = (c: Component) => {
    const owners = usages.filter((u) => u.tag === c.name).map((u) => u.owner)
    return owners.length > 0 && owners.every(holds)
  }
  return components
    .filter((c) => c.name !== "MobileBottomSheet")
    .filter((c) => callsAny(c, SHEET_HOOKS) || usagesIn(c).some((u) => u.tag === "MobileBottomSheet"))
    .filter((c) => !holds(c) && !heldByOwners(c))
    .map((c) => `${c.file.fileName} ${c.name}`)
}

test("every phone sheet takes a history entry, so Back closes it before the page under it", () => {
  assert.deepEqual(sheetsWithoutEntry(production), [], "call useBackDismiss or useBackClosesLayer in the sheet (lib/backDismiss)")
  const missing = (code: string) => sheetsWithoutEntry([parse("x.tsx", code)]).length
  assert.equal(missing(`function A() { useSheetPhase(); return <div/> }`), 1)
  assert.equal(missing(`function A() { return <MobileBottomSheet/> }`), 1)
  assert.equal(missing(`function A() { const d = useBackDismiss(() => {}); return <MobileBottomSheet/> }`), 0)
  assert.equal(missing(`function A() { useSettingsSheetMotion({}); useBackClosesLayer(true, false, () => {}); return <div/> }`), 0)
  assert.equal(missing(`function Body() { return <MobileBottomSheet/> }\nfunction A() { useBackDismiss(() => {}); return <Body/> }`), 0)
  assert.equal(missing(`function Body() { return <MobileBottomSheet/> }\nfunction A() { return <Body/> }`), 1)
})

test("the scan follows a sheet through the component that draws it, and only behind a condition", () => {
  const bare = (code: string) => scan([parse("x.tsx", code)]).bare.length
  const lib = `function Bottom() { useSheetPhase(); return <div/> }
function Actions() { return <Bottom/> }
`
  assert.equal(bare(`${lib}function Host({ open }) { return <div>{open && <Actions/>}</div> }`), 1)
  assert.equal(bare(`${lib}function Host({ open }) { return <div>{open ? <Bottom/> : null}</div> }`), 1)
  assert.equal(bare(`${lib}function Host({ open }) { return <SheetPresence>{open && <Actions/>}</SheetPresence> }`), 0)
  assert.equal(bare(`${lib}function Host({ open }) { return <div>{open && <Other/>}</div> }`), 0)
})
