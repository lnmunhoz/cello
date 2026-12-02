// What @cello/ui adds on top of the library, rendered to markup. It lives here because packages/ui may import
// only React, @ui-sdk/react and lucide-react, and rendering needs react-dom (scripts/boundaries.ts).
import { Button, ButtonLink, Checkbox, Collapsible, CollapsibleChevron, CollapsiblePanel, CollapsibleTrigger, FacetOption, Field, Input, Select, Switch } from "@cello/ui"
import { createElement as h, isValidElement, type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

describe("Button's tooltip", () => {
  it("names an icon button in a tooltip, not a native title, and keeps its aria-label", () => {
    const html = renderToStaticMarkup(h(Button, { variant: "ghost", size: "icon", "aria-label": "Close", tooltip: "Close" }, "×"))
    expect(html).toContain('aria-label="Close"')
    expect(html).toMatch(/role="tooltip"[^>]*>Close</)
    expect(html).not.toContain("title=")
  })

  it("shows the shortcut's keys in the tooltip and announces them on the button", () => {
    const html = renderToStaticMarkup(h(Button, { tooltip: "Copy key", shortcut: "mod+shift+c" }, "CEL-1"))
    expect(html).toContain('aria-keyshortcuts="')
    expect(html).toMatch(/role="tooltip"[^>]*>Copy key<span[^>]*aria-hidden="true"/)
  })

  it("renders a plain button without one", () => {
    const html = renderToStaticMarkup(h(Button, null, "Go"))
    expect(html).not.toContain("tooltip")
  })

  // React keeps a DOM node, and its focus, only while the element types down to it stay the same.
  const shape = (element: ReactElement): unknown[] => {
    const { children } = element.props as { children?: unknown }
    const first = Array.isArray(children) ? children[0] : children
    return isValidElement(first) ? [element.type, ...shape(first)] : [element.type]
  }

  it("keeps its element while a tooltip given as a prop comes and goes, so a focused button keeps focus", () => {
    const on = Button({ tooltip: "Copies the first 50, as shown", children: "Copy" })
    const off = Button({ tooltip: undefined, children: "Copy" })
    expect(shape(off)).toEqual(shape(on))
    expect(renderToStaticMarkup(off)).not.toContain('role="tooltip"')
  })

  it("turns its tooltip off and closed while the button is disabled, and on again after", () => {
    // A disabled button gets no pointerleave in Chromium, and the library's hover leave does nothing once the tooltip
    // is disabled, so an open bubble would stay. A closed one is held closed while disabled, then left to hover again.
    const tooltipOf = (element: ReactElement) => element.props as { disabled?: boolean; open?: boolean }
    expect(tooltipOf(Button({ tooltip: "Send", disabled: true, children: "Send" }))).toMatchObject({ disabled: true, open: false })
    expect(tooltipOf(Button({ tooltip: undefined, children: "Send" }))).toMatchObject({ disabled: true, open: false })
    const enabled = tooltipOf(Button({ tooltip: "Send", children: "Send" }))
    expect(enabled.disabled).toBe(false)
    expect(enabled.open).toBeUndefined()
  })

  it("keeps its element while the button turns disabled and back", () => {
    const enabled = Button({ tooltip: "Send", children: "Send" })
    const disabled = Button({ tooltip: "Send", disabled: true, children: "Send" })
    expect(shape(disabled)).toEqual(shape(enabled))
  })

  it("works on a ButtonLink too", () => {
    const html = renderToStaticMarkup(h(ButtonLink, { href: "https://example.com", "aria-label": "Open in new tab", tooltip: "Open in new tab" }, "↗"))
    expect(html).toMatch(/<a [^>]*href="https:\/\/example.com"/)
    expect(html).toMatch(/role="tooltip"[^>]*>Open in new tab</)
  })
})

describe("Collapsible", () => {
  const disclosure = (props: { defaultOpen?: boolean }) =>
    renderToStaticMarkup(
      h(Collapsible, props, h(CollapsibleTrigger, { variant: "card" }, h(CollapsibleChevron), "Build 12"), h(CollapsiblePanel, null, h("p", null, "Its changes"))),
    )

  it("adds no box of its own around the trigger and the panel, so the parent's layout holds", () => {
    expect(disclosure({})).toMatch(/^<div[^>]*class="contents"/)
  })

  it("starts closed: the trigger says so and the panel isn't in the page", () => {
    const html = disclosure({})
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain("Its changes")
  })

  it("opens with its panel, and the chevron in the trigger turns with it", () => {
    const html = disclosure({ defaultOpen: true })
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain("Its changes")
    expect(html).toMatch(/<svg[^>]*group-data-open\/collapsible:rotate-90/)
  })
})

describe("Field", () => {
  it("names its control by the label and describes it with the hint, with no id from the caller", () => {
    const html = renderToStaticMarkup(h(Field, { label: "Key", hint: "Used in task keys", children: h(Input) }))
    const label = /<label[^>]*id="([^"]+)"[^>]*for="([^"]+)"/.exec(html)
    expect(label).not.toBeNull()
    expect(html).toContain(`id="${label![2]}"`)
    expect(html).toContain(`aria-labelledby="${label![1]}"`)
    expect(html).toMatch(/aria-describedby="[^"]+"/)
    expect(html).not.toContain("aria-invalid")
  })

  it("marks the control invalid and shows the error as an alert in place of the hint", () => {
    const html = renderToStaticMarkup(h(Field, { label: "Key", hint: "Used in task keys", error: "Taken", children: h(Input) }))
    expect(html).toContain('aria-invalid="true"')
    expect(html).toMatch(/role="alert"[^>]*>Taken</)
    expect(html).not.toContain("Used in task keys")
  })
})

describe("Checkbox", () => {
  it("is the library's checkbox, with the tick only while checked", () => {
    expect(renderToStaticMarkup(h(Checkbox, { checked: true, "aria-label": "CEL-1" }))).toMatch(/role="checkbox"[^>]*aria-checked="true"[\s\S]*<svg/)
    expect(renderToStaticMarkup(h(Checkbox, { checked: false, "aria-label": "CEL-1" }))).not.toContain("<svg")
  })

  it("makes a filter row the checkbox itself", () => {
    const html = renderToStaticMarkup(h(FacetOption, { id: "label-bug", name: "bug", checked: "on", count: 3, onToggle: () => {} }))
    expect(html).toMatch(/<button[^>]*role="checkbox"[^>]*aria-checked="true"|<button[^>]*aria-checked="true"[^>]*role="checkbox"/)
    expect(html).toContain('data-facet-option="label-bug"')
  })
})

describe("a control with the library's hidden form input", () => {
  // The library puts an absolutely positioned input beside the control. Without a positioned box of our own around
  // both, it is placed against some ancestor outside the scrolling panel the control sits in, and stretches the page
  // past it (CEL-25: the filter panel in a short window).
  it.each([
    ["Checkbox", () => h(Checkbox, { checked: true, "aria-label": "CEL-1" })],
    ["FacetOption", () => h(FacetOption, { id: "label-bug", name: "bug", checked: "on", count: 3, onToggle: () => {} })],
    ["Switch", () => h(Switch, { checked: true, "aria-label": "Show agent cursors" })],
    // Settings → Labels: a group chip on every label row, in a page that scrolls.
    ["Select", () => h(Select, { variant: "chip", label: "bug group", value: "type", options: [{ value: "type", label: "Type" }], onValueChange: () => {} })],
  ])("%s keeps it inside a positioned box", (_, element) => {
    const html = renderToStaticMarkup(element())
    expect(html).toMatch(/<(input|textarea)[^>]*aria-hidden="true"/)
    expect(html).toMatch(/^<(span|div) class="relative[ "][^>]*>[\s\S]*<(input|textarea)[^>]*>[\s\S]*<\/\1>$/)
  })
})
