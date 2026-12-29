"use strict"

function measure(field, offset, end, input) {
  if (input.createValueRange) {
    const range = input.createValueRange(offset, end)
    const rect = range.getBoundingClientRect()
    range.disconnect?.()
    if (rect.height) return rect
  }

  // Older Chromium versions need a mirror for wrapped text.
  const style = getComputedStyle(field)
  const host = document.createElement("div")
  host.style.cssText = "all:initial!important;position:fixed!important;top:0!important;left:0!important;visibility:hidden!important;pointer-events:none!important"
  const mirror = document.createElement("div")
  host.attachShadow({ mode: "closed" }).append(mirror)
  mirror.style.cssText = "position:relative;box-sizing:border-box"
  for (const property of [
    "font", "lineHeight", "letterSpacing", "wordSpacing", "textTransform", "textIndent",
    "textAlign", "direction", "tabSize", "padding", "whiteSpace", "overflowWrap", "wordBreak",
  ]) mirror.style[property] = style[property]
  mirror.style.width = field.clientWidth + "px"
  if (field instanceof HTMLInputElement) mirror.style.whiteSpace = "pre"

  const caret = document.createElement("span")
  caret.style.cssText = "all:unset"
  caret.textContent = input.value.slice(offset, end) || "\u00a0"
  mirror.append(input.value.slice(0, offset), caret, input.value.slice(end))
  document.documentElement.append(host)
  const x = caret.offsetLeft
  const y = caret.offsetTop
  const height = caret.offsetHeight
  const width = caret.offsetWidth
  host.remove()

  const rect = field.getBoundingClientRect()
  const single = field instanceof HTMLInputElement
  return {
    x: rect.left + field.clientLeft + x - field.scrollLeft,
    y: rect.top + field.clientTop + (single ? (field.clientHeight - height) / 2 : y - field.scrollTop),
    width, height,
  }
}
