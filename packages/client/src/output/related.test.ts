import type { GraphEdge, GraphNode, TaskGraph } from "@cello/contract/links"
import { describe, expect, it } from "vitest"
import { relatedText } from "./related.ts"

const NOW = 1_763_200_000_000
const DAY = 86_400_000

const blank = { key: null, projectKey: "CEL", status: null, statusCategory: null, docKind: null, slug: null, at: NOW - DAY }
const task = (n: number, title: string, status: string, depth = 1): GraphNode =>
  ({ ...blank, id: `t${n}`, type: "task", depth, title, key: `CEL-${n}`, status, statusCategory: "unstarted" })
const page = (slug: string, title: string, depth = 1): GraphNode =>
  ({ ...blank, id: `d-${slug}`, type: "document", depth, title, docKind: "page", slug })
const edge = (kind: GraphEdge["kind"], from: string, to: string, via: GraphEdge["via"] = []): GraphEdge => ({ kind, from, to, via })

const graph = (nodes: GraphNode[], edges: GraphEdge[], extra: Partial<TaskGraph> = {}): TaskGraph =>
  ({ root: "t1", depth: 1, nodes, edges, truncated: false, ...extra })

const root = task(1, "Links between tasks and pages", "In Progress", 0)

describe("cello related's text", () => {
  it("prints the task, then each kind of link under its heading with a count, and leaves out the empty ones", () => {
    const text = relatedText(graph(
      [
        root,
        task(2, "Semantic search and a knowledge graph", "Done"),
        task(3, "Typed relations", "Todo"),
        task(4, "Show a task's commits", "Todo"),
        task(5, "Graph view", "Backlog"),
        page("semantic-search", "Semantic search report"),
        page("plan", "The plan"),
      ],
      [
        edge("subtask", "t1", "t2"),
        edge("subtask", "t3", "t1"),
        edge("mention", "t1", "t4", [{ type: "description", id: "t1" }]),
        edge("mention", "t5", "t1", [{ type: "comment", id: "c1" }, { type: "comment", id: "c2" }]),
        edge("page", "d-semantic-search", "t1"),
        edge("mention", "d-plan", "t1"),
      ],
    ))
    expect(text.split("\n")).toEqual([
      "CEL-1  In Progress  Links between tasks and pages",
      "Parent",
      "  CEL-2  Done  Semantic search and a knowledge graph",
      "Subtasks (1)",
      "  CEL-3  Todo  Typed relations",
      "Mentions (1)",
      "  CEL-4  Todo  Show a task's commits  in the description",
      "Mentioned by (1)",
      "  CEL-5  Backlog  Graph view  in 2 comments",
      "Pages (2)",
      "  semantic-search  page  Semantic search report  linked",
      "  plan             page  The plan                mentions it",
    ])
  })

  it("says what links a task to what: where it was written, in a comment, several comments", () => {
    const via = (...types: Array<"description" | "comment">) => types.map((type, i) => ({ type, id: `x${i}` }))
    const text = relatedText(graph(
      [root, task(2, "A", "Todo"), task(3, "B", "Todo"), task(4, "C", "Todo")],
      [edge("mention", "t1", "t2", via("comment")), edge("mention", "t1", "t3", via("comment", "comment")), edge("mention", "t1", "t4", via("description", "comment", "comment", "comment"))],
    ))
    expect(text.split("\n").slice(2)).toEqual([
      "  CEL-2  Todo  A  in a comment",
      "  CEL-3  Todo  B  in 2 comments",
      "  CEL-4  Todo  C  in the description and 3 comments",
    ])
  })

  it("two steps away: the tasks and pages reached through another, and what they're reached through", () => {
    const text = relatedText(graph(
      [root, task(2, "Child", "Todo"), page("plan", "The plan"), task(6, "Far task", "Todo", 2), page("notes", "Notes", 2)],
      [
        edge("subtask", "t2", "t1"),
        edge("page", "d-plan", "t1"),
        edge("page", "d-plan", "t6"),
        edge("mention", "t2", "t6", [{ type: "description", id: "t2" }]),
        edge("page", "d-notes", "t2"),
      ],
      { depth: 2 },
    ))
    expect(text.split("\n").slice(-3)).toEqual([
      "Two steps away (2)",
      "  CEL-6  Todo  Far task  through CEL-2 and plan",
      "  notes  page  Notes     through CEL-2",
    ])
  })

  it("a task nothing links to says so, and a graph cut at its limit says that", () => {
    expect(relatedText(graph([root], []))).toBe(
      "CEL-1  In Progress  Links between tasks and pages\n\nNothing links to CEL-1 yet.",
    )
    const others = Array.from({ length: 199 }, (_, i) => task(i + 2, `Task ${i + 2}`, "Todo"))
    const cut = relatedText(graph([root, ...others], others.map((n) => edge("subtask", n.id, "t1")), { truncated: true }))
    expect(cut.split("\n").slice(-3)).toEqual(["  CEL-200  Todo  Task 200", "", "Showing the first 200 linked items."])
  })
})
