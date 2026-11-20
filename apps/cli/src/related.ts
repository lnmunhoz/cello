// `cello related CEL-n` as text (CEL-215): the task, then what is linked to it under a heading with a count, one
// line per item, and with --depth 2 what those tasks and pages are linked to. Empty groups are left out.
import type { GraphEdge, GraphNode, MentionVia, TaskGraph } from "@cello/contract/links"
import { ago, andList, columns } from "./format.ts"

const DECISIONS = { approved: "approved", sent_back: "sent back", superseded: "superseded", withdrawn: "withdrawn" } as const

/** "CEL-12" for a task, the slug for a page: how a line names what it's reached through. */
const nameOf = (node: GraphNode): string => node.key ?? node.slug ?? node.title

/** Where a task's text names another task: "in the description", "in 3 comments", "in a review packet and a question". */
const writtenIn = (via: ReadonlyArray<MentionVia>): string => {
  const count = (type: MentionVia["type"]) => via.filter((v) => v.type === type).length
  const parts = [
    count("description") > 0 ? "the description" : null,
    count("comment") > 0 ? (count("comment") === 1 ? "a comment" : `${count("comment")} comments`) : null,
    count("packet") > 0 ? (count("packet") === 1 ? "a review packet" : `${count("packet")} review packets`) : null,
    count("ask") > 0 ? (count("ask") === 1 ? "a question" : `${count("ask")} questions`) : null,
  ].filter((p): p is string => p !== null)
  return parts.length === 0 ? "" : `in ${andList(parts)}`
}

export const relatedText = (graph: TaskGraph, options: { readonly now: number }): string => {
  const { now } = options
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const root = byId.get(graph.root)
  if (!root) return "Nothing to show."
  const taskLine = (n: GraphNode, ...more: string[]) => [n.key ?? "", n.status ?? "", n.title, ...more.filter((m) => m !== "")]
  const heading = columns([taskLine(root)])[0]!

  const edges = (predicate: (e: GraphEdge) => boolean) => graph.edges.filter(predicate)
  const nodesIn = (list: ReadonlyArray<GraphEdge>, end: "from" | "to", type: GraphNode["type"]) => {
    const ids = new Set(list.map((e) => e[end]))
    return graph.nodes.filter((n) => n.type === type && n.depth === 1 && ids.has(n.id))
  }
  const withVia = (list: ReadonlyArray<GraphEdge>, end: "from" | "to", id: string) =>
    list.filter((e) => e[end] === id).flatMap((e) => e.via)

  const sections: string[][] = []
  const section = (title: string, rows: ReadonlyArray<ReadonlyArray<string>>) => {
    if (rows.length > 0) sections.push([title, ...columns(rows).map((line) => `  ${line}`)])
  }
  const group = (title: string, rows: ReadonlyArray<ReadonlyArray<string>>) => section(`${title} (${rows.length})`, rows)

  // Tasks: its parent, its subtasks, the tasks its own text names, the tasks whose text names it.
  const subtasks = edges((e) => e.kind === "subtask")
  section("Parent", nodesIn(subtasks.filter((e) => e.from === root.id), "to", "task").map((n) => taskLine(n)))
  group("Subtasks", nodesIn(subtasks.filter((e) => e.to === root.id), "from", "task").map((n) => taskLine(n)))
  const mentions = edges((e) => e.kind === "mention")
  const named = mentions.filter((e) => e.from === root.id)
  group("Mentions", nodesIn(named, "to", "task").map((n) => taskLine(n, writtenIn(withVia(named, "to", n.id)))))
  const namedBy = mentions.filter((e) => e.to === root.id)
  group("Mentioned by", nodesIn(namedBy, "from", "task").map((n) => taskLine(n, writtenIn(withVia(namedBy, "from", n.id)))))

  // Pages: linked to the task, or only naming it.
  const linked = new Set(edges((e) => e.kind === "page" && e.to === root.id).map((e) => e.from))
  const naming = new Set(namedBy.map((e) => e.from))
  group(
    "Pages",
    graph.nodes
      .filter((n) => n.type === "document" && n.depth === 1 && (linked.has(n.id) || naming.has(n.id)))
      .map((n) => [n.slug ?? "", n.docKind ?? "", n.title, linked.has(n.id) ? "linked" : "mentions it"]),
  )

  // Questions and review packets on it, with a packet's links under it.
  group(
    "Questions",
    graph.nodes.filter((n) => n.type === "ask" && n.depth === 1).map((n) => [n.askState ?? "", n.title, ago(n.at, now)]),
  )
  const packets = graph.nodes.filter((n) => n.type === "packet" && n.depth === 1)
  if (packets.length > 0) {
    const rows = packets.map((n) => [n.decision ? DECISIONS[n.decision] : "open", n.title, ago(n.at, now)])
    const lines = columns(rows)
    // The URLs line up under the packet's title.
    const indent = " ".repeat(2 + Math.max(...rows.map((r) => r[0]!.length)) + 2)
    sections.push([
      `Review packets (${packets.length})`,
      ...packets.flatMap((n, i) => [
        `  ${lines[i]}`,
        ...edges((e) => e.kind === "link" && e.from === n.id).map((e) => `${indent}${byId.get(e.to)?.url ?? e.to}`),
      ]),
    ])
  }

  // With --depth 2: the tasks and pages a step further, and which of the nearer ones they're reached through.
  const far = graph.nodes.filter((n) => n.depth === 2 && (n.type === "task" || n.type === "document"))
  group(
    "Two steps away",
    far.map((n) => {
      const through = graph.nodes.filter((m) =>
        m.depth === 1 && (m.type === "task" || m.type === "document") &&
        graph.edges.some((e) => (e.from === n.id && e.to === m.id) || (e.to === n.id && e.from === m.id)))
      const reached = through.length > 0 ? `through ${andList(through.map(nameOf))}` : ""
      return n.type === "task" ? taskLine(n, reached) : [n.slug ?? "", n.docKind ?? "", n.title, reached].filter((cell) => cell !== "")
    }),
  )

  if (sections.length === 0) return `${heading}\n\nNothing links to ${root.key ?? "it"} yet.`
  const lines = [heading, ...sections.flat()]
  if (graph.truncated) lines.push("", `Showing the first ${graph.nodes.length} linked items.`)
  return lines.join("\n")
}
