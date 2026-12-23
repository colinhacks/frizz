import assert from "node:assert/strict"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import ts from "typescript"

// EVERY CONTROL THAT TAKES THE PAGE SOMEWHERE IS A REAL LINK (AppLink.tsx has the rule and maintainer
// review). A `<button>` that opens a thread moves the address bar as a link would, but ⌘-click, middle-click
// and Open in new tab do nothing on it: the sidebar's rows were buttons, and ⌘-clicking one opened nothing
// once the row's ⤢ door, the one real link on it, was removed (2026-12-07).
//
// WHICH COLUMNS STAND IS IN THE ADDRESS TOO, so a control that hides one is such a control (2026-12-22): the
// knobs on the columns' edges were buttons, and ⌘-click on them did nothing.
//
// The scan reads every component's syntax tree and finds each click handler (`onClick`, `onSelect`,
// `onOpen`, `onToggle`) that opens a thread or navigates, directly or through a function the same file defines. The
// element it sits on must be a link: `<a>`, `<AppLink>`, React Router's `<Link>`, or a component handed the
// address as `href`. It cannot follow a handler into another file, so a new helper that navigates belongs
// in NAVIGATORS.

const src = fileURLToPath(new URL("../", import.meta.url))
const files = globSync("**/*.tsx", { cwd: src })
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => !file.includes(".test.") && !/fixture|mockup/.test(file))

/** Calls that change the address: open a thread, send the page to another one, or show or hide a column. */
const NAVIGATORS = new Set(["openThread", "openThreadFocused", "showInPane", "spaNavigate", "openFirstQueued", "stepPane", "foldPane", "setPaneFolded", "setPaneRailShown"])
const HANDLERS = new Set(["onClick", "onSelect", "onOpen", "onToggle"])
const LINKS = new Set(["a", "AppLink", "Link"])

// Click handlers that change the address and still are not links, each with the reason no address exists
// to give the browser until the click has done its work. Counted per file, so a new one fails.
const NOT_A_LINK: Record<string, { handlers: number; why: string }> = {
  "components/CommandPalette.tsx": { handlers: 1, why: "an older outside session has no thread to link to until the click puts it on the board" },
  "components/MobileBoard.tsx": { handlers: 4, why: "a phone tab (Queue, Running, Snoozed, Done) is the board's own state with no address; it moves the address only to leave a status list or the questions view, whose Threads | Questions switch is a pair of links" },
}

const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

/** `navigate(x)` with an address, as opposed to `navigate(null)` (a reload) or `navigate(-1)` (Back). */
function navigatesTo(call: ts.CallExpression): boolean {
  const first = call.arguments[0]
  if (!first || first.kind === ts.SyntaxKind.NullKeyword) return false
  if (ts.isNumericLiteral(first) || (ts.isPrefixUnaryExpression(first) && ts.isNumericLiteral(first.operand))) return false
  return true
}

/** A function, or one held stable by `useCallback(fn, deps)`, which a memoized child is handed in its place. */
function functionOf(node: ts.Expression): ts.Node | undefined {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useCallback" && node.arguments[0]) return functionOf(node.arguments[0])
  return undefined
}

/** The functions a file defines by name, so a handler that calls one is read through it. */
function localFunctions(tree: ts.SourceFile): Map<string, ts.Node> {
  const found = new Map<string, ts.Node>()
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) found.set(node.name.text, node.body)
    const fn = ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer ? functionOf(node.initializer) : undefined
    if (fn && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) found.set(node.name.text, fn)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

function changesAddress(node: ts.Node, locals: Map<string, ts.Node>, seen = new Set<ts.Node>()): boolean {
  if (seen.has(node)) return false
  seen.add(node)
  let found = false
  const visit = (n: ts.Node) => {
    if (found) return
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const name = n.expression.text
      if (NAVIGATORS.has(name)) found = true
      else if (name === "navigate" && navigatesTo(n)) found = true
      else if (name === "pushDrawer" && n.arguments[0] && ts.isStringLiteral(n.arguments[0]) && n.arguments[0].text === "thread") found = true
    }
    // A navigator handed on (`onOpen={openThread}`, `.then(jump)`) is followed like a call to it.
    if (!found && ts.isIdentifier(n) && !(n.parent && ts.isCallExpression(n.parent) && n.parent.expression === n)) {
      if (NAVIGATORS.has(n.text)) found = true
      else {
        const local = locals.get(n.text)
        if (local && local !== node && changesAddress(local, locals, seen)) found = true
      }
    }
    if (!found && ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const local = locals.get(n.expression.text)
      if (local && changesAddress(local, locals, seen)) found = true
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return found
}

/** Each element in the file whose click handler changes the address and which is not a link, as `file:line <Tag onX>`. */
function buttonsThatNavigate(file: string, tree: ts.SourceFile): string[] {
  const locals = localFunctions(tree)
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(tree)
      const attrs = node.attributes.properties.filter(ts.isJsxAttribute)
      const named = (name: string) => attrs.find((a) => a.name.getText(tree) === name)
      const isLink = LINKS.has(tag) || named("href") !== undefined || named("to") !== undefined
      for (const attr of attrs) {
        const name = attr.name.getText(tree)
        if (!HANDLERS.has(name) || isLink || !attr.initializer || !ts.isJsxExpression(attr.initializer) || !attr.initializer.expression) continue
        if (changesAddress(attr.initializer.expression, locals)) {
          found.push(`${file}:${tree.getLineAndCharacterOfPosition(attr.getStart(tree)).line + 1} <${tag} ${name}>`)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return found
}

test("every control that opens a thread or navigates is a link the browser can open in a new tab", () => {
  const offenders: string[] = []
  for (const file of files) {
    const found = buttonsThatNavigate(file, parse(file, readFileSync(`${src}/${file}`, "utf8")))
    const allowed = NOT_A_LINK[file]?.handlers ?? 0
    if (found.length > allowed) offenders.push(...found)
  }
  assert.deepEqual(offenders, [], "a click handler that changes the address sits on something that is not a link: make it an AppLink (components/AppLink.tsx) with the address as `href`")
})

test("every exemption is still needed", () => {
  for (const [file, { handlers }] of Object.entries(NOT_A_LINK)) {
    const found = buttonsThatNavigate(file, parse(file, readFileSync(`${src}/${file}`, "utf8")))
    assert.equal(found.length, handlers, `${file}: ${found.join(", ") || "none left"}`)
  }
})

// The scan's own negative control: a button that opens a thread is caught, and the same handler on a link,
// or a reload, is not.
test("the scan finds a button that opens a thread, and passes a link", () => {
  const scan = (text: string) => buttonsThatNavigate("probe.tsx", parse("probe.tsx", text))
  assert.equal(scan(`const A = () => <button onClick={() => openThread(t.id)} />`).length, 1)
  assert.equal(scan(`function go() { openThreadFocused(id) }\nconst A = () => <button onClick={() => run(() => go())} />`).length, 1)
  assert.equal(scan(`const A = () => <Row onOpen={() => pushDrawer("thread", id)} />`).length, 1)
  // Held stable for a memoized child, as the phone board's tabs are.
  assert.equal(scan(`const A = () => { const go = useCallback((t) => spaNavigate(t), []); return <Tab onSelect={go} /> }`).length, 1)
  assert.equal(scan(`const A = () => <Knob onToggle={() => setPaneFolded(true)} />`).length, 1)
  assert.equal(scan(`const A = () => <Knob href={h} onToggle={() => setPaneFolded(true)} />`).length, 0)
  assert.equal(scan(`const A = () => <AppLink href={h} onClick={() => openThread(t.id)} />`).length, 0)
  assert.equal(scan(`const A = () => <Row href={h} onOpen={() => openThread(t.id)} />`).length, 0)
  assert.equal(scan(`const A = () => <button onClick={() => navigate(null, { reason: "" })} />`).length, 0)
  assert.equal(scan(`const A = () => <button onClick={() => pushDrawer("doc", id)} />`).length, 0)
})
