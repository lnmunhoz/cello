// What @cello/ui adds on top of the library, rendered to markup. It lives here because packages/ui may import
// only React, @ui-sdk/react and lucide-react, and rendering needs react-dom (scripts/boundaries.ts).
import { Button, ButtonLink, Collapsible, CollapsibleChevron, CollapsiblePanel, CollapsibleTrigger } from "@cello/ui"
import { createElement as h } from "react"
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
