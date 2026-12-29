"use strict"

// Index text nodes once per DOM revision. Moving the caret changes the
// selection, but doesn't require walking every paragraph in the composer.
let indexedField, textIndex
const fieldChanges = new MutationObserver(releaseField)

function releaseField() {
  fieldChanges.disconnect()
  indexedField = textIndex = undefined
}

function readField(field) {
  if (!field.isContentEditable) return field

  const selection = field.getRootNode().getSelection()
  if (!selection || !field.contains(selection.focusNode) || !field.contains(selection.anchorNode)) return

  if (indexedField !== field) {
    releaseField()
    indexedField = field
    fieldChanges.observe(field, {
      childList: true, characterDataOldValue: true, subtree: true, attributeFilter: ["contenteditable"],
    })
  }

  // A native editing command can mutate the DOM before observers run.
  const changes = fieldChanges.takeRecords()
  if (changes.length && !textIndex?.update(changes)) textIndex = undefined
  textIndex ??= indexComposer(field)
  if (!textIndex) return

  const { value, offset, point } = textIndex
  const anchor = offset(selection.anchorNode, selection.anchorOffset)
  const head = offset(selection.focusNode, selection.focusOffset)
  return {
    value,
    selectionStart: Math.min(anchor, head),
    selectionEnd: Math.max(anchor, head),
    selectionDirection: anchor > head ? "backward" : "forward",
    setSelectionRange(from, to, direction) {
      if (direction === "backward") [from, to] = [to, from]
      selection.setBaseAndExtent(...point(from), ...point(to))
    },
    createValueRange(from, to) {
      const range = document.createRange()
      range.setStart(...point(from))
      range.setEnd(...point(to))
      return range
    },
  }
}

function indexComposer(field) {
  // Only starts are searched and shifted on each edit. DOM references stay put.
  const starts = []
  const nodes = []
  const positions = []
  const firstRun = new WeakMap()
  let value = ""

  function addRun(node, index) {
    starts.push(value.length)
    nodes.push(node)
    positions.push(index)
  }

  function block(node) {
    return node?.nodeName === "P" || node?.nodeName === "DIV"
  }

  function visit(node) {
    firstRun.set(node, starts.length)
    if (node.nodeType === Node.TEXT_NODE) {
      addRun(node)
      value += node.data
      return true
    }

    // A plain text offset can't describe a selection inside an embedded widget.
    if (node !== field && (!block(node) && node.nodeName !== "SPAN" || node.contentEditable === "false")) return false

    let previousBlock = false
    let index = 0
    for (let child = node.firstChild; child; child = child.nextSibling, index++) {
      const isBlock = block(child)
      if (index && (isBlock || previousBlock)) value += "\n"

      if (child.nodeName === "BR") {
        // Browsers and ProseMirror use a final br to hold an empty caret position.
        firstRun.set(child, starts.length)
        addRun(node, index)
        if (child.nextSibling && !block(child.nextSibling)) value += "\n"
      } else if (!visit(child)) return false
      previousBlock = isBlock
    }

    if (!index) addRun(node, 0)
    return true
  }

  if (!visit(field)) return
  // Chromium can turn a trailing space into a nonbreaking space during an edit.
  value = value.replaceAll("\u00a0", " ")

  // Native edits usually touch just one text node. Structural changes need a new index.
  function update(changes) {
    const { target: node, oldValue } = changes[0]
    if (changes.some(change => change.type !== "characterData" || change.target !== node)) return false

    const index = firstRun.get(node)
    const start = starts[index]
    const delta = node.length - oldValue.length
    value = value.slice(0, start) + node.data.replaceAll("\u00a0", " ") + value.slice(start + oldValue.length)
    if (delta) {
      for (let i = index + 1; i < starts.length; i++) starts[i] += delta
    }
    return true
  }

  function offset(node, index) {
    if (node.nodeType === Node.TEXT_NODE) return starts[firstRun.get(node)] + index

    const child = node.childNodes[index]
    if (child) return starts[firstRun.get(child)]

    while (node.lastChild) node = node.lastChild
    return starts[firstRun.get(node)] + (node.length ?? 0)
  }

  function point(position) {
    const i = lowerBound(starts, position + 1) - 1
    return [nodes[i], positions[i] ?? position - starts[i]]
  }

  return { get value() { return value }, point, offset, update }
}
