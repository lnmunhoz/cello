// The find bar's page (CEL-203): a field, the match count, previous and next, and close. Typing searches
// as you type; Enter goes to the next match, ⇧Enter to the previous, Esc closes. Everything it does
// goes through window.celloFind.
import type { CelloFindBridge } from "../ipc.ts"

declare global {
  interface Window {
    celloFind: CelloFindBridge
  }
}

const find = window.celloFind
const element = <T extends HTMLElement>(id: string): T => {
  const found = document.querySelector<T>(`#${id}`)
  if (found === null) throw new Error(`#${id} is missing from the page`)
  return found
}

const text = element<HTMLInputElement>("text")
const count = element<HTMLSpanElement>("count")
const previous = element<HTMLButtonElement>("previous")
const next = element<HTMLButtonElement>("next")
const close = element<HTMLButtonElement>("close")

const search = (direction: "next" | "previous") => find.command({ kind: "find", text: text.value, direction })

const renderButtons = () => {
  previous.disabled = next.disabled = text.value === ""
}

find.onState((state) => {
  count.textContent = state.label
  count.classList.toggle("none", state.none)
})
// ⌘F while open selects the text to type over; ⌘G / ⇧⌘G step from wherever the focus is.
find.onFocus(({ step, dark }) => {
  document.documentElement.classList.toggle("dark", dark)
  text.focus()
  text.select()
  if (step && text.value !== "") search(step)
})

text.addEventListener("input", () => {
  renderButtons()
  search("next")
})
text.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault()
    if (text.value !== "") search(event.shiftKey ? "previous" : "next")
  } else if (event.key === "Escape") {
    event.preventDefault()
    find.command({ kind: "close" })
  }
})
previous.addEventListener("click", () => search("previous"))
next.addEventListener("click", () => search("next"))
close.addEventListener("click", () => find.command({ kind: "close" }))
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !event.defaultPrevented) find.command({ kind: "close" })
})

renderButtons()
