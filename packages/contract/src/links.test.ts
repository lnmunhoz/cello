// The graph `task.related` returns (CEL-215). A newer server may add link kinds (`commit`, CEL-115) and node
// types; an older CLI or board reads them as `other` instead of failing the whole graph.
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { GraphEdge, GraphNode, LINK_KINDS, TaskGraph } from "./links.ts"

const node = {
  id: "t1", type: "task", depth: 0, title: "Links between tasks", key: "CEL-215", projectKey: "CEL", status: "In Progress",
  statusCategory: "started", taskId: null, docKind: null, slug: null, decision: null, askState: null, url: null, at: 5,
}

describe("TaskGraph", () => {
  it("decodes a graph with every kind of node and edge, and encodes it back as it came", () => {
    const graph = {
      root: "t1",
      depth: 1,
      nodes: [
        node,
        { ...node, id: "t2", type: "task", depth: 1, key: "CEL-216", title: "Typed relations" },
        { ...node, id: "d1", type: "document", depth: 1, key: null, projectKey: "CEL", status: null, statusCategory: null, docKind: "page", slug: "plan", title: "Plan" },
        { ...node, id: "a1", type: "ask", depth: 1, key: null, status: null, statusCategory: null, taskId: "t1", askState: "answered", title: "Approve the plan" },
        { ...node, id: "r1", type: "packet", depth: 1, key: null, status: null, statusCategory: null, taskId: "t1", decision: "approved", title: "Built it" },
        { ...node, id: "https://github.com/x/y/pull/1", type: "url", depth: 2, key: null, projectKey: null, status: null, statusCategory: null, url: "https://github.com/x/y/pull/1", title: "https://github.com/x/y/pull/1" },
      ],
      edges: [
        { kind: "subtask", from: "t2", to: "t1", via: [] },
        { kind: "mention", from: "t2", to: "t1", via: [{ type: "description", id: "t2" }, { type: "comment", id: "c1" }] },
        { kind: "page", from: "d1", to: "t1", via: [] },
        { kind: "ask", from: "a1", to: "t1", via: [] },
        { kind: "packet", from: "r1", to: "t1", via: [] },
        { kind: "link", from: "r1", to: "https://github.com/x/y/pull/1", via: [] },
      ],
      truncated: false,
    }
    const decoded = Schema.decodeUnknownSync(TaskGraph)(graph)
    expect(decoded.nodes.map((n) => n.type)).toEqual(["task", "task", "document", "ask", "packet", "url"])
    expect(decoded.edges.map((e) => e.kind)).toEqual(["subtask", "mention", "page", "ask", "packet", "link"])
    expect(Schema.encodeSync(TaskGraph)(decoded)).toEqual(graph)
  })

  it("an edge kind or node type a newer server added reads as other, and a known one as itself", () => {
    expect(Schema.decodeUnknownSync(GraphEdge)({ kind: "commit", from: "c1", to: "t1", via: [] }).kind).toBe("other")
    expect(Schema.decodeUnknownSync(GraphEdge)({ kind: "mention", from: "t2", to: "t1", via: [] }).kind).toBe("mention")
    expect(Schema.decodeUnknownSync(GraphNode)({ ...node, type: "commit" }).type).toBe("other")
    expect(Schema.decodeUnknownSync(GraphNode)(node).type).toBe("task")
    // What the server sends is unchanged: a known kind encodes as itself.
    expect(Schema.encodeSync(GraphEdge)({ kind: "page", from: "d1", to: "t1", via: [] })).toMatchObject({ kind: "page" })
  })

  it("a mention's via names where the key was written", () => {
    const edge = { kind: "mention", from: "t2", to: "t1", via: [{ type: "ask", id: "a1" }] }
    expect(Schema.decodeUnknownSync(GraphEdge)(edge).via).toEqual([{ type: "ask", id: "a1" }])
  })

  it("lists the kinds this build derives, without commit (CEL-115 adds it)", () => {
    expect(LINK_KINDS).toEqual(["subtask", "mention", "page", "ask", "packet", "link"])
  })
})
