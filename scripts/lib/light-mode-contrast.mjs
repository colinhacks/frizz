export async function measureTextContrast(page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext("2d", { willReadFrequently: true })
    const rgba = color => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      const p = [...ctx.getImageData(0, 0, 1, 1).data]
      return [p[0], p[1], p[2], p[3] / 255]
    }
    const over = (fg, bg) => {
      const alpha = fg[3] + bg[3] * (1 - fg[3])
      return [...fg.slice(0, 3).map((value, i) => alpha ? (value * fg[3] + bg[i] * bg[3] * (1 - fg[3])) / alpha : 0), alpha]
    }
    const luminance = rgb => rgb.slice(0, 3).map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0)
    const records = []
    const seen = new Set()
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const text = node.textContent.trim()
      if (!text || node.parentElement.closest("script,style,svg,[aria-hidden=true]")) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const rect = range.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1 || rect.top > innerHeight || rect.bottom < 0 || rect.left > innerWidth || rect.right < 0) continue
      const element = node.parentElement
      const hit = document.elementFromPoint(Math.max(0, Math.min(innerWidth - 1, rect.left + Math.min(rect.width / 2, 8))), Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2)))
      if (!hit || !(element.contains(hit) || hit.contains(element))) continue
      const style = getComputedStyle(element)
      let bg = [0, 0, 0, 0]
      // Clipped gradient text paints its stops, not its transparent CSS color. Check every
      // stop; this is conservative for Frizz's monotone muted-to-fg shimmer gradient.
      const colors = style.backgroundClip === "text" && style.backgroundImage !== "none"
        ? style.backgroundImage.match(/(?:rgba?|color)\([^)]*\)/g)
        : [style.color]
      if (!colors?.length) throw new Error(`Unsupported text gradient: ${style.backgroundImage}`)
      let foregrounds = colors.map(rgba)
      let opacity = 1
      for (let parent = element; parent; parent = parent.parentElement) {
        const css = getComputedStyle(parent)
        if (css.visibility === "hidden" || css.display === "none") { opacity = 0; break }
        opacity *= Number(css.opacity)
        // Group opacity applies to the painted background and foreground together.
        const backdrop = rgba(css.backgroundColor)
        bg = over(bg, backdrop)
        foregrounds = foregrounds.map(fg => over(fg, backdrop))
        bg[3] *= Number(css.opacity)
        foregrounds.forEach(fg => { fg[3] *= Number(css.opacity) })
      }
      if (opacity === 0) continue
      bg = over(bg, [255, 255, 255, 1])
      const b = luminance(bg)
      const ratio = Math.min(...foregrounds.map(fg => {
        const a = luminance(over(fg, [255, 255, 255, 1]))
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
      }))
      const key = `${style.color}/${bg}/${opacity}/${element.className}`
      if (seen.has(key)) continue
      seen.add(key)
      records.push({ text: text.slice(0, 100), ratio: +ratio.toFixed(2), color: style.color, background: bg.slice(0, 3).map(Math.round), opacity, className: element.className, disabled: !!element.closest("[disabled],[aria-disabled=true]"), size: style.fontSize })
    }
    return records.sort((a, b) => a.ratio - b.ratio)
  })
}

// `property` is a computed-style property whose color is the control's ink (`color`, `outlineColor`), or
// `focus`: whatever the element draws to show focus. Most of the app's controls draw it as a Tailwind ring
// (`outline-none focus-visible:ring-2`), a box-shadow, and `outline-none` leaves `outlineColor` reading
// the browser's own focus blue for an outline nobody sees: the Theme segments' focus measured 5.44:1 that
// way while their ring went unmeasured (2026-12-01). So `focus` reads the outline when one is drawn and
// the ring otherwise, and measures an outer ring against what is behind the element, not the element's
// own fill, which the ring does not touch.
export async function measureControlContrast(page, samples) {
  return page.evaluate(samples => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    const rgba = color => {
      ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      return [r, g, b, a / 255]
    }
    const over = (fg, bg) => [...fg.slice(0, 3).map((c, i) => c * fg[3] + bg[i] * (1 - fg[3])), 1]
    const lum = rgb => rgb.slice(0, 3).map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((s, c, i) => s + c * [.2126, .7152, .0722][i], 0)
    // Split a computed list on its top-level commas and spaces, leaving `rgb(…)` and friends whole.
    const split = (value, separator) => {
      const parts = []; let depth = 0, part = ""
      for (const ch of value) {
        if (ch === "(") depth++
        else if (ch === ")") depth--
        if (depth === 0 && ch === separator) { if (part.trim()) parts.push(part.trim()); part = "" } else part += ch
      }
      if (part.trim()) parts.push(part.trim())
      return parts
    }
    const shadow = layer => {
      const tokens = split(layer, " ")
      const lengths = tokens.filter(t => /^-?[\d.]+(px)?$/.test(t)).map(Number.parseFloat)
      const [x = 0, y = 0, blur = 0, spread = 0] = lengths
      return { inset: tokens.includes("inset"), color: tokens.filter(t => t !== "inset" && !/^-?[\d.]+(px)?$/.test(t)).join(" "), x, y, blur, spread }
    }
    const focusPaint = (style, selector) => {
      if (style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0) {
        return { color: style.outlineColor, inside: Number.parseFloat(style.outlineOffset) < 0 }
      }
      // A ring is the shadow layer with no offset and no blur, the widest when a ring-offset sits under it.
      const rings = style.boxShadow === "none" ? [] : split(style.boxShadow, ",").map(shadow)
        .filter(s => !s.x && !s.y && !s.blur && s.spread > 0 && rgba(s.color)[3] > 0)
      if (!rings.length) throw new Error(`No focus drawn on ${selector}: no outline and no ring`)
      const ring = rings.reduce((wide, s) => (s.spread > wide.spread ? s : wide))
      return { color: ring.color, inside: ring.inset }
    }
    return samples.map(({ selector, property, label }) => {
      const el = document.querySelector(selector)
      if (!el) throw new Error(`Missing contrast target ${selector}`)
      const own = getComputedStyle(el)
      const paint = property === "focus" ? focusPaint(own, selector) : { color: own[property], inside: true }
      const ancestors = []; let opacity = 1
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node); opacity *= Number(style.opacity)
        if (node !== el || paint.inside) ancestors.unshift(style.backgroundColor)
      }
      const bg = ancestors.reduce((bg, color) => over(rgba(color), bg), [255, 255, 255, 1])
      const color = paint.color, fg = rgba(color); fg[3] *= opacity
      const a = lum(over(fg, bg)), b = lum(bg)
      return { label, color, background: bg, ratio: +((Math.max(a, b) + .05) / (Math.min(a, b) + .05)).toFixed(2) }
    })
  }, samples)
}

export async function measureAppearanceInk(page, selector = 'button[aria-label="Thread width"]') {
  return page.evaluate(selector => {
    const trigger = document.querySelector(selector)
    if (!trigger) throw new Error(`No control at ${selector}`)
    const text = trigger.querySelector("span")
    const glyph = trigger.querySelector("svg")
    const probe = document.createElement("span")
    probe.style.cssText = "display:inline-block;width:0;height:0;padding:0;margin:0;border:0"
    text.append(probe)
    const baseline = probe.getBoundingClientRect().bottom
    probe.remove()
    const style = getComputedStyle(text)
    const ctx = document.createElement("canvas").getContext("2d")
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    const cap = ctx.measureText("H").actualBoundingBoxAscent
    const shapes = [...glyph.querySelectorAll("path,polyline,line,circle,rect")].map(el => el.getBoundingClientRect())
    const top = Math.min(...shapes.map(r => r.top)), bottom = Math.max(...shapes.map(r => r.bottom))
    return { font: document.documentElement.dataset.font, size: style.fontSize, capHeight: cap, capCenter: baseline - cap / 2, glyphCenter: (top + bottom) / 2, residual: +(baseline - cap / 2 - (top + bottom) / 2).toFixed(3) }
  }, selector)
}

export async function measureThreadTitleInk(page, selector) {
  return page.$eval(selector, title => {
    // The title and refresh hit boxes overlap by design, so use geometry rather than the
    // pixel-gap instrument (which would include the neighbouring mark in each sample).
    const node = [...title.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
    const span = document.createElement('span')
    title.insertBefore(span, node)
    span.append(node)
    const probe = document.createElement('span')
    probe.style.cssText = 'display:inline-block;width:0;height:0;padding:0;margin:0;border:0'
    span.append(probe)
    const baseline = probe.getBoundingClientRect().bottom
    const left = span.getBoundingClientRect().left
    probe.remove()
    const style = getComputedStyle(span)
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    const cap = ctx.measureText('H').actualBoundingBoxAscent
    const text = ctx.measureText(node.textContent)
    title.insertBefore(node, span)
    span.remove()
    const rects = [...title.parentElement.querySelectorAll('svg path,svg polyline')].map(el => el.getBoundingClientRect())
    const glyph = { left: Math.min(...rects.map(r => r.left)), top: Math.min(...rects.map(r => r.top)), bottom: Math.max(...rects.map(r => r.bottom)) }
    return {
      font: document.documentElement.dataset.font,
      residual: +(baseline - cap / 2 - (glyph.top + glyph.bottom) / 2).toFixed(3),
      gap: +(glyph.left - left - text.actualBoundingBoxRight).toFixed(3),
    }
  })
}
