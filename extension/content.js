"use strict"

let field, initial, editor, escapeTarget
let handlingKey = false
let leader

chrome.storage.local.get("leader").then(settings => {
  leader = settings.leader
})

chrome.storage.local.onChanged.addListener(changes => {
  if (!changes.leader) return
  leader = changes.leader.newValue
  if (editor) editor.leaderUntil = 0
})

function editable(element) {
  if (element.isContentEditable) {
    return element.hasAttribute("contenteditable") && !element.matches('[aria-readonly="true"], .cm-content')
  }

  return (element instanceof HTMLTextAreaElement ||
    element instanceof HTMLInputElement && ["text", "search", "url", "tel"].includes(element.type))
    && !element.readOnly && !element.disabled
}

function reset() {
  if (editor) {
    window.removeEventListener("input", syncNative, true)
    window.removeEventListener("selectionchange", syncNative, true)
    editor.cursor.destroy()
  }
  releaseField()
  field = initial = editor = undefined
}

function start(element) {
  reset()
  field = element
  if (!field.isContentEditable) initial = { value: field.value, start: field.selectionStart }
}

window.addEventListener("focus", event => {
  const target = event.composedPath()[0]
  if (editable(target)) start(target)
}, true)

window.addEventListener("blur", event => {
  if (event.composedPath()[0] === field) reset()
}, true)

window.addEventListener("pointerdown", () => {
  if (editor) reset()
}, true)

// A page can dismiss the composer on either half of the same Escape press.
window.addEventListener("keyup", event => {
  if (!event.isTrusted || event.key !== "Escape") return

  const handled = escapeTarget && escapeTarget === event.composedPath()[0]
  escapeTarget = undefined
  if (handled) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
}, true)

// Native editing commands also fire input. Only import changes made outside Vim.
function syncNative() {
  if (handlingKey || !editor || editor.mode === "INSERT") return

  const input = editable(field) && readField(field)
  if (!input || !editor.sync(input)) reset()
}

window.addEventListener("keydown", event => {
  if (!event.isTrusted || event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey) return

  const { key, ctrlKey } = event
  const escape = key === "Escape" || ctrlKey && key === "["
  if (!escape && !editor) return

  if (editor?.insertSession) {
    const navigation = key.startsWith("Arrow") || key === "Home" || key === "End"
    if (editor.insertSession.moving || navigation) {
      const input = readField(field)
      if (!input) return reset()
      editor.insertNavigation(input, navigation ? key : undefined)
    }
    if (!escape) return
  }

  if (key === "Enter" && editor?.mode === "NORMAL") return
  if (key === "Tab" || ctrlKey && !vimControlKeys[key]) return

  const target = event.composedPath()[0]
  if (!editable(target)) return
  if (target !== field) start(target)
  if (!escape && !editor) return

  const input = readField(target)
  if (!input) return reset()

  event.preventDefault()
  event.stopImmediatePropagation()
  if (key === "Escape") escapeTarget = target

  handlingKey = true
  try {
    if (!editor) {
      editor = new Editor(field, initial ?? { value: input.value, start: input.selectionStart })
      initial = undefined
      window.addEventListener("input", syncNative, true)
      window.addEventListener("selectionchange", syncNative, true)
    }

    // Selection changes can arrive after the next keydown.
    const applied = editor.mode === "INSERT"
      ? editor.escape(input)
      : editor.sync(input) && editor.key(event, input, leader)
    if (!applied) reset()
  } catch (error) {
    reset()
    console.error("Vimput", error)
  } finally {
    handlingKey = false
  }
}, true)
