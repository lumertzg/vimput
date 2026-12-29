"use strict"

function lowerBound(offsets, target) {
  let low = 0
  let high = offsets.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (offsets[mid] < target) low = mid + 1
    else high = mid
  }
  return low
}

// These ranges have no combining marks or joining characters. Fields use LF.
const complexText = /[^\x00-\u02ff\u4e00-\u9fff]/
const latinKinds = []
let vimGraphemes

function simpleUnit(code) {
  return code < 0x300 || code >= 0x4e00 && code <= 0x9fff
}

function vimCharKind(code) {
  const char = String.fromCodePoint(code)
  return /\s/.test(char) ? 0 : /[\p{L}\p{N}_]/u.test(char) ? 1 : 2
}

function vimSegments(value) {
  vimGraphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" })
  return vimGraphemes.segment(value)
}

function vimLength(value) {
  if (!complexText.test(value)) return value.length

  let length = 0
  for (const _ of vimSegments(value)) length++
  return length
}

function vimDistance(value, from, to) {
  return Math.sign(to - from) * vimLength(value.slice(Math.min(from, to), Math.max(from, to)))
}

// Compare whole spans in native code, halving only when a span crosses the edit.
function commonLength(a, b, limit, suffix = false) {
  let matched = 0
  for (let size = limit; size; size >>>= 1) {
    while (matched + size <= limit) {
      const left = suffix ? a.length - matched - size : matched
      const right = suffix ? b.length - matched - size : matched
      if (a.slice(left, left + size) !== b.slice(right, right + size)) break
      matched += size
      if (matched === limit) return matched
    }
  }
  return matched
}

function vimDifference(before, after, prefixLimit = Infinity) {
  const limit = Math.min(before.length, after.length)
  let from = commonLength(before, after, Math.min(limit, prefixLimit))

  // Native editing can expand an edit whose selection splits a grapheme.
  const beforeText = new VimText(before)
  const afterText = new VimText(after)
  while (beforeText.floor(from) !== from || afterText.floor(from) !== from) {
    from = Math.min(beforeText.floor(from), afterText.floor(from))
  }

  const suffix = commonLength(before, after, limit - from, true)
  let to = before.length - suffix
  let end = after.length - suffix
  while (beforeText.floor(to) !== to || afterText.floor(end) !== end) {
    to++
    end++
  }

  return { from, removed: before.slice(from, to), inserted: after.slice(from, end) }
}

class VimText {
  constructor(value) {
    this.value = value
    this.length = value.length
  }

  segment(at) {
    this.segments ??= vimSegments(this.value)
    return this.segments.containing(at)
  }

  floor(at) {
    if (at <= 0) return 0
    if (at >= this.length) return this.length
    if (simpleUnit(this.value.charCodeAt(at)) && simpleUnit(this.value.charCodeAt(at - 1))) return at
    return this.segment(at).index
  }

  next(at) {
    if (at + 1 >= this.length) return this.length
    if (simpleUnit(this.value.charCodeAt(at)) && simpleUnit(this.value.charCodeAt(at + 1))) return at + 1
    const { index, segment } = this.segment(at)
    return index + segment.length
  }

  previous(at) {
    return this.floor(at - 1)
  }

  shift(at, distance, sameLine = false) {
    if (!distance) return at
    const back = distance < 0
    if (Math.abs(distance) === 1) {
      if (sameLine && this.value[back ? at - 1 : at] === "\n") return at
      return back ? this.previous(at) : this.next(at)
    }

    if (back) {
      const to = at + distance
      // Include the unit before the target in case it starts a grapheme.
      if (to > 0) {
        const span = this.value.slice(to - 1, at)
        if (!complexText.test(span) && (!sameLine || !span.includes("\n"))) return to
      }

      const limit = sameLine ? this.lineStart(at) : 0
      if (to <= limit) return limit
      while (distance++ < 0 && at > limit) at = this.previous(at)
    } else {
      const limit = sameLine ? this.lineEnd(at) : this.length
      const to = at + distance
      if (to >= limit) return limit
      if (!complexText.test(this.value.slice(at, to + 1))) return to
      while (distance-- > 0 && at < limit) at = this.next(at)
    }
    return at
  }

  column(at) {
    return vimLength(this.value.slice(this.lineStart(at), at))
  }

  atColumn(start, column) {
    return this.shift(start, column, true)
  }

  lineStart(at) {
    return at === 0 ? 0 : this.value.lastIndexOf("\n", at - 1) + 1
  }

  lineEnd(at) {
    const next = this.value.indexOf("\n", at)
    return next === -1 ? this.length : next
  }

  normal(at) {
    const eol = at === this.length || this.value[at] === "\n"
    return eol && at && this.value[at - 1] !== "\n" ? this.previous(at) : this.floor(at)
  }

  firstNonblank(at) {
    let first = this.lineStart(at)
    while (this.value[first] === " " || this.value[first] === "\t") first++
    return first
  }

  lastNonblank(at) {
    let last = this.lineEnd(at)
    while (this.value[last - 1] === " " || this.value[last - 1] === "\t") last--
    return this.shift(last, -1, true)
  }

  lineOffset(at, distance) {
    let start = this.lineStart(at)
    while (distance > 0) {
      const end = this.lineEnd(start)
      if (end === this.length) break
      start = end + 1
      distance--
    }
    while (distance < 0 && start > 0) {
      start = this.lineStart(start - 1)
      distance++
    }
    return start
  }

  lineRange(a, b) {
    return {
      from: this.lineStart(Math.min(a, b)),
      to: this.lineEnd(Math.max(a, b)),
      linewise: true,
    }
  }

  wordKind(at, big) {
    if (at >= this.length) return 0
    const code = this.value.codePointAt(at)
    if (code >= 0x4e00 && code <= 0x9fff) return 1
    const kind = code < 256 ? latinKinds[code] ??= vimCharKind(code) : vimCharKind(code)
    return big && kind ? 1 : kind
  }

  wordStart(at, big, kind, start = 0) {
    while (at > start) {
      const prev = this.previous(at)
      if (this.wordKind(prev, big) !== kind) break
      at = prev
    }
    return at
  }

  wordEnd(at, big, kind = this.wordKind(at, big), end = this.length) {
    while (at < end && this.wordKind(at, big) === kind) at = this.next(at)
    return at
  }

  // Vim distinguishes words, punctuation runs and whitespace. WORDs only split on whitespace.
  wordMove(at, key, count) {
    const big = key === key.toUpperCase()
    const motion = key.toLowerCase()
    const back = motion === "b"
    while (count-- > 0 && (back ? at > 0 : at < this.length)) {
      if (back) {
        at = this.previous(at)
        while (at && !this.wordKind(at, big)) {
          if (this.value[at] === "\n" && this.value[at - 1] === "\n") break
          at = this.previous(at)
        }
        const kind = this.wordKind(at, big)
        if (kind) at = this.wordStart(at, big, kind)
        continue
      }

      if (motion === "e") {
        at = this.wordEnd(this.next(at), big, 0)
        if (at === this.length) return this.previous(at)
      }

      const kind = this.wordKind(at, big)
      if (kind) at = this.wordEnd(at, big, kind)
      if (motion === "e") at = this.previous(at)
      else {
        while (at < this.length && !this.wordKind(at, big)) {
          const empty = this.value[at] === "\n" && this.value[at + 1] === "\n"
          at = this.next(at)
          if (empty) break
        }
      }
    }
    return at
  }

  object(at, key, literal, count) {
    const around = key === "a"
    const big = literal === "W"
    if (!big && literal !== "w") return this.delimiterObject(at, literal, around, count)

    if (at === this.length || this.value[at] === "\n") return
    const start = this.lineStart(at)
    const end = this.lineEnd(at)

    const kind = this.wordKind(at, big)
    let from = this.wordStart(at, big, kind, start)
    let to = this.wordEnd(at, big, kind, end)
    if (around && !kind && to < end) to = this.wordEnd(to, big)

    while (--count > 0 && to < this.length) {
      if (around) to = this.wordEnd(to, big, 0)
      to = this.wordEnd(to, big)
    }

    if (around && kind) {
      const endOfWord = to
      to = this.wordEnd(to, big, 0, this.lineEnd(to))
      if (to === endOfWord) from = this.wordStart(from, big, 0, start)
    }
    return { from, to }
  }

  delimiterObject(at, delimiter, around, count) {
    const pair = ["()b", "[]", "{}B", "<>"].find(pair => pair.includes(delimiter))
    if (pair) {
      const [opening, closing] = pair
      // A closing delimiter under the cursor belongs to the current pair.
      let from = at
      for (; from >= 0; from--) {
        if (this.value[from] === opening && --count === 0) break
        if (from < at && this.value[from] === closing) count++
      }
      if (from < 0) return

      let depth = 1
      for (let i = from + 1; i < this.length; i++) {
        if (this.value[i] === opening) depth++
        if (this.value[i] === closing && --depth === 0) {
          return { from: from + (around ? 0 : 1), to: i + (around ? 1 : 0) }
        }
      }
    } else if (["\"", "'", "`"].includes(delimiter)) {
      const start = this.lineStart(at)
      const end = this.lineEnd(at)
      let from
      let escaped = false
      for (let i = start; i < end; i++) {
        const char = this.value[i]
        if (!escaped && char === delimiter) {
          if (from === undefined) from = i
          else if (i >= at) return { from: from + (around ? 0 : 1), to: i + (around ? 1 : 0) }
          else from = undefined
        }
        escaped = !escaped && char === "\\"
      }
    }
  }
}
