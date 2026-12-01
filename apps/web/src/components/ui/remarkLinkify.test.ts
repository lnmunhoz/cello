import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { describe, expect, it } from "vitest"
import { remarkLinkify, type MdNode } from "./remarkLinkify.ts"

const run = (tree: MdNode) => {
  remarkLinkify()(tree)
  return tree
}

describe("remarkLinkify", () => {
  it("turns bare addresses in text into links", () => {
    const tree = run({ type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "PR: https://a.dev/pr/1." }] }] })
    expect(tree.children?.[0]?.children).toEqual([
      { type: "text", value: "PR: " },
      { type: "link", url: "https://a.dev/pr/1", title: null, children: [{ type: "text", value: "https://a.dev/pr/1" }] },
      { type: "text", value: "." },
    ])
  })

  it("leaves links, inline code and code blocks as they are", () => {
    const link = { type: "link", url: "https://a.dev", children: [{ type: "text", value: "https://b.dev" }] }
    const code = { type: "inlineCode", value: "https://c.dev" }
    const block = { type: "code", value: "curl https://d.dev" }
    const tree = run({ type: "root", children: [{ type: "paragraph", children: [link, code] }, block] })
    expect(tree).toEqual({ type: "root", children: [{ type: "paragraph", children: [link, code] }, block] })
  })

  it("reaches text nested in emphasis and lists", () => {
    const tree = run({
      type: "root",
      children: [{ type: "list", children: [{ type: "listItem", children: [{ type: "emphasis", children: [{ type: "text", value: "https://e.dev" }] }] }] }],
    })
    expect(tree.children?.[0]?.children?.[0]?.children?.[0]?.children?.[0]).toMatchObject({ type: "link", url: "https://e.dev" })
  })
})

describe("remarkLinkify: task keys", () => {
  const isTask = (key: string) => key === "CEL-3" || key === "CEL-8"

  it("links known keys to their task, marked with the key", () => {
    const tree: MdNode = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "After CEL-3, FOO-1." }] }] }
    remarkLinkify({ isTask })(tree)
    expect(tree.children?.[0]?.children).toEqual([
      { type: "text", value: "After " },
      { type: "link", url: "/CEL/3", title: null, data: { hProperties: { dataTaskLink: "CEL-3" } }, children: [{ type: "text", value: "CEL-3" }] },
      { type: "text", value: ", FOO-1." },
    ])
  })

  it("in rendered markdown: table cells link, code spans, code blocks and existing links don't", () => {
    const source = [
      "| Task | Notes |",
      "| --- | --- |",
      "| CEL-3 | after `cello task claim CEL-8` |",
      "",
      "```sh",
      "cello task submit CEL-3",
      "```",
      "",
      "[the other one](https://a.dev/CEL-8) and **CEL-8**",
    ].join("\n")
    const html = renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, [remarkLinkify, { isTask }]] }, source))
    expect(html).toContain('<td><a href="/CEL/3" data-task-link="CEL-3">CEL-3</a></td>')
    expect(html).toContain("<code>cello task claim CEL-8</code>")
    expect(html).toContain("cello task submit CEL-3\n</code></pre>")
    expect(html).toContain('<a href="https://a.dev/CEL-8">the other one</a>')
    expect(html).toContain('<strong><a href="/CEL/8" data-task-link="CEL-8">CEL-8</a></strong>')
    expect(html.match(/data-task-link/g)).toHaveLength(2)
  })

  it("turns cello:// and cello-dev:// task links for known projects into live task links and unwraps unknown projects to plain text", () => {
    const source = "See [CEL-3](cello://CEL-3), [cello://CEL-3](cello://CEL-3), [CEL-8](cello-dev://CEL-8) and [FOO-1](cello://FOO-1)."
    const html = renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, [remarkLinkify, { isTask }]] }, source))
    expect(html).toContain('<a href="/CEL/3" data-task-link="CEL-3">CEL-3</a>')
    expect(html).toContain('<a href="/CEL/3" data-task-link="CEL-3">cello://CEL-3</a>')
    expect(html).toContain('<a href="/CEL/8" data-task-link="CEL-8">CEL-8</a>')
    expect(html).not.toContain('data-task-link="FOO-1"')
    expect(html).not.toContain('href=""')
    expect(html).toContain("and FOO-1.")
  })

  it("rewrites cello://open?url=… to its http(s) URL (without credentials) and unwraps unsafe or malformed cello:// links", () => {
    const page = encodeURIComponent("http://127.0.0.1:4747/CEL/pages/notes")
    const creds = encodeURIComponent("https://user:pass@example.com/doc")
    const xss = encodeURIComponent("javascript:alert(1)")
    const source = `See [Notes](cello://open?url=${page}), [Doc](cello-dev://open?url=${creds}), [Bad](cello://open?url=${xss}), [Empty](cello://open) and [**nope**](cello://not-a-key).`
    const html = renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, [remarkLinkify, { isTask }]] }, source))
    expect(html).toContain('<a href="http://127.0.0.1:4747/CEL/pages/notes">Notes</a>')
    expect(html).toContain('<a href="https://example.com/doc">Doc</a>')
    expect(html).not.toContain("user:pass")
    expect(html).toContain(", Bad, Empty and <strong>nope</strong>.")
    expect(html).not.toContain('href=""')
  })

  it("rewrites custom-text cello:// task links to the task path without data-task-link so link text is kept", () => {
    const source = "See [the login bug](cello://CEL-3) and [**urgent** fix](cello-dev://CEL-8)."
    const html = renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, [remarkLinkify, { isTask }]] }, source))
    expect(html).toContain('<a href="/CEL/3">the login bug</a>')
    expect(html).toContain('<a href="/CEL/8"><strong>urgent</strong> fix</a>')
    expect(html).not.toContain("data-task-link")
  })
})
