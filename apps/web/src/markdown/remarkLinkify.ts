// A remark plugin: bare web addresses in markdown text become links (react-markdown only links
// `<https://…>` and `[text](url)` on its own), and so do the task keys `isTask` accepts (including
// `cello://KEY-n` links that chat and CLI output produce), as links to the task marked `data-task-link`
// (LiveTaskKey renders them). Code and other existing links are left alone.
import { formatTaskKey, taskPath } from "@cello/domain/taskKey"
import { linkFlavor, parseCelloLink } from "@cello/release/celloLink"
import { linkify, type LinkifyOptions } from "@cello/text/linkify"

/** The bits of an mdast node this plugin reads and writes. */
export interface MdNode {
  type: string
  value?: string
  url?: string
  title?: string | null
  data?: { hProperties?: Record<string, string> }
  children?: MdNode[]
}

const LEAVE = new Set(["link", "linkReference", "inlineCode", "code", "definition", "html"])

/** True when the link's label is just the bare task key or its original URL (gets the live key chip). */
const isBareKeyOrUrl = (node: MdNode, key: string, originalUrl: string): boolean => {
  if (!node.children || node.children.length !== 1 || node.children[0]!.type !== "text") return false
  const text = (node.children[0]!.value ?? "").trim()
  return text.toUpperCase() === key.toUpperCase() || text === originalUrl
}

/** Only http(s) URLs with credentials stripped, matching apps/desktop/src/links/celloLink.ts. */
const safeWebUrl = (raw: string): string | null => {
  const url = URL.parse(raw)
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null
  url.username = ""
  url.password = ""
  return url.href
}

/**
 * Rewrites `cello://` / `cello-dev://` links: known tasks become live task links, `cello://open?url=…`
 * becomes its safe http(s) URL (handled by ViewerLink), and any other cello:// link (unknown project,
 * unsafe target, malformed) unwraps to its children so it never renders an empty `<a href="">`.
 */
const rewriteCelloLink = (node: MdNode, options: LinkifyOptions): MdNode[] | null => {
  if (node.type !== "link" || !node.url || linkFlavor(node.url) === null) return null
  const target = parseCelloLink(node.url)
  if (target?.kind === "task") {
    const key = formatTaskKey(target.projectKey, target.number)
    if (options.isTask?.(key)) {
      const originalUrl = node.url
      node.url = taskPath(target.projectKey, target.number)
      if (isBareKeyOrUrl(node, key, originalUrl)) {
        node.data = { ...node.data, hProperties: { ...node.data?.hProperties, dataTaskLink: key } }
      }
      return [node]
    }
  } else if (target?.kind === "open") {
    const safe = safeWebUrl(target.url)
    if (safe !== null) {
      node.url = safe
      return [node]
    }
  }
  return node.children ?? []
}

const walk = (node: MdNode, options: LinkifyOptions) => {
  if (!node.children || LEAVE.has(node.type)) return
  node.children = node.children.flatMap((child): MdNode[] => {
    if (child.type !== "text" || child.value === undefined) {
      const rewritten = rewriteCelloLink(child, options)
      if (rewritten !== null) return rewritten
      walk(child, options)
      return [child]
    }
    const parts = linkify(child.value, options)
    if (!parts.some((part) => part.type !== "text")) return [child]
    return parts.map((part): MdNode => {
      switch (part.type) {
        case "text":
          return { type: "text", value: part.text }
        case "link":
          return { type: "link", url: part.url, title: null, children: [{ type: "text", value: part.text }] }
        case "task":
          return {
            type: "link",
            url: taskPath(part.projectKey, part.number),
            title: null,
            data: { hProperties: { dataTaskLink: part.key } },
            children: [{ type: "text", value: part.text }],
          }
      }
      return part satisfies never
    })
  })
}

/** `isTask`: whether to link a key; without it, keys stay text. */
export const remarkLinkify =
  (options: LinkifyOptions = {}) =>
  (tree: MdNode) =>
    walk(tree, options)
