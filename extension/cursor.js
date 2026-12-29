"use strict"

let cursorStyles, nativeBlock
const rules = `
  [data-vimput]:focus {
    caret-shape: block !important;
    caret-animation: manual !important;
  }
  [data-vimput="insert"]:focus {
    caret-shape: bar !important;
  }
  [data-vimput="pending"]:focus {
    caret-shape: underscore !important;
  }
  @supports not (caret-shape: block) {
    [data-vimput]:not([data-vimput="insert"]):focus {
      caret-color: transparent !important;
    }
  }
`

class Cursor {
  constructor(field) {
    this.field = field
    this.root = field.getRootNode()
    if (!cursorStyles) {
      nativeBlock = CSS.supports("caret-shape", "block")
      cursorStyles = new CSSStyleSheet()
      cursorStyles.replaceSync(rules)
    }
    this.root.adoptedStyleSheets.push(cursorStyles)

    this.refresh = () => {
      this.frame ||= requestAnimationFrame(() => this.paint())
    }
  }

  update(mode, offset, center, text) {
    const stationary = this.offset === offset && this.text === text && !center
    if (stationary && this.mode === mode) return
    this.offset = offset
    this.text = text

    if (this.mode !== mode) {
      this.mode = mode
      this.field.dataset.vimput = mode

      // Native carets disappear when a field has a selection.
      this.unwatch()
      if (mode === "visual" || mode !== "insert" && !nativeBlock) {
        this.block = document.createElement("div")
        this.block.setAttribute("aria-hidden", "true")
        this.block.style.cssText = "all:initial;position:fixed!important;pointer-events:none!important;z-index:2147483646!important;background:white!important;mix-blend-mode:difference!important"

        this.events = new AbortController()
        const options = { capture: true, signal: this.events.signal }
        window.addEventListener("scroll", this.refresh, options)
        if (this.root !== document) this.root.addEventListener("scroll", this.refresh, options)
        window.addEventListener("resize", this.refresh, options)
        this.observer = new ResizeObserver(this.refresh)
        this.observer.observe(this.field)
      }
    }

    if (stationary && !this.block) return
    this.reveal = true
    this.center = center
    this.refresh()
  }

  paint() {
    this.frame = 0
    const { field, reveal } = this
    this.reveal = false
    if (!this.block && field.scrollHeight <= field.clientHeight && field.scrollWidth <= field.clientWidth) return

    const input = readField(field)
    if (input?.value !== this.text.value) return this.block?.remove()

    const { clientHeight, clientWidth } = field
    const rect = field.getBoundingClientRect()
    const left = rect.left + field.clientLeft
    const top = rect.top + field.clientTop
    let { x, y, width, height } = measure(field, this.offset, this.text.next(this.offset), input)

    if (reveal) {
      // setSelectionRange leaves the viewport in place. Reuse the measured
      // caret for the overlay, accounting for clamped scroll distances.
      if (this.center || y < top || y + height > top + clientHeight) {
        const before = field.scrollTop
        field.scrollTop += y - top - (clientHeight - height) / 2
        y += before - field.scrollTop
      }
      if (x < left || x >= left + clientWidth - 4) {
        const before = field.scrollLeft
        field.scrollLeft += x - left - clientWidth / 2
        x += before - field.scrollLeft
      }
    }
    if (!this.block) return

    const w = width || parseFloat(getComputedStyle(field).fontSize) * 0.6
    const right = Math.min(x + w, left + clientWidth)
    const bottom = Math.min(y + height, top + clientHeight)
    const start = Math.max(left, x)
    const baseline = Math.max(top, this.mode === "pending" ? y + height * 0.8 : y)
    if (right <= start || bottom <= baseline) return this.block.remove()

    Object.assign(this.block.style, {
      left: start + "px", top: baseline + "px",
      width: right - start + "px", height: bottom - baseline + "px",
    })
    if (!this.block.isConnected) document.documentElement.prepend(this.block)
  }

  unwatch() {
    this.events?.abort()
    this.observer?.disconnect()
    this.block?.remove()
    this.block = undefined
  }

  destroy() {
    cancelAnimationFrame(this.frame)
    this.unwatch()
    delete this.field.dataset.vimput
    this.root.adoptedStyleSheets = this.root.adoptedStyleSheets.filter(sheet => sheet !== cursorStyles)
  }
}
