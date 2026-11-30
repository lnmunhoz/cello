// What `task.related` returns (CEL-215): the neighbourhood of one task as nodes and edges, for `cello related`
// and the graph view (CEL-210). The links themselves live in the `links` table, kept current in each write's
// transaction; this is how a read shows them.
import * as Schema from "effect/Schema"
import { AskState, DocumentKind, Id, orOther, ReviewDecision, StatusCategory } from "./entities.ts"

/**
 * Why two things are linked. A subtask is linked to its parent; `mention` is a `KEY-n` written in a title,
 * description, comment, packet, question or page; `page` is a page linked to a task; `ask` and `packet` tie a
 * question or review packet to its task; `link` is a packet's PR or URL. CEL-115 adds `commit`: this build
 * reads one it doesn't know as `other`.
 */
export const LINK_KINDS = ["subtask", "mention", "page", "ask", "packet", "link"] as const
export const LinkKind = orOther(LINK_KINDS)
export type LinkKind = typeof LinkKind.Type

/** What a node is. A `url` is a packet's PR or link: its id is the URL itself. */
export const GraphNodeType = orOther(["task", "document", "ask", "packet", "url"])
export type GraphNodeType = typeof GraphNodeType.Type

/** Where a mention was written: a task's title or description, a comment, a review packet or a question. */
export const MentionVia = Schema.Struct({
  type: Schema.Literals(["description", "comment", "packet", "ask"]),
  id: Id,
})
export type MentionVia = typeof MentionVia.Type

export const GraphNode = Schema.Struct({
  /** The entity's id; for a `url` node, the URL. */
  id: Id,
  type: GraphNodeType,
  /** Steps from the task asked about: 0 for it, 1 for what links to it directly. A packet's URL comes one step after its packet. */
  depth: Schema.Number,
  /** A task's, page's or question's title; a packet's first line; a URL's address. */
  title: Schema.String,
  /** A task's key ("CEL-215"); null for the rest. */
  key: Schema.NullOr(Schema.String),
  /** The project a task or page is in; null for the rest. */
  projectKey: Schema.NullOr(Schema.String),
  /** A task's status name, or the status of the task a question or packet is on. */
  status: Schema.NullOr(Schema.String),
  statusCategory: Schema.NullOr(StatusCategory),
  /** The task a question or packet is on; null for the rest. */
  taskId: Schema.NullOr(Id),
  docKind: Schema.NullOr(DocumentKind),
  slug: Schema.NullOr(Schema.String),
  /** A packet's decision: null while it's open. */
  decision: Schema.NullOr(ReviewDecision),
  askState: Schema.NullOr(AskState),
  url: Schema.NullOr(Schema.String),
  /** When it last changed (a task, page), or was written (a packet, question). 0 for a URL. */
  at: Schema.Number,
})
export type GraphNode = typeof GraphNode.Type

export const GraphEdge = Schema.Struct({
  kind: LinkKind,
  /** Node ids. A subtask points to its parent; a page, question or packet to its task; a mention from the text's task or page to the task it names. */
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
  /** In a fixed order: by depth, then type (task, page, question, packet, URL), then key or title. */
  nodes: Schema.Array(GraphNode),
  edges: Schema.Array(GraphEdge),
  /** The graph stopped growing at its size limit: more is linked than is shown. */
  truncated: Schema.Boolean,
})
export type TaskGraph = typeof TaskGraph.Type
