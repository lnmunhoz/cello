// The graph `task.related` returns (CEL-215). A newer server may add link kinds (`commit`, CEL-115) and node
// types; an older CLI or board reads them as `other` instead of failing the whole graph.
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { GraphEdge, GraphNode, LINK_KINDS, TaskGraph } from "./links.ts"

const node = {
  id: "t1", type: "task", depth: 0, title: "Links between tasks", key: "CEL-215", projectKey: "CEL", status: "In Progress",
  statusCategory: "started", docKind: null, slug: null, at: 5,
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
      ],
      edges: [
        { kind: "subtask", from: "t2", to: "t1", via: [] },
        { kind: "mention", from: "t2", to: "t1", via: [{ type: "description", id: "t2" }, { type: "comment", id: "c1" }] },
        { kind: "page", from: "d1", to: "t1", via: [] },
      ],
      truncated: false,
    }
    const decoded = Schema.decodeUnknownSync(TaskGraph)(graph)
    expect(decoded.nodes.map((n) => n.type)).toEqual(["task", "task", "document"])
    expect(decoded.edges.map((e) => e.kind)).toEqual(["subtask", "mention", "page"])
    expect(Schema.encodeSync(TaskGraph)(decoded)).toEqual(graph)
  })

  it("an edge kind or node type a newer server added reads as other, and a known one as itself", () => {
    expect(Schema.decodeUnknownSync(GraphEdge)({ kind: "commit", from: "c1", to: "t1", via: [] }).kind).toBe("other")
    expect(Schema.decodeUnknownSync(GraphEdge)({ kind: "mention", from: "t2", to: "t1", via: [] }).kind).toBe("mention")
    expect(Schema.decodeUnknownSync(GraphNode)({ ...node, type: "commit" }).type).toBe("other")
    expect(Schema.decodeUnknownSync(GraphNode)(node).type).toBe("task")
    // An old board's packet link reads as other too (CEL-233 removed packets).
    expect(Schema.decodeUnknownSync(GraphEdge)({ kind: "packet", from: "r1", to: "t1", via: [] }).kind).toBe("other")
    // What the server sends is unchanged: a known kind encodes as itself.
    expect(Schema.encodeSync(GraphEdge)({ kind: "page", from: "d1", to: "t1", via: [] })).toMatchObject({ kind: "page" })
  })

  it("a mention's via names where the key was written", () => {
    const edge = { kind: "mention", from: "t2", to: "t1", via: [{ type: "comment", id: "c1" }] }
    expect(Schema.decodeUnknownSync(GraphEdge)(edge).via).toEqual([{ type: "comment", id: "c1" }])
  })

  it("lists the kinds this build shows, without commit (CEL-115 adds it)", () => {
    expect(LINK_KINDS).toEqual(["subtask", "mention", "page"])
  })
})
