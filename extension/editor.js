"use strict"

const vimRegisters = new Map()
const vimControlKeys = { "[": "Escape", Escape: "Escape", d: "C-d", u: "C-u", f: "C-f", b: "C-b", r: "C-r" }
const vimMotionAliases = {
  ArrowLeft: "h", ArrowDown: "j", ArrowUp: "k", ArrowRight: "l",
  Backspace: "h", Home: "0", End: "$", PageDown: "C-f", PageUp: "C-b",
}
const vimVerticalMoves = { j: 1, k: -1, "C-d": 0.5, "C-u": -0.5, "C-f": 1, "C-b": -1 }
const vimShortcuts = { x: "dl", X: "dh", s: "cl", S: "cc", D: "d$", C: "c$", Y: "y$" }
const vimCountLimit = 1000000
const vimUndoLimit = 10
// Bound count expansion before allocating a repeated register on the page thread.
const vimRepeatLimit = 1024 * 1024

class Editor {
  constructor(field, initial) {
    this.field = field
    this.inline = field instanceof HTMLInputElement
    this.cursor = new Cursor(field)
    this.mode = "INSERT"
    this.value = initial.value
    this.text = new VimText(initial.value)
    this.head = initial.start
    this.undoStack = []
    this.redoStack = []
    this.clearCommand()
    this.insertSession = {
      value: this.value, head: this.head, count: 1,
      repeat: { action: "insert", key: "i", count: 1 },
    }
  }

  get visual() {
    return this.mode.startsWith("V")
  }

  normal(head) {
    this.mode = "NORMAL"
    this.head = this.text.normal(head)
    this.visualMotions = undefined
  }

  clearCommand() {
    this.command = { count: 0 }
    this.leaderUntil = 0
  }

  adopt(value) {
    if (this.value === value) return
    this.value = value
    this.text = new VimText(value)
    this.goal = undefined
    if (this.search) this.search.matches = undefined
  }

  // A native cursor move separates two edits. Replaying a single diff would
  // overwrite the untouched text between them with text from the old location.
  insertNavigation(input, key) {
    const session = this.insertSession
    const offset = this.selectionHead(input)
    if (session.moving) {
      const { key, before } = session.moving
      const distance = vimDistance(input.value, before, offset)
      session.steps.push({ key, distance })
      session.offset = offset
      session.moving = undefined
    }
    if (!key) return

    this.recordInsert(input)
    session.readyValue = input.value
    session.moving = { key, before: offset }
  }

  recordInsert(input) {
    const session = this.insertSession
    session.steps ??= []
    const ready = session.readyValue ?? session.value
    if (ready === input.value) return

    const change = vimDifference(ready, input.value, session.offset)
    const after = change.from + change.inserted.length
    session.steps.push({
      distance: vimDistance(ready, session.offset ?? change.from, change.from),
      removed: vimLength(change.removed),
      inserted: change.inserted,
      caret: vimDistance(input.value, after, this.selectionHead(input)),
    })
    return change
  }

  escape(input) {
    this.input = input
    const session = this.insertSession
    const offset = this.selectionHead(input)
    this.adopt(input.value)
    const change = session.value !== this.value && this.recordInsert(input)
    let head = offset
    if (change && !change.removed && change.inserted && session.count > 1 && offset === change.from + change.inserted.length) {
      const insert = this.repeated(change.inserted, session.count - 1)
      if (insert && this.apply(offset, offset, insert)) head += insert.length
    }

    this.mode = "NORMAL"
    this.insertSession = undefined
    this.head = this.text.shift(head, -1, true)
    if (session.value !== this.value) {
      // A single native edit already has the exact undo delta.
      const single = change && session.readyValue === undefined && head === offset
      this.remember(single ? change : vimDifference(session.value, this.value), session.head)
      const { repeat, steps } = session
      this.lastChange = { ...repeat, steps }
    }

    return this.finish()
  }

  selectionHead(input) {
    return input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd
  }

  sync(input) {
    const { selectionStart: from, selectionEnd: to, selectionDirection: direction } = input
    const unchanged = this.value === input.value
    if (unchanged && from === this.rendered?.from && to === this.rendered.to &&
      (from === to || direction === this.rendered.direction)) return true

    this.input = input
    const previousHead = this.head
    const change = unchanged ? undefined : vimDifference(this.value, input.value)
    this.adopt(input.value)
    if (from === to) this.normal(from)
    else this.setVisual({ from: this.text.floor(from), to }, direction === "backward")

    this.goal = undefined
    this.visualMotions = undefined
    this.clearCommand()
    if (change) this.remember(change, previousHead)
    return this.finish()
  }

  key(event, input, leader = " ") {
    const key = event.ctrlKey ? vimControlKeys[event.key] : event.key
    if (!key || ["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(key)) return true
    this.input = input
    this.center = false
    this.readKey(key, event.timeStamp, leader)
    return this.finish()
  }

  finish() {
    const input = this.input
    this.input = undefined
    if (!input || !this.field.matches(":focus")) return false

    const visual = this.visual
    let { from, to, linewise } = visual ? this.visualRange() : { from: this.head, to: this.head }
    if (linewise && to < this.value.length) to++
    const direction = visual && this.head < this.anchor ? "backward" : "forward"
    if (input.selectionStart !== from || input.selectionEnd !== to ||
      from !== to && input.selectionDirection !== direction) {
      input.setSelectionRange(from, to, direction)
    }
    this.rendered = { from, to, direction }

    const pending = this.command.operator || this.command.prefix === "r"
    const shape = this.mode === "INSERT" ? "insert" : visual ? "visual" : pending ? "pending" : "normal"
    this.cursor.update(shape, this.head, this.center, this.text)
    return true
  }

  apply(from, to, inserted) {
    const input = this.input
    if (!input) return false
    if (this.value.slice(from, to) === inserted) return true

    // Native edits keep the browser undo stack and notify page input listeners.
    const limit = this.field.maxLength
    if (limit >= 0 && this.value.length - (to - from) + inserted.length > limit ||
      this.inline && inserted.includes("\n")) {
      return false
    }

    const expected = this.value.slice(0, from) + inserted + this.value.slice(to)

    // Chromium can extend a selection past a zero-width joiner. Include the
    // neighboring grapheme explicitly so the native edit preserves it.
    while (from > 0 && this.value[from - 1] === "\u200d") {
      const start = this.text.previous(from)
      inserted = this.value.slice(start, from) + inserted
      from = start
    }
    while (to < this.value.length && this.value[to - 1] === "\u200d") {
      const end = this.text.next(to)
      inserted += this.value.slice(to, end)
      to = end
    }

    if (input.selectionStart !== from || input.selectionEnd !== to) input.setSelectionRange(from, to)
    document.execCommand(inserted ? "insertText" : "delete", false, inserted)
    this.input = readField(this.field)
    const actual = this.input?.value
    if (actual !== expected || !this.field.matches(":focus")) {
      this.input = undefined
      return false
    }

    this.adopt(actual)
    return true
  }

  remember(change, previousHead) {
    if (change.removed === change.inserted) return
    if (this.undoStack.length === vimUndoLimit) this.undoStack.shift()
    this.undoStack.push({ ...change, previousHead, head: this.head })
    this.redoStack.length = 0
  }

  change(from, to, inserted, head, repeat) {
    const previousHead = this.head
    const before = this.value
    if (!this.apply(from, to, inserted)) return false

    this.normal(head)

    // Deleting a separator can merge adjacent graphemes, moving the undo boundaries.
    const end = from + inserted.length
    const merged = this.text.floor(from) !== from || this.text.floor(end) !== end
    const delta = merged ? vimDifference(before, this.value) : { from, removed: before.slice(from, to), inserted }
    this.remember(delta, previousHead)
    if (before !== this.value && repeat) this.lastChange = repeat
    return true
  }

  repeated(value, count) {
    if (!value || count === 1) return value
    const limit = this.field.maxLength
    const size = value.length * count
    if (size > vimRepeatLimit || limit >= 0 && size > limit) return
    return value.repeat(count)
  }

  history(redo, count) {
    const source = redo ? this.redoStack : this.undoStack
    const target = redo ? this.undoStack : this.redoStack
    while (count-- > 0 && source.length) {
      const change = source.at(-1)
      const { from, removed, inserted, previousHead, head } = change
      if (!this.apply(from, from + (redo ? removed : inserted).length, redo ? inserted : removed)) return
      source.pop()
      target.push(change)
      this.head = this.text.normal(redo ? head : previousHead)
    }
  }

  beginInsert(offset, repeat, count, replay, from = offset, to = offset, replacement = "") {
    const value = this.value
    if (replay) {
      // Build the entire dot change before touching the page. A rejected replacement
      // (for example maxlength) must never leave just the deletion applied.
      let result = new VimText(value.slice(0, from) + replacement + value.slice(to))
      let cursor = offset
      for (const step of replay) {
        if (step.key === "End") cursor = result.lineEnd(cursor)
        else if (step.key === "Home") cursor = result.lineStart(cursor)
        else cursor = result.shift(cursor, step.distance)
        if (step.key) continue

        const insert = this.repeated(step.inserted, count)
        if (insert === undefined) return
        const end = result.shift(cursor, step.removed)
        result = new VimText(result.value.slice(0, cursor) + insert + result.value.slice(end))
        cursor = result.shift(cursor + insert.length, step.caret)
      }

      const delta = vimDifference(value, result.value)
      if (!this.apply(delta.from, delta.from + delta.removed.length, delta.inserted)) return

      const previousHead = this.head
      this.head = this.text.shift(cursor, -1, true)
      this.remember(delta, previousHead)
      return
    }

    if (!this.apply(from, to, replacement)) return
    this.insertSession = { value, head: this.head, offset, repeat, count }
    if (value !== this.value) this.insertSession.readyValue = this.value
    this.mode = "INSERT"
    this.head = offset
  }

  insert(key, count, replay) {
    const head = this.head
    const repeat = { action: "insert", key, count }
    if (key === "o" || key === "O") {
      if (this.inline) return

      const start = this.text.lineStart(head)
      const end = this.text.lineEnd(head)
      const indent = this.value.slice(start, this.text.firstNonblank(head))
      // Splitting the next block at its start keeps Chromium from nesting it.
      const append = key === "o" && end === this.value.length
      const from = key === "O" ? start : append ? end : end + 1
      const inserted = append ? "\n" + indent : indent + "\n"
      const offset = from + indent.length + (append ? 1 : 0)
      this.beginInsert(offset, repeat, count, replay, from, from, inserted)
      return
    }

    let offset = head
    if (key === "a") offset = this.text.shift(head, 1, true)
    if (key === "I") offset = this.text.firstNonblank(head)
    if (key === "A") offset = this.text.lineEnd(head)
    this.beginInsert(offset, repeat, count, replay)
  }

  visualRange(forceLines = false) {
    const { anchor, head, text } = this
    if (forceLines || this.mode === "V-LINE") return text.lineRange(anchor, head)
    return { from: Math.min(anchor, head), to: text.next(Math.max(anchor, head)) }
  }

  setVisual(range, backward = false) {
    this.mode = range.linewise ? "V-LINE" : "VISUAL"
    const end = range.from === range.to ? range.from : this.text.previous(range.to)
    this.anchor = backward ? end : range.from
    this.head = backward ? range.from : end
  }

  toggleVisual(key) {
    const mode = key === "V" ? "V-LINE" : "VISUAL"
    if (this.mode === "NORMAL") {
      this.anchor = this.head
      this.visualMotions = { mode, steps: [] }
    } else if (this.mode !== mode) {
      this.visualMotions?.steps.push({ mode })
    }
    if (this.mode === mode) this.normal(this.head)
    else this.mode = mode
  }

  writeRegister(name, text, linewise, operator) {
    const value = { text, linewise }
    if (name === "_") return
    vimRegisters.set('"', value)
    if (!name && operator === "y") vimRegisters.set("0", value)
    if (!name && operator !== "y") {
      if (!linewise && !text.includes("\n")) {
        vimRegisters.set("-", value)
      } else {
        for (let number = 9; number > 1; number--) {
          const previous = vimRegisters.get(String(number - 1))
          if (previous) vimRegisters.set(String(number), previous)
        }
        vimRegisters.set("1", value)
      }
    }

    if (name && name !== '"') {
      const lower = name.toLowerCase()
      const previous = name === lower ? undefined : vimRegisters.get(lower)
      const combined = previous ? {
        text: previous.text + (previous.linewise ? "\n" : "") + text,
        linewise: previous.linewise || linewise,
      } : value
      vimRegisters.set(lower, combined)
      if (previous) vimRegisters.set('"', combined)
    }

    if (name === "+" || name === "*") {
      navigator.clipboard?.writeText(text + (linewise && !this.inline ? "\n" : "")).catch(() => {})
    }
  }

  operate(operator, range, register, repeat, replay) {
    if (!range) return
    let { from, to, linewise } = range
    if (from === to && !linewise && operator !== "c") return

    this.writeRegister(register, this.value.slice(from, to), linewise, operator)
    if (operator === "y") return this.normal(this.visual ? from : this.head)

    if (operator === "c") {
      if (linewise) from = this.text.firstNonblank(from)
      this.beginInsert(from, repeat, 1, replay, from, to)
      return
    }

    if (!linewise) return this.change(from, to, "", from, repeat)
    if (to < this.value.length) to++
    else if (from > 0) from--

    const remaining = new VimText(this.value.slice(0, from) + this.value.slice(to))
    const at = range.firstNonblank ? remaining.firstNonblank(from)
      : remaining.atColumn(remaining.lineStart(from), this.text.column(this.head))
    this.change(from, to, "", at, repeat)
  }

  paste(key, count, name, saved) {
    const register = saved ?? vimRegisters.get((name || '"').toLowerCase())
    if (!register) return
    const linewise = register.linewise && !this.inline
    const text = this.inline && register.linewise ? register.text.replaceAll("\n", " ") : register.text
    let from = this.head
    let to = from
    let inserted = this.repeated(linewise ? text + "\n" : text, count)
    if (inserted === undefined) return
    let displaced
    let head

    if (this.visual) {
      const range = this.visualRange()
      from = range.from
      to = range.to
      if (linewise) {
        inserted = inserted.slice(0, -1)
        if (!range.linewise) inserted = "\n" + inserted + "\n"
        head = from + (range.linewise ? 0 : 1)
      } else {
        head = range.linewise ? from : from + new VimText(inserted).previous(inserted.length)
      }
      if (key === "p") displaced = { text: this.value.slice(from, to), linewise: range.linewise }
    } else if (linewise) {
      const start = this.text.lineStart(from)
      const end = this.text.lineEnd(from)
      from = key === "P" ? start : Math.min(end + 1, this.value.length)
      to = from
      const append = key === "p" && end === this.value.length
      if (append) inserted = "\n" + inserted.slice(0, -1)
      head = from + (append ? 1 : 0) + new VimText(text).firstNonblank(0)
    } else {
      if (key === "p") from = this.text.shift(from, 1, true)
      to = from
      head = new VimText(this.value.slice(0, from) + inserted).previous(from + inserted.length)
    }

    if (this.change(from, to, inserted, head, { action: "paste", key, count, register }) && displaced) {
      this.writeRegister(undefined, displaced.text, displaced.linewise, "d")
    }
  }

  rows() {
    if (!(this.field instanceof HTMLTextAreaElement)) return 1
    const height = parseFloat(getComputedStyle(this.field).lineHeight)
    return height ? Math.max(1, Math.floor(this.field.clientHeight / height)) : this.field.rows
  }

  motion(key, count, explicit, operator, literal) {
    const { text, head, value } = this
    const vertical = vimVerticalMoves[key]
    if (vertical) {
      const rows = key.length > 1 ? this.rows() : 1
      const distance = Math.sign(vertical) * Math.max(1, Math.floor(Math.abs(vertical) * rows)) * count
      const from = text.lineOffset(head, distance)
      if (from === text.lineStart(head)) return
      const goal = this.goal ?? text.column(head)
      return { at: text.atColumn(from, goal), linewise: true, goal }
    }

    switch (key) {
      case "h": return { at: text.shift(head, -count, true) }
      case "l":
      case " ": return { at: text.shift(head, count, true) }
      case "0": return { at: text.lineStart(head) }
      case "^": return { at: text.firstNonblank(head) }
      case "g_": return { at: text.lastNonblank(text.lineOffset(head, count - 1)), inclusive: true }
      case "$": {
        const line = text.lineOffset(head, count - 1)
        const end = text.lineEnd(line)
        return { at: end > line ? text.previous(end) : end, inclusive: end > line, goal: Infinity }
      }
      case "+":
      case "-":
      case "_": {
        const distance = key === "+" ? count : key === "-" ? -count : count - 1
        return { at: text.firstNonblank(text.lineOffset(head, distance)), linewise: true }
      }
      case "|": return { at: text.atColumn(text.lineStart(head), count - 1) }
      case "gg":
      case "G": {
        const base = key === "G" && !explicit ? value.length : 0
        return { at: text.firstNonblank(text.lineOffset(base, count - 1)), linewise: true }
      }
      case "w":
      case "W": {
        if (!operator) return { at: text.wordMove(head, key, count) }
        const big = key === "W"
        if (operator === "c" && text.wordKind(head, big)) {
          return { at: count === 1 ? text.wordEnd(head, big) : text.next(text.wordMove(head, big ? "E" : "e", count)) }
        }

        const last = text.wordMove(head, key, count - 1)
        const at = text.wordMove(last, key, 1)
        const end = text.lineEnd(last)
        if (at <= end) return { at, linewise: at === value.length && text.lineStart(head) === text.lineEnd(head) }

        // An operator's last w stops before the line break, except on an empty line.
        if (text.lineStart(last) === end) {
          return { at: last, linewise: text.lineStart(head) === head, firstNonblank: true }
        }
        return { at: end }
      }
      case "b":
      case "B": return { at: text.wordMove(head, key, count) }
      case "e":
      case "E": return { at: text.wordMove(head, key, count), inclusive: true }
      case "f":
      case "t":
      case "F":
      case "T": return this.find(key, literal, count)
      case ";":
      case ",": {
        const previous = this.lastFind
        if (!previous) return
        const reversed = { f: "F", t: "T", F: "f", T: "t" }
        const find = key === "," ? reversed[previous.key] : previous.key
        return this.find(find, previous.literal, count, true)
      }
      case "/":
      case "?":
      case "n":
      case "N": {
        if (key === "/" || key === "?") {
          const query = window.prompt(key, this.search?.query ?? "")
          if (query === null) return
          if (query) {
            if (query !== this.search?.query) {
              try {
                const pattern = new RegExp(query, /\p{Lu}/u.test(query) ? "gu" : "giu")
                this.search = { pattern, query }
              } catch {
                return
              }
            }
            this.search.direction = key === "/" ? 1 : -1
          }
        }
        return this.searchMotion(count, key === "N")
      }
    }
  }

  find(key, literal, count, repeat = false) {
    const { text, value, head } = this
    const forward = key === "f" || key === "t"
    const till = key === "t" || key === "T"
    const start = forward ? 0 : text.lineStart(head)
    const end = forward ? text.lineEnd(head) : value.length
    let at = head

    if (repeat && till) at = forward ? text.next(at) : text.previous(at)
    while (count-- > 0) {
      if (!forward && at === start) return
      at = forward ? value.indexOf(literal, at + 1) : value.lastIndexOf(literal, at - 1)
      if (at < start || at >= end) return
    }

    if (!repeat) this.lastFind = { key, literal }
    if (till) at = forward ? text.previous(at) : text.next(at)
    return { at: text.floor(at), inclusive: forward }
  }

  searchMotion(count, reversed) {
    if (!this.search) return
    const { pattern, direction } = this.search
    const forward = reversed ? direction < 0 : direction > 0
    const { offsets, iterator } = this.search.matches ??= { offsets: [], iterator: this.value.matchAll(pattern) }

    // Forward searches only need matches up to the destination. Wrapping needs the full count.
    const target = this.head + Number(forward)
    let first = lowerBound(offsets, target)
    while (forward ? first + count > offsets.length : first === offsets.length || first < count) {
      const match = iterator.next().value
      if (!match) break
      if (match.index < target) first++
      offsets.push(match.index)
    }
    if (!offsets.length) return

    const next = (first + (forward ? count - 1 : -count)) % offsets.length
    return { at: this.text.floor(offsets.at(next)) }
  }

  move(key, count, explicit, literal) {
    const motion = this.motion(key, count, explicit, undefined, literal)
    const center = ["/", "?", "n", "N", "C-d", "C-u", "C-f", "C-b"].includes(key)
    if (center) this.visualMotions = undefined
    else this.visualMotions?.steps.push({ key, count, explicit, literal })
    if (!motion) return

    this.head = key === "$" && this.mode === "VISUAL"
      ? this.text.lineEnd(motion.at) : this.text.normal(motion.at)
    this.goal = motion.goal
    this.center = center
  }

  operatorMotion(operator, key, count, explicit, register, literal, replay) {
    const repeat = { action: "operator", operator, key, count, explicit, register, literal }
    let range
    if (key === operator) {
      range = this.text.lineRange(this.head, this.text.lineOffset(this.head, count - 1))
    } else if (key === "i" || key === "a") {
      range = this.text.object(this.head, key, literal, count)
    } else {
      const motion = this.motion(key, count, explicit, operator, literal)
      if (!motion) return
      if (motion.linewise) {
        range = this.text.lineRange(this.head, motion.at)
        range.firstNonblank = motion.firstNonblank
      } else {
        const from = Math.min(this.head, motion.at)
        let to = Math.max(this.head, motion.at)
        if (motion.inclusive) to = this.text.next(to)
        range = { from, to }
      }
    }

    this.goal = undefined
    this.operate(operator, range, register, repeat, replay)
  }

  visualObject(key, literal, count) {
    this.visualMotions?.steps.push({ key, literal, count, object: true })
    const range = this.text.object(this.head, key, literal, count)
    if (range) this.setVisual(range)
  }

  repeatVisualSelection({ mode, steps }, forceLines) {
    const { head, goal } = this
    this.mode = mode
    this.anchor = head
    for (const step of steps) {
      if (step.mode) this.mode = step.mode
      else if (step.object) this.visualObject(step.key, step.literal, step.count)
      else this.move(step.key, step.count, step.explicit, step.literal)
    }

    const range = this.visualRange(forceLines)
    this.mode = "NORMAL"
    this.head = head
    this.goal = goal
    return range
  }

  visualOperator(operator, register, forceLines) {
    const range = this.visualRange(forceLines)
    const motions = this.visualMotions
    this.visualMotions = undefined
    if (operator === "y") return this.operate(operator, range, register)

    const { linewise, from, to } = range
    const count = motions ? 0 : linewise ? this.value.slice(from, to).split("\n").length
      : vimLength(this.value.slice(from, to))
    const repeat = { action: "visual", operator, register, motions, forceLines, linewise, count }
    this.operate(operator, range, register, repeat)
  }

  repeatChange(override) {
    const edit = this.lastChange
    if (!edit) return

    const { key, operator, register, literal, steps } = edit
    const count = override ?? edit.count
    switch (edit.action) {
      case "insert": return this.insert(key, count, steps)
      case "replace": return this.replace(literal, count)
      case "join": return this.join(count)
      case "paste": return this.paste(key, count, undefined, register)
      case "operator":
        return this.operatorMotion(operator, key, count, edit.explicit || override !== undefined, register, literal, steps)
      case "visual": {
        let range
        if (edit.motions && override === undefined) {
          range = this.repeatVisualSelection(edit.motions, edit.forceLines)
        } else if (edit.linewise) {
          range = this.text.lineRange(this.head, this.text.lineOffset(this.head, count - 1))
        } else {
          range = { from: this.head, to: this.text.shift(this.head, count) }
        }
        return this.operate(operator, range, register, edit, steps)
      }
    }
  }

  replace(literal, count) {
    const { text, head } = this
    const visual = this.visual
    const range = visual ? this.visualRange() : { from: head, to: text.shift(head, count, true) }
    const { from, to } = range
    if (from === to) return

    const selected = this.value.slice(from, to)
    const length = vimLength(selected)
    if (!visual && length !== count) return

    const inserted = visual && selected.includes("\n")
      ? selected.split("\n").map(line => literal.repeat(vimLength(line))).join("\n")
      : literal.repeat(length)
    const nextHead = visual ? from : from + inserted.length - literal.length
    this.change(from, to, inserted, nextHead, { action: "replace", literal, count: length })
  }

  join(count) {
    const { text, head, value } = this
    const from = text.lineStart(head)
    let end = text.lineEnd(head)
    if (end === value.length) return

    let inserted = value.slice(from, end)
    for (let remaining = Math.max(2, count) - 1; remaining > 0 && end < value.length; remaining--) {
      const start = end + 1
      end = text.lineEnd(start)
      const tail = value.slice(text.firstNonblank(start), end)
      if (inserted && tail && !/[ \t]$/.test(inserted) && !tail.startsWith(")")) inserted += " "
      inserted += tail
    }

    // Replace only the separators, preserving the first and last text nodes.
    const delta = vimDifference(value.slice(from, end), inserted)
    const first = from + delta.from
    this.change(first, first + delta.removed.length, delta.inserted, head, { action: "join", count })
  }

  moveLines(down, count) {
    const { text, value } = this
    const { from, to } = text.lineRange(this.anchor, this.head)
    const first = down ? from : text.lineOffset(from, -count)
    const last = down ? text.lineEnd(text.lineOffset(to, count)) : to
    if (down ? to === value.length : from === 0) return

    const selected = value.slice(from, to)
    const neighbor = down ? value.slice(to + 1, last) : value.slice(first, from - 1)
    const insert = down ? neighbor + "\n" + selected : selected + "\n" + neighbor
    const destination = first + (down ? neighbor.length + 1 : 0)
    const boundary = this.field.isContentEditable && last < value.length
    if (!this.apply(first, boundary ? last + 1 : last, boundary ? insert + "\n" : insert)) return

    const previousHead = this.head
    const backward = this.head < this.anchor
    this.mode = "V-LINE"
    this.visualMotions = undefined
    this.anchor = backward ? destination + selected.length : destination
    this.head = backward ? destination : this.text.lineStart(destination + selected.length)
    this.remember({ from: first, removed: value.slice(first, last), inserted: insert }, previousHead)
  }

  readKey(raw, time, leader) {
    const command = this.command
    let { operator, prefix, register } = command

    if (raw === "Escape") {
      this.normal(this.head)
      this.clearCommand()
      this.goal = undefined
      return
    }

    const count = Math.min(vimCountLimit, (command.operatorCount || 1) * (command.count || 1))
    const explicit = Boolean(command.count || command.operatorCount > 1)

    if (prefix === '"') {
      if (/^[a-zA-Z0-9"+*_-]$/.test(raw)) command.register = raw
      command.prefix = undefined
      return
    }

    if (prefix && prefix !== "g") {
      this.clearCommand()
      if (!/^.$/u.test(raw)) return
      if (prefix === "r") {
        if (!operator) this.replace(raw, count)
      } else if (operator) {
        this.operatorMotion(operator, prefix, count, explicit, register, raw)
      } else if (this.visual && ["i", "a"].includes(prefix)) {
        this.visualObject(prefix, raw, count)
      } else this.move(prefix, count, explicit, raw)
      return
    }

    const aliased = vimMotionAliases[raw] ?? raw
    const key = prefix === "g" ? "g" + aliased : aliased
    // A second y or Y can complete the shortcut even when it's the leader.
    const clipboard = !operator && (key === "y" || key === "Y") && this.leaderUntil && time <= this.leaderUntil
    if (!prefix && !operator && key === leader && !clipboard) {
      this.leaderUntil = time + 300
      return
    }

    if (!prefix && /^[0-9]$/.test(key) && (key !== "0" || command.count)) {
      command.count = Math.min(vimCountLimit, command.count * 10 + Number(key))
      return
    }

    if (clipboard) register = "+"
    this.leaderUntil = 0
    const visual = this.visual
    if (/^["gfFtTr]$/.test(key) || (operator || visual) && (key === "i" || key === "a")) {
      command.prefix = key
      return
    }

    if (!operator && !visual && /^[dcy]$/.test(key)) {
      this.command = { operator: key, operatorCount: count, count: 0, register }
      return
    }

    this.clearCommand()
    if (operator) return this.operatorMotion(operator, key, count, explicit, register)
    if (key === "v" || key === "V") return this.toggleVisual(key)
    if (key === "p" || key === "P") return this.paste(key, count, register)

    if (visual) {
      if (key === "J" || key === "K") return this.moveLines(key === "J", count)
      if (/^[dDcCyYxXsS]$/.test(key)) {
        const action = vimShortcuts[key]?.[0] ?? key
        return this.visualOperator(action, register, /^[DCYS]$/.test(key))
      }
    } else {
      if (/^[iaIAoO]$/.test(key)) return this.insert(key, count)
      if (vimShortcuts[key]) {
        const [action, motion] = vimShortcuts[key]
        return this.operatorMotion(action, motion, count, explicit, register)
      }
      if (key === "J") return this.join(count)
      if (key === "u" || key === "C-r") return this.history(key === "C-r", count)
      if (key === ".") return this.repeatChange(explicit ? count : undefined)
    }

    this.move(key, count, explicit)
  }
}
