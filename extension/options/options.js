const button = document.querySelector("#leader")
const reset = document.querySelector("#reset")
const hint = document.querySelector("#hint")
let leader = " "

function show(key = " ") {
  leader = key
  button.textContent = key === " " ? "Space" : key
  button.ariaPressed = "false"
  reset.disabled = key === " "
  hint.textContent = "Select the key to change it."
}

async function save(key) {
  try {
    await chrome.storage.local.set({ leader: key })
    show(key)
  } catch {
    show(leader)
    hint.textContent = "Could not save the leader key."
  }
}

button.addEventListener("click", () => {
  if (button.ariaPressed === "true") return show(leader)
  button.ariaPressed = "true"
  button.textContent = "…"
  hint.textContent = "Press a character or Space. Esc cancels."
})

button.addEventListener("keydown", event => {
  if (button.ariaPressed !== "true" || event.key === "Tab") return
  event.preventDefault()
  if (event.key === "Escape") return show(leader)
  if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return
  if (/^.$/u.test(event.key)) save(event.key)
})

button.addEventListener("blur", () => show(leader))
reset.addEventListener("click", () => save(" "))
chrome.storage.local.onChanged.addListener(changes => {
  if (changes.leader) show(changes.leader.newValue)
})

show((await chrome.storage.local.get("leader")).leader)
button.disabled = false
