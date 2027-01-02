import { createHash } from "node:crypto"

// THE SCRIPT AN HTML PAGE CARRIES WHILE FRIZZ FRAMES IT for feedback (web components/PageFeedbackPage.tsx).
//
// The page runs in a sandbox with an opaque origin (local-file.ts HTML_PAGE_CSP), so the board can neither
// read its text nor paint on it. This script does both from the inside and reports over one MessagePort: what
// is selected or pointed at, what is typed into the page's feedback boxes, and where each comment's passage
// stands. It draws the highlights and nothing else. The comment's own card, the count and Send are the
// board's, outside the frame, so what a page's script can reach is a draft the human still has to send.
//
// Appended to the END of the document (withPageBridge), so no line of the author's file moves and a page that opens with a
// doctype keeps it. A string rather than a module: it runs in the page, not here. Written without backticks
// or `${`, so nothing in it is a template's. The message shapes are web/src/lib/pageFeedback.ts's.
//
// ANCHORS ARE FOUND AGAIN BY THEIR WORDS. A comment keeps offsets into the page's text, its quote with the 32
// characters either side, and a selector. The worker rewrites the page while comments wait on it, so each
// load looks for the offsets first, then the quote nearest them whose surroundings match, then the selector.
const BRIDGE = String.raw`(() => {
  "use strict"
  if (window.parent === window) return
  const began = performance.now()
  const CONTEXT = 32
  const SKIP = "script, style, noscript, template, textarea, select, option, [hidden]"
  const HEADINGS = "h1, h2, h3, h4, h5, h6"
  let port = null
  let comments = []
  let draft = null
  let focus = null
  let picking = false
  let takes = false
  let hovered = null
  let pressed = false
  let index = null

  const post = (message) => { if (port) port.postMessage(message) }
  const squash = (text) => text.replace(/\s+/g, " ").trim()
  const box = (rect) => ({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })

  // ── the page's text, as one string the offsets count over ──
  function textIndex() {
    if (index) return index
    const nodes = []
    let text = ""
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.parentElement && !node.parentElement.closest(SKIP) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    })
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      nodes.push({ node, start: text.length })
      text += node.data
    }
    index = { nodes, text }
    return index
  }

  function offsetsOf(range) {
    let start = -1
    let end = -1
    for (const { node, start: at } of textIndex().nodes) {
      if (!range.intersectsNode(node)) continue
      if (start < 0) start = at + (range.startContainer === node ? range.startOffset : 0)
      end = at + (range.endContainer === node ? range.endOffset : node.data.length)
    }
    if (start < 0) return null
    const text = textIndex().text
    while (start < end && /\s/.test(text[start])) start++
    while (end > start && /\s/.test(text[end - 1])) end--
    return end > start ? [start, end] : null
  }

  function rangeOf(start, end) {
    const range = document.createRange()
    let open = false
    for (const { node, start: at } of textIndex().nodes) {
      const stop = at + node.data.length
      if (!open && start < stop) {
        range.setStart(node, Math.max(0, start - at))
        open = true
      }
      if (open && end <= stop) {
        range.setEnd(node, end - at)
        return range
      }
    }
    return null
  }

  // Where a quote stands, whitespace aside: the occurrence whose surroundings match best, then the nearest.
  function findQuote(anchor) {
    const { text } = textIndex()
    const needle = squash(anchor.quote)
    if (!needle) return null
    const map = []
    let flat = ""
    for (let i = 0, space = false; i < text.length; i++) {
      if (/\s/.test(text[i])) { space = flat.length > 0; continue }
      if (space) { flat += " "; map.push(i - 1); space = false }
      flat += text[i]
      map.push(i)
    }
    const before = squash(anchor.prefix || "")
    const after = squash(anchor.suffix || "")
    let best = null
    for (let at = flat.indexOf(needle); at >= 0; at = flat.indexOf(needle, at + 1)) {
      const found = [map[at], map[at + needle.length - 1] + 1]
      const score = (before && flat.slice(0, at).trimEnd().endsWith(before) ? 1 : 0) + (after && flat.slice(at + needle.length).trimStart().startsWith(after) ? 1 : 0)
      const far = Math.abs(found[0] - anchor.start)
      if (!best || score > best.score || (score === best.score && far < best.far)) best = { found, score, far }
    }
    return best && best.found
  }

  // ── naming a place ──
  function selectorOf(element) {
    const path = []
    for (let el = element; el && el !== document.documentElement; el = el.parentElement) {
      if (el.id && document.querySelectorAll("#" + CSS.escape(el.id)).length === 1) {
        path.unshift("#" + CSS.escape(el.id))
        break
      }
      const tag = el.localName
      if (el === document.body) { path.unshift(tag); break }
      const same = el.parentElement ? [...el.parentElement.children].filter((c) => c.localName === tag) : [el]
      path.unshift(same.length > 1 ? tag + ":nth-of-type(" + (same.indexOf(el) + 1) + ")" : tag)
    }
    return path.join(" > ")
  }

  // The heading a place reads under: the last one before it that it is not itself in.
  function headingOf(element, range) {
    if (element.closest(HEADINGS)) return undefined
    let last
    for (const heading of document.querySelectorAll(HEADINGS)) {
      if (range.comparePoint(heading, 0) >= 0) break
      if (squash(heading.textContent)) last = heading
    }
    return last ? squash(last.textContent).slice(0, 80) : undefined
  }

  function elementAnchor(element) {
    const range = document.createRange()
    range.selectNode(element)
    const { text, nodes } = textIndex()
    const inside = nodes.filter((entry) => element.contains(entry.node))
    const next = nodes.find((entry) => range.comparePoint(entry.node, 0) > 0)
    const start = inside.length ? inside[0].start : next ? next.start : text.length
    const words = squash(element.innerText || "") || element.getAttribute("alt") || element.getAttribute("aria-label") || element.getAttribute("placeholder") || ""
    return {
      kind: "element", selector: selectorOf(element), tag: element.localName, heading: headingOf(element, range),
      quote: words.length > 160 ? words.slice(0, 159) + "…" : words, start, end: start + 1,
    }
  }

  function textAnchor(range) {
    const offsets = offsetsOf(range)
    if (!offsets) return null
    const { text } = textIndex()
    const [start, end] = offsets
    const node = range.startContainer
    const element = node.nodeType === 1 ? node : node.parentElement
    return {
      kind: "text", selector: selectorOf(element), heading: headingOf(element, range), quote: squash(text.slice(start, end)),
      prefix: text.slice(Math.max(0, start - CONTEXT), start), suffix: text.slice(end, end + CONTEXT), start, end,
    }
  }

  // A comment's place on the page as it is now: a Range, an element, or null when it is gone.
  function resolve(anchor) {
    if (anchor.kind === "field") return fields.get(anchor.field)?.elements[0] ?? null
    if (anchor.kind === "text") {
      const { text } = textIndex()
      const here = squash(text.slice(anchor.start, anchor.end)) === squash(anchor.quote) ? [anchor.start, anchor.end] : findQuote(anchor)
      return here && rangeOf(here[0], here[1])
    }
    let at = null
    try { at = document.querySelector(anchor.selector) } catch {}
    const says = (element) => element && elementAnchor(element).quote === anchor.quote
    if (at && (!anchor.quote || says(at))) return at
    if (anchor.quote && anchor.tag) {
      const moved = [...document.getElementsByTagName(anchor.tag)].find(says)
      if (moved) return moved
    }
    return at
  }

  // ── painting ──
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(
    "::highlight(frizz-page-comment) { background-color: rgba(250, 204, 21, .32) }" +
    "::highlight(frizz-page-comment-active) { background-color: rgba(250, 204, 21, .58) }" +
    "[data-feedback][contenteditable]:not(input):not(textarea) { outline: 1px dashed transparent; outline-offset: 3px; transition: outline-color .12s }" +
    "[data-feedback][contenteditable]:not(input):not(textarea):is(:hover, :focus) { outline-color: rgba(202, 138, 4, .85) }",
  )
  const pickingSheet = new CSSStyleSheet()
  pickingSheet.replaceSync("*:not([data-feedback]) { cursor: crosshair !important }")
  const adopt = () => { document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((s) => s !== sheet && s !== pickingSheet), sheet, ...(picking ? [pickingSheet] : [])] }

  // A phone's sheet and its keyboard stand over the foot of the page. What is being written about scrolls clear of
  // them, and the end of a page gets the room to: a box in this root, which moves nothing of the page's own.
  let covered = 0
  function uncover() {
    const place = places.get(draft ? "" : focus)
    if (!covered || !place) return
    const rect = place.getBoundingClientRect()
    const room = innerHeight - covered
    const top = rect.height > room - 32 ? 16 : Math.min(rect.top, room - rect.height - 16)
    const by = rect.top - Math.max(16, top)
    if (Math.abs(by) > 1) scrollBy({ top: by, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" })
  }

  // Outlines over commented and pointed-at elements, in a root of their own so no style of the page's reaches them.
  const host = document.createElement("frizz-page-comments")
  host.style.cssText = "all: initial; position: absolute; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none"
  const root = host.attachShadow({ mode: "closed" })
  const frame = (rect, style) => {
    const el = document.createElement("div")
    const origin = host.getBoundingClientRect()
    el.style.cssText = "position: absolute; box-sizing: border-box; border-radius: 4px; pointer-events: none; " + style +
      "; left: " + (rect.left - origin.left - 3) + "px; top: " + (rect.top - origin.top - 3) + "px; width: " + (rect.width + 6) + "px; height: " + (rect.height + 6) + "px"
    root.append(el)
  }

  let places = new Map()
  let pageHeight = 0
  function paint() {
    const soft = []
    const active = []
    places = new Map()
    root.replaceChildren()
    if (covered) {
      const room = document.createElement("div")
      room.style.cssText = "position: absolute; left: 0; width: 1px; height: 1px; top: " + (pageHeight + covered) + "px"
      root.append(room)
    }
    const all = draft ? [...comments, { id: "", anchor: draft }] : comments
    for (const { id, anchor } of all) {
      const place = resolve(anchor)
      if (!place) continue
      places.set(id, place)
      const lit = id === "" || id === focus
      if (place instanceof Range) (lit ? active : soft).push(place)
      else if (anchor.kind === "element") frame(place.getBoundingClientRect(), lit ? "border: 2px solid rgb(234, 179, 8); background: rgba(250, 204, 21, .22)" : "border: 1.5px solid rgba(234, 179, 8, .8); background: rgba(250, 204, 21, .1)")
      else if (lit) frame(place.getBoundingClientRect(), "border: 2px solid rgb(234, 179, 8)")
    }
    if (picking && hovered && hovered.isConnected && ![...places.values()].includes(hovered)) frame(hovered.getBoundingClientRect(), "border: 1.5px dashed rgb(202, 138, 4)")
    if (typeof Highlight === "function" && CSS.highlights) {
      CSS.highlights.set("frizz-page-comment", new Highlight(...soft))
      const top = new Highlight(...active)
      top.priority = 1
      CSS.highlights.set("frizz-page-comment-active", top)
    }
    report()
  }

  // Where the things the board hangs a card off are, whenever they may have moved.
  function report() {
    const at = (id) => { const place = places.get(id); return place ? box(place.getBoundingClientRect()) : null }
    const selection = readSelection()
    post({ type: "rects", draft: draft ? at("") : null, focus: focus ? at(focus) : null, selection: selection ? box(selection.range.getBoundingClientRect()) : null })
  }

  // Said once a frame as well as on "hashchange", which "history.replaceState" does not fire.
  let toldHash = null
  function tellHash() {
    if (location.hash === toldHash) return
    toldHash = location.hash
    post({ type: "hash", hash: toldHash })
  }

  let queued = 0
  let painted = false
  const repaint = () => {
    if (queued) return
    queued = requestAnimationFrame(() => {
      queued = 0
      tellHash()
      // A page with nothing on it to follow is left alone, whatever it animates.
      const any = comments.length > 0 || draft !== null || picking || readSelection() !== null
      if (any || painted) paint()
      painted = any
    })
  }

  // ── the selection, and pointing at an element ──
  const isField = (node) => Boolean((node && node.nodeType === 1 ? node : node && node.parentElement)?.closest?.("[data-feedback]"))
  function readSelection() {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null
    const range = selection.getRangeAt(0)
    if (isField(range.startContainer) || isField(range.endContainer)) return null
    const anchor = textAnchor(range)
    return anchor && { range, anchor }
  }
  function tellSelection() {
    const selection = pressed ? null : readSelection()
    post({ type: "selection", anchor: selection ? selection.anchor : null, rect: selection ? box(selection.range.getBoundingClientRect()) : null })
  }

  // What a click on this point is a comment ON: a word inside a button is the button, a run of bold is its line.
  function pickable(target) {
    let el = target instanceof Element ? target.closest("svg") || target : null
    while (el && el.parentElement && el.parentElement !== document.body && !/^(a|button|img|svg|input|select|textarea|canvas|video|label)$/.test(el.localName) && getComputedStyle(el).display === "inline") el = el.parentElement
    return !el || el === document.body || el === document.documentElement || el === host ? null : el
  }

  // A comment under this point: its passage, or the smallest commented element around it.
  function hit(x, y, target) {
    let found = null
    let area = Infinity
    for (const { id } of comments) {
      const place = places.get(id)
      if (!place) continue
      if (place instanceof Range) {
        for (const r of place.getClientRects()) if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1) return id
      } else if (place.contains(target) && !isField(place)) {
        const r = place.getBoundingClientRect()
        if (r.width * r.height < area) { found = id; area = r.width * r.height }
      }
    }
    return found
  }

  addEventListener("pointermove", (event) => {
    if (!picking || event.pointerType === "touch") return
    const next = isField(event.target) ? null : pickable(event.target)
    if (next !== hovered) { hovered = next; repaint() }
  }, true)
  document.documentElement.addEventListener("pointerleave", () => { if (hovered) { hovered = null; repaint() } })
  addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch") pressed = true
    post({ type: "press" })
    if (picking && !isField(event.target)) event.stopImmediatePropagation()
  }, true)
  for (const type of ["mousedown", "mouseup"]) addEventListener(type, (event) => { if (picking && !isField(event.target)) event.stopImmediatePropagation() }, true)
  for (const type of ["pointerup", "pointercancel"]) addEventListener(type, () => { pressed = false; setTimeout(tellSelection) }, true)
  document.addEventListener("selectionchange", tellSelection)
  addEventListener("click", (event) => {
    if (isField(event.target)) return
    if (picking) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (readSelection()) return
      const element = pickable(event.target)
      if (element) post({ type: "pick", anchor: elementAnchor(element), rect: box(element.getBoundingClientRect()) })
      return
    }
    // A link out of the page opens its own tab: followed here it would replace the page inside the frame.
    const link = event.target instanceof Element ? event.target.closest("a[href], area[href]") : null
    if (link && !(link.getAttribute("href") || "").startsWith("#")) {
      link.setAttribute("target", "_blank")
      link.setAttribute("rel", "noopener noreferrer")
      return
    }
    if (window.getSelection()?.isCollapsed === false) return
    const id = hit(event.clientX, event.clientY, event.target)
    if (id) post({ type: "hit", id })
  }, true)
  // A page's own sections are places on it, not visits: followed as the browser would, each one took a history
  // entry of the tab's, and a phone's Back went through them all before it left the page. Last, so a page that
  // handles its own link has.
  addEventListener("click", (event) => {
    const link = !event.defaultPrevented && !event.metaKey && !event.ctrlKey && event.target instanceof Element ? event.target.closest('a[href^="#"]') : null
    if (!link) return
    event.preventDefault()
    location.replace(link.getAttribute("href"))
  })
  addEventListener("keydown", (event) => {
    if (event.key === "Escape") post({ type: "escape" })
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "i") {
      const selection = readSelection()
      if (!takes || !selection) return
      event.preventDefault()
      post({ type: "comment", anchor: selection.anchor, rect: box(selection.range.getBoundingClientRect()) })
    }
  }, true)

  // ── feedback boxes: every element the author marked with data-feedback="<name>" ──
  const fields = new Map()
  const CONTROL = "input, textarea, select"
  function labelOf(element, name) {
    const own = element.labels && element.labels[0] ? squash(element.labels[0].innerText) : ""
    return element.getAttribute("aria-label") || (element.type === "radio" || element.type === "checkbox" ? "" : own) || element.getAttribute("placeholder") || name
  }
  function readField(field) {
    const [first] = field.elements
    if (first.type === "radio" || first.type === "checkbox") {
      const on = field.elements.filter((el) => el.checked).map((el) => (el.hasAttribute("value") ? el.value : el.labels && el.labels[0] ? squash(el.labels[0].innerText) : "checked"))
      return on.length ? on.join(", ") : first.type === "checkbox" && field.elements.length === 1 ? "unchecked" : ""
    }
    if (first.localName === "select") return [...first.selectedOptions].map((o) => squash(o.text)).join(", ")
    if (first.matches(CONTROL)) return first.value.trim()
    return first.innerText.trim()
  }
  function writeField(field, state) {
    field.elements.forEach((el, i) => {
      if (el.type === "radio" || el.type === "checkbox") el.checked = Boolean(state[i])
      else if (el.localName === "select") [...el.options].forEach((o, j) => { o.selected = Boolean(state[i] && state[i][j]) })
      else if (el.matches(CONTROL)) el.value = state[i]
      else el.innerText = state[i]
    })
    // Said once all of it is in place: a group read halfway through has nothing picked.
    for (const el of field.elements) el.dispatchEvent(new Event("input", { bubbles: true }))
  }
  const stateOf = (field) => field.elements.map((el) => (el.type === "radio" || el.type === "checkbox" ? el.checked : el.localName === "select" ? [...el.options].map((o) => o.selected) : el.matches(CONTROL) ? el.value : el.innerText))
  function gatherFields() {
    for (const element of document.querySelectorAll("[data-feedback]")) {
      const name = element.getAttribute("data-feedback") || element.getAttribute("name") || element.id
      if (!name) continue
      const known = fields.get(name)
      if (known) { if (!known.elements.includes(element)) known.elements.push(element); continue }
      if (!element.matches(CONTROL) && !element.isContentEditable) {
        element.setAttribute("contenteditable", "plaintext-only")
        if (!element.isContentEditable) element.setAttribute("contenteditable", "true")
        element.setAttribute("spellcheck", "true")
      }
      fields.set(name, { name, label: labelOf(element, name), elements: [element] })
    }
    for (const field of fields.values()) {
      if (field.initial) continue
      field.initial = stateOf(field)
      field.said = readField(field)
    }
  }
  function tellField(event) {
    const element = event.target instanceof Element ? event.target.closest("[data-feedback]") : null
    const field = element && [...fields.values()].find((f) => f.elements.includes(element))
    if (!field) return
    index = null
    const value = readField(field)
    const { start } = elementAnchor(field.elements[0])
    post({ type: "field", name: field.name, label: field.label, value: value === field.said ? null : value, state: JSON.stringify(stateOf(field)), start })
  }
  // A rewritten page waits to take this one's place while the caret is in a box.
  const tellTyping = () => {
    const at = document.activeElement
    post({ type: "typing", on: document.hasFocus() && Boolean(at && (at.isContentEditable || at.matches("textarea, input:not([type=radio]):not([type=checkbox]):not([type=button])"))) })
  }
  addEventListener("focusin", tellTyping)
  addEventListener("focusout", () => setTimeout(tellTyping))
  addEventListener("blur", tellTyping)
  addEventListener("input", tellField, true)
  addEventListener("change", tellField, true)

  // A PAGE TAKES COMMENTS ONLY WHERE ITS AUTHOR ASKED FOR THEM: by the tag in its head, or by marking a box.
  const asks = () => {
    const tag = document.querySelector('meta[name="frizz-comments" i]')
    return fields.size > 0 || Boolean(tag && tag.content.trim().toLowerCase() !== "off")
  }
  let asked = false
  // A page its own script draws has its boxes only once that has run.
  function tellAsks() {
    if (!port || asked || !asks()) return
    asked = true
    post({ type: "asks" })
  }

  // ── the board's side ──
  function take(message) {
    switch (message.type) {
      case "state": {
        // A box whose comment is gone was sent (or dropped in the thread): what it holds now is what the
        // worker has, so a change back to the page's own default is news again.
        for (const { anchor } of comments) {
          const field = anchor.kind === "field" && fields.get(anchor.field)
          if (!field || message.comments.some((c) => c.anchor.field === anchor.field)) continue
          field.initial = stateOf(field)
          field.said = readField(field)
        }
        comments = message.comments
        draft = message.draft
        focus = message.focus
        takes = message.takes
        if (picking !== message.picking) { picking = message.picking; hovered = null; adopt() }
        return repaint()
      }
      case "reveal": {
        const place = places.get(message.id)
        const element = place instanceof Range ? place.startContainer.parentElement : place
        element?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })
        return
      }
      case "covered": {
        if (!covered) pageHeight = document.documentElement.scrollHeight
        covered = message.height
        paint()
        return uncover()
      }
      case "clear-selection": return window.getSelection()?.removeAllRanges()
      case "reset-field": {
        const field = fields.get(message.name)
        if (field) writeField(field, field.initial)
        return
      }
      case "restore": {
        for (const [name, state] of Object.entries(message.fields)) {
          const field = fields.get(name)
          try { if (field) writeField(field, JSON.parse(state)) } catch {}
        }
        if (message.scroll) scrollTo({ left: message.scroll.x, top: message.scroll.y, behavior: "instant" })
        // What it said while it waited behind the page being read was not taken.
        toldHash = null
        tellHash()
      }
    }
  }

  function start() {
    document.documentElement.append(host)
    adopt()
    gatherFields()
    addEventListener("scroll", () => {
      post({ type: "scroll", x: scrollX, y: scrollY })
      repaint()
    }, { capture: true, passive: true })
    addEventListener("resize", () => {
      repaint()
      // A phone's keyboard shortens the frame under the box being typed in.
      const at = document.activeElement
      if (at && isField(at)) at.scrollIntoView({ block: "nearest" })
    })
    addEventListener("load", repaint)
    addEventListener("hashchange", tellHash)
    // A page that reloads itself ("Start over") asks as another site and is refused, so the board loads it afresh. One
    // that leaves the moment it has loaded would do so again on every load, so it is let go.
    addEventListener("pagehide", (event) => {
      if (event.persisted || !(navigator.userActivation?.hasBeenActive || performance.now() - began > 1000)) return
      // A hash set on the way out has not been heard of yet.
      tellHash()
      post({ type: "leaving" })
    })
    new MutationObserver((records) => {
      if (records.every((r) => host.contains(r.target))) return
      if (records.some((r) => r.type !== "attributes" || r.attributeName === "hidden")) {
        index = null
        gatherFields()
        tellAsks()
      }
      repaint()
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open"] })
    addEventListener("message", (event) => {
      if (event.source !== window.parent || event.data?.frizz !== "page-port" || port) return
      port = event.ports[0]
      port.onmessage = (e) => take(e.data)
      asked = asks()
      // Of several, the last this theme draws that Frizz will take (web pageFeedback.ts): a picture the page carries.
      const icon = [...document.querySelectorAll('link[rel~="icon" i]')].filter((link) => /^data:image\//i.test(link.href) && matchMedia(link.media).matches).at(-1)?.href
      post({ type: "ready", title: document.title, icon, asks: asked })
    })
    window.parent.postMessage({ frizz: "page-hello" }, "*")
  }
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", start)
  else start()
})()`


// The tags are plain strings: Nub and esbuild write a closing one as `<\/script>`, which a raw template keeps.
const BRIDGE_BYTES = Buffer.from("<script>" + BRIDGE + "</script>")
const BRIDGE_TAG = createHash("sha256").update(BRIDGE_BYTES).digest("base64url").slice(0, 8)

/** The page's bytes with the script appended. */
export function withPageBridge(page: Buffer): Buffer<ArrayBuffer> {
  return Buffer.concat([page, BRIDGE_BYTES])
}

/** The validator of a page served with the script: the file's own, and the script's, so a new build is a new entity. */
export function pageBridgeEtag(fileEtag: string): string {
  return fileEtag.replace(/"$/, `-${BRIDGE_TAG}"`)
}
