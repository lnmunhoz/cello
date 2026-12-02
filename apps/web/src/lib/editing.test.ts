import { describe, expect, it } from "vitest"
import { holdsDraft, isEditing, isTextEntry } from "./editing.ts"

describe("a field that takes typing", () => {
  it("is a text input, a textarea or an editable element", () => {
    expect(isTextEntry({ tagName: "INPUT", type: "text" })).toBe(true)
    expect(isTextEntry({ tagName: "INPUT", type: "date" })).toBe(true)
    expect(isTextEntry({ tagName: "TEXTAREA" })).toBe(true)
    expect(isTextEntry({ tagName: "DIV", isContentEditable: true })).toBe(true)
  })

  it("isn't a button, a checkbox, a read-only or disabled field, or nothing", () => {
    expect(isTextEntry({ tagName: "BUTTON" })).toBe(false)
    expect(isTextEntry({ tagName: "INPUT", type: "checkbox" })).toBe(false)
    expect(isTextEntry({ tagName: "TEXTAREA", readOnly: true })).toBe(false)
    expect(isTextEntry({ tagName: "INPUT", type: "text", disabled: true })).toBe(false)
    expect(isTextEntry(null)).toBe(false)
  })
})

describe("a draft a reload would lose", () => {
  const field = (value: string, savesOnBlur = false) => ({ tagName: "INPUT", type: "text", value, savesOnBlur })

  it("is a textarea holding text: a comment or a note being written", () => {
    expect(holdsDraft([{ tagName: "TEXTAREA", value: "Looks good, but", savesOnBlur: false }])).toBe(true)
    expect(holdsDraft([{ tagName: "TEXTAREA", value: "  ", savesOnBlur: false }, { tagName: "TEXTAREA", value: "", savesOnBlur: false }])).toBe(false)
  })

  it("is a text input typed in and left, like Settings' New label name or New workspace name", () => {
    expect(holdsDraft([field("bug")])).toBe(true)
    expect(holdsDraft([field("")])).toBe(false)
  })

  it("isn't a field that shows the saved value and saves when it loses focus: a task's title, description or due date, a name in Settings", () => {
    expect(holdsDraft([field("Ship the reload bar", true), { tagName: "TEXTAREA", value: "The saved description", savesOnBlur: true }])).toBe(false)
  })

  it("isn't a field that takes no typing, like a checkbox", () => {
    expect(holdsDraft([{ tagName: "INPUT", type: "checkbox", value: "on", savesOnBlur: false }])).toBe(false)
  })

  it("isn't the hidden field a Select, Checkbox or Switch keeps its value in for forms", () => {
    // The library's form inputs are aria-hidden: a Select's textarea holds the chosen value, never typing.
    expect(holdsDraft([{ tagName: "TEXTAREA", value: "s1", savesOnBlur: false, ariaHidden: true }])).toBe(false)
    expect(holdsDraft([{ tagName: "INPUT", type: "text", value: "s1", savesOnBlur: false, ariaHidden: true }])).toBe(false)
  })
})

describe("whether a page is being edited", () => {
  // As much of a document as isEditing reads: nothing focused, no dialog, and these fields.
  const page = (...fields: Array<{ tagName: string; value: string; attributes?: Record<string, string> }>) =>
    ({
      activeElement: null,
      querySelector: () => null,
      querySelectorAll: () =>
        fields.map((f) => ({
          tagName: f.tagName,
          type: f.tagName === "TEXTAREA" ? "textarea" : "text",
          readOnly: false,
          disabled: false,
          value: f.value,
          hasAttribute: (name: string) => name in (f.attributes ?? {}),
          getAttribute: (name: string) => f.attributes?.[name] ?? null,
        })),
    }) as unknown as Document

  it("is idle with a Select showing a value: its hidden form textarea isn't a draft", () => {
    expect(isEditing(page({ tagName: "TEXTAREA", value: "s1", attributes: { "aria-hidden": "true", "data-slot": "select-form-input" } }))).toBe(false)
  })

  it("is editing with a comment typed and left", () => {
    expect(isEditing(page({ tagName: "TEXTAREA", value: "Looks good, but" }))).toBe(true)
  })
})
