// What `task.related` returns (CEL-215): the neighbourhood of one task as nodes and edges, for `cello related`
// and the graph view (CEL-210). The links themselves live in the `links` table, kept current in each write's
// transaction; this is how a read shows them.
import * as Schema from "effect/Schema"
import { DocumentKind, Id, orOther, StatusCategory } from "./entities.ts"

/**
 * Why two things are linked. A subtask is linked to its parent; `mention` is a `KEY-n` written in a title,
 * description, comment or page; `page` is a page linked to a task. CEL-115 adds `commit`: this build reads
 * one it doesn't know as `other`. (The review packets and questions CEL-233 removed are no longer shown.)
 */
export const LINK_KINDS = ["subtask", "mention", "page"] as const
export const LinkKind = orOther(LINK_KINDS)
export type LinkKind = typeof LinkKind.Type

/** What a node is. */
export const GraphNodeType = orOther(["task", "document"])
export type GraphNodeType = typeof GraphNodeType.Type

/** Where a mention was written: a task's title or description, or a comment. */
export const MentionVia = Schema.Struct({
  type: Schema.Literals(["description", "comment"]),
  id: Id,
})
export type MentionVia = typeof MentionVia.Type

export const GraphNode = Schema.Struct({
  id: Id,
  type: GraphNodeType,
  /** Steps from the task asked about: 0 for it, 1 for what links to it directly. */
  depth: Schema.Number,
  /** A task's or page's title. */
  title: Schema.String,
  /** A task's key ("CEL-215"); null for a page. */
  key: Schema.NullOr(Schema.String),
  /** The project a task or page is in. */
  projectKey: Schema.NullOr(Schema.String),
  /** A task's status name; null for a page. */
  status: Schema.NullOr(Schema.String),
  statusCategory: Schema.NullOr(StatusCategory),
  docKind: Schema.NullOr(DocumentKind),
  slug: Schema.NullOr(Schema.String),
  /** When it last changed. */
  at: Schema.Number,
})
export type GraphNode = typeof GraphNode.Type

export const GraphEdge = Schema.Struct({
  kind: LinkKind,
  /** Node ids. A subtask points to its parent; a page to its task; a mention from the text's task or page to the task it names. */
  from: Schema.String,
  to: Schema.String,
  /** Where a `mention` was written, one entry per place; empty for every other kind. */
  via: Schema.Array(MentionVia),
})
export type GraphEdge = typeof GraphEdge.Type

export const TaskGraph = Schema.Struct({
  /** The task asked about. */
  root: Id,
  /** How many steps were walked: 1 or 2. */
  depth: Schema.Number,
  /** In a fixed order: by depth, then type (task, page), then key or title. */
  nodes: Schema.Array(GraphNode),
  edges: Schema.Array(GraphEdge),
  /** The graph stopped growing at its size limit: more is linked than is shown. */
  truncated: Schema.Boolean,
})
export type TaskGraph = typeof TaskGraph.Type
