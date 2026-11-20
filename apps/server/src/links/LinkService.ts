// What a task is linked to (CEL-215), for `cello related` and the graph view (CEL-210): the `links` table that
// every write keeps current (LinkIndex), read as the neighbourhood of one task.
//
// - The nodes are the task, then everything linked to it directly (step 1), then what those tasks and pages are
//   linked to (step 2, when asked). Only tasks and pages are walked through: a review packet, a question and a
//   packet's URL are where a walk ends (a URL comes one step after its packet, so it's included with it).
// - The edges are every link between the nodes found, each kind once per pair. A mention is an edge from the
//   task (or page) that names the other, with where it was written in `via`; a page that is linked to a task
//   and names it too is one `page` edge.
// - An archived task is hidden as a neighbour (its node and its links), unless it's the one asked about.
//   Deleted comments, replaced or withdrawn packets and questions and archived pages have no links to show.
// - At most 200 nodes: past that the walk stops adding and `truncated` says so.
// - Fixed order: nodes by step, kind (task, page, question, packet, URL) and key or title; edges by kind and ids.
import type { StatusCategory } from "@cello/contract/entities"
import { Invalid, NotFound } from "@cello/contract/errors"
import { LINK_KINDS, type GraphEdge, type GraphNode, type GraphNodeType, type MentionVia, type TaskGraph } from "@cello/contract/links"
import { clipAround, oneLine } from "@cello/text/search"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import * as TaskService from "../task/TaskService.ts"

export interface RelatedQuery {
  readonly key: string
  /** 1 (default) or 2 steps out. */
  readonly depth?: number
}

export class LinkService extends Context.Service<LinkService, {
  readonly related: (input: RelatedQuery) => Effect.Effect<TaskGraph, NotFound | Invalid>
}>()("cello/LinkService") {}

export const DEFAULT_DEPTH = 1
export const MAX_DEPTH = 2
export const MAX_NODES = 200
/** How long a packet's title (the first line of its summary) gets. */
const TITLE_MAX = 120

type NodeType = Exclude<GraphNodeType, "other">
type EdgeKind = (typeof LINK_KINDS)[number]
interface Ref {
  readonly type: NodeType
  readonly id: string
}
interface Edge {
  readonly kind: EdgeKind
  readonly from: Ref
  readonly to: Ref
  /** Where a mention was written; none for a page's text, and for every other kind. */
  readonly via: ReadonlyArray<MentionVia>
}
interface LinkRow {
  readonly kind: string
  readonly from_type: string
  readonly from_id: string
  readonly from_task_id: string | null
  readonly to_type: string
  readonly to_id: string
}

const TYPE_ORDER: Record<NodeType, number> = { task: 0, document: 1, ask: 2, packet: 3, url: 4 }
const VIA_ORDER: Record<MentionVia["type"], number> = { description: 0, comment: 1, packet: 2, ask: 3 }
const KNOWN_KINDS: ReadonlySet<string> = new Set(LINK_KINDS)

const keyOf = (ref: Ref) => `${ref.type}\u0000${ref.id}`
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** One link row as an edge, or null for a kind or end this build doesn't know (a later task's rows are left alone). */
const toEdge = (row: LinkRow): Edge | null => {
  if (!KNOWN_KINDS.has(row.kind)) return null
  const kind = row.kind as EdgeKind
  const task = (id: string): Ref => ({ type: "task", id })
  switch (kind) {
    case "subtask":
      return { kind, from: task(row.from_id), to: task(row.to_id), via: [] }
    case "page":
      return { kind, from: { type: "document", id: row.from_id }, to: task(row.to_id), via: [] }
    case "ask":
      return { kind, from: { type: "ask", id: row.from_id }, to: task(row.to_id), via: [] }
    case "packet":
      return { kind, from: { type: "packet", id: row.from_id }, to: task(row.to_id), via: [] }
    case "link":
      return { kind, from: { type: "packet", id: row.from_id }, to: { type: "url", id: row.to_id }, via: [] }
    case "mention": {
      if (row.to_type !== "task") return null
      if (row.from_type === "document") return { kind, from: { type: "document", id: row.from_id }, to: task(row.to_id), via: [] }
      if (row.from_type === "task") return { kind, from: task(row.from_id), to: task(row.to_id), via: [{ type: "description", id: row.from_id }] }
      // A comment, packet or question names a task on behalf of the task it is on.
      if (row.from_task_id === null || (row.from_type !== "comment" && row.from_type !== "packet" && row.from_type !== "ask")) return null
      return { kind, from: task(row.from_task_id), to: task(row.to_id), via: [{ type: row.from_type, id: row.from_id }] }
    }
  }
}

const placeholders = (values: ReadonlyArray<unknown>) => values.map(() => "?").join(", ")

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const tasks = yield* TaskService.TaskService

  /** Every link row that touches these tasks and pages: from a task's own text or what's on it, to a task, or from a page. */
  const touching = (taskIds: ReadonlyArray<string>, documentIds: ReadonlyArray<string>) => {
    const clauses: string[] = []
    const params: string[] = []
    if (taskIds.length > 0) {
      clauses.push(`from_task_id IN (${placeholders(taskIds)})`, `(to_type = 'task' AND to_id IN (${placeholders(taskIds)}))`)
      params.push(...taskIds, ...taskIds)
    }
    if (documentIds.length > 0) {
      clauses.push(`(from_type = 'document' AND from_id IN (${placeholders(documentIds)}))`)
      params.push(...documentIds)
    }
    return clauses.length === 0
      ? Effect.succeed<ReadonlyArray<LinkRow>>([])
      : sql.unsafe<LinkRow>(
        `SELECT kind, from_type, from_id, from_task_id, to_type, to_id FROM links WHERE ${clauses.join(" OR ")}`,
        params,
      )
  }

  /** The tasks among `ids` that aren't archived. */
  const live = (ids: ReadonlyArray<string>) =>
    ids.length === 0
      ? Effect.succeed(new Set<string>())
      : sql.unsafe<{ id: string }>(`SELECT id FROM tasks WHERE archived_at IS NULL AND id IN (${placeholders(ids)})`, [...ids]).pipe(
        Effect.map((rows) => new Set(rows.map((r) => r.id))),
      )

  /** The nodes within `depth` steps of the root, as `key → step`, and whether the limit cut the walk. */
  const walk = (root: string, depth: number) =>
    Effect.gen(function* () {
      const found = new Map<string, { readonly ref: Ref; readonly depth: number }>()
      const start: Ref = { type: "task", id: root }
      found.set(keyOf(start), { ref: start, depth: 0 })
      let frontier: ReadonlyArray<Ref> = [start]
      let truncated = false
      for (let step = 1; step <= depth && frontier.length > 0; step++) {
        const rows = yield* touching(
          frontier.filter((r) => r.type === "task").map((r) => r.id),
          frontier.filter((r) => r.type === "document").map((r) => r.id),
        )
        // What this step reaches: every end of a link that isn't in the graph yet. A URL is reached through its packet.
        const reached = new Map<string, Ref>()
        const urls = new Map<string, { readonly ref: Ref; readonly packet: Ref }>()
        for (const edge of rows.map(toEdge)) {
          if (edge === null) continue
          for (const end of [edge.from, edge.to]) {
            if (found.has(keyOf(end))) continue
            if (end.type === "url") urls.set(keyOf(end), { ref: end, packet: edge.from })
            else reached.set(keyOf(end), end)
          }
        }
        const liveTasks = yield* live([...reached.values()].filter((r) => r.type === "task").map((r) => r.id))
        const candidates = [...reached.values()]
          .filter((r) => r.type !== "task" || liveTasks.has(r.id))
          .sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || compare(a.id, b.id))
        const added: Ref[] = []
        for (const ref of candidates) {
          if (found.size >= MAX_NODES) {
            truncated = true
            break
          }
          found.set(keyOf(ref), { ref, depth: step })
          added.push(ref)
        }
        for (const { ref, packet } of [...urls.values()].sort((a, b) => compare(a.ref.id, b.ref.id))) {
          const through = found.get(keyOf(packet))
          if (through === undefined) continue
          if (found.size >= MAX_NODES) {
            truncated = true
            break
          }
          found.set(keyOf(ref), { ref, depth: through.depth + 1 })
        }
        frontier = added.filter((r) => r.type === "task" || r.type === "document")
      }
      return { found, truncated }
    })

  /** Every link between the nodes, one edge per kind and pair, in a fixed order. */
  const edgesBetween = (found: ReadonlyMap<string, { readonly ref: Ref }>) =>
    Effect.gen(function* () {
      const refs = [...found.values()].map((n) => n.ref)
      const rows = yield* touching(refs.filter((r) => r.type === "task").map((r) => r.id), refs.filter((r) => r.type === "document").map((r) => r.id))
      const merged = new Map<string, { edge: Edge; via: Map<string, MentionVia> }>()
      for (const edge of rows.map(toEdge)) {
        if (edge === null || !found.has(keyOf(edge.from)) || !found.has(keyOf(edge.to))) continue
        const id = `${edge.kind}\u0000${keyOf(edge.from)}\u0000${keyOf(edge.to)}`
        const entry = merged.get(id) ?? { edge, via: new Map() }
        for (const v of edge.via) entry.via.set(`${v.type}\u0000${v.id}`, v)
        merged.set(id, entry)
      }
      // A page that is linked to a task and names it: the page link says it.
      const pages = new Set([...merged.values()].filter((m) => m.edge.kind === "page").map((m) => `${keyOf(m.edge.from)}\u0000${keyOf(m.edge.to)}`))
      return [...merged.values()]
        .filter(({ edge }) => !(edge.kind === "mention" && edge.from.type === "document" && pages.has(`${keyOf(edge.from)}\u0000${keyOf(edge.to)}`)))
        .map(({ edge, via }): GraphEdge => ({
          kind: edge.kind,
          from: edge.from.id,
          to: edge.to.id,
          via: [...via.values()].sort((a, b) => VIA_ORDER[a.type] - VIA_ORDER[b.type] || compare(a.id, b.id)),
        }))
        .sort((a, b) => compare(a.kind, b.kind) || compare(a.from, b.from) || compare(a.to, b.to))
    })

  /** What each node shows: titles, keys, statuses and states, read in one query per kind. */
  const describe = (found: ReadonlyMap<string, { readonly ref: Ref; readonly depth: number }>) =>
    Effect.gen(function* () {
      const nodes = [...found.values()]
      const idsOf = (type: NodeType) => nodes.filter((n) => n.ref.type === type).map((n) => n.ref.id)
      const taskIds = idsOf("task")
      /** The rows of one kind: `select` ends with its table's alias `x`, whose ids are `ids`. */
      const read = <Row extends object>(ids: ReadonlyArray<string>, select: string) =>
        ids.length === 0
          ? Effect.succeed<ReadonlyArray<Row>>([])
          : sql.unsafe<Row>(`${select} WHERE x.id IN (${placeholders(ids)})`, [...ids])
      const taskRows = yield* read<{ id: string; title: string; number: number; project_key: string; status: string; category: StatusCategory; updated_at: number }>(
        taskIds,
        `SELECT x.id, x.title, x.number, p.key AS project_key, s.name AS status, s.category, x.updated_at
         FROM tasks x JOIN projects p ON p.id = x.project_id JOIN statuses s ON s.id = x.status_id`,
      )
      const documentRows = yield* read<{ id: string; title: string; kind: "doc" | "spec" | "page"; slug: string; project_key: string; updated_at: number }>(
        idsOf("document"),
        `SELECT x.id, x.title, x.kind, x.slug, p.key AS project_key, x.updated_at FROM documents x JOIN projects p ON p.id = x.project_id`,
      )
      const packetRows = yield* read<{ id: string; summary: string; decision: "approved" | "sent_back" | "superseded" | "withdrawn" | null; task_id: string; created_at: number }>(
        idsOf("packet"),
        `SELECT x.id, x.summary, x.decision, x.task_id, x.created_at FROM reviews x`,
      )
      const askRows = yield* read<{ id: string; title: string; state: "open" | "answered" | "withdrawn" | "superseded"; task_id: string; created_at: number }>(
        idsOf("ask"),
        `SELECT x.id, x.title, x.state, x.task_id, x.created_at FROM asks x`,
      )
      const taskById = new Map(taskRows.map((t) => [t.id, t]))
      const documentById = new Map(documentRows.map((d) => [d.id, d]))
      const packetById = new Map(packetRows.map((r) => [r.id, r]))
      const askById = new Map(askRows.map((a) => [a.id, a]))

      const blank = { key: null, projectKey: null, status: null, statusCategory: null, taskId: null, docKind: null, slug: null, decision: null, askState: null, url: null } as const
      const out: GraphNode[] = []
      for (const { ref, depth } of nodes) {
        switch (ref.type) {
          case "task": {
            const t = taskById.get(ref.id)
            if (t) out.push({ ...blank, id: ref.id, type: "task", depth, title: t.title, key: `${t.project_key}-${t.number}`, projectKey: t.project_key, status: t.status, statusCategory: t.category, at: t.updated_at })
            break
          }
          case "document": {
            const d = documentById.get(ref.id)
            if (d) out.push({ ...blank, id: ref.id, type: "document", depth, title: d.title, projectKey: d.project_key, docKind: d.kind, slug: d.slug, at: d.updated_at })
            break
          }
          case "packet": {
            const r = packetById.get(ref.id)
            const t = r ? taskById.get(r.task_id) : undefined
            if (r) {
              const firstLine = r.summary.split("\n").find((line) => line.trim() !== "") ?? ""
              out.push({ ...blank, id: ref.id, type: "packet", depth, title: clipAround(oneLine({ text: firstLine, ranges: [] }), TITLE_MAX).text, taskId: r.task_id, status: t?.status ?? null, statusCategory: t?.category ?? null, decision: r.decision, at: r.created_at })
            }
            break
          }
          case "ask": {
            const a = askById.get(ref.id)
            const t = a ? taskById.get(a.task_id) : undefined
            if (a) out.push({ ...blank, id: ref.id, type: "ask", depth, title: a.title, taskId: a.task_id, status: t?.status ?? null, statusCategory: t?.category ?? null, askState: a.state, at: a.created_at })
            break
          }
          case "url":
            out.push({ ...blank, id: ref.id, type: "url", depth, title: ref.id, url: ref.id, at: 0 })
            break
        }
      }
      return out.sort((a, b) => a.depth - b.depth || TYPE_ORDER[a.type as NodeType] - TYPE_ORDER[b.type as NodeType] || order(a, b))
    })

  const related = Effect.fn("LinkService.related")(function* (input: RelatedQuery) {
    const depth = input.depth ?? DEFAULT_DEPTH
    if (!Number.isInteger(depth) || depth < DEFAULT_DEPTH || depth > MAX_DEPTH) {
      return yield* new Invalid({ field: "depth", reason: `depth is ${DEFAULT_DEPTH} or ${MAX_DEPTH} steps out, not ${depth}` })
    }
    const root = yield* tasks.byKey(input.key)
    const { found, truncated } = yield* walk(root.id, depth)
    // A node whose row is gone (nothing deletes them) is left out, with its links.
    const nodes = yield* describe(found)
    const present = new Set(nodes.map((n) => n.id))
    const edges = (yield* edgesBetween(found)).filter((e) => present.has(e.from) && present.has(e.to))
    return { root: root.id, depth, nodes, edges, truncated }
  }, Effect.catchTag("SqlError", Effect.die))

  return LinkService.of({ related })
})

/** Tasks by project and number, the rest by title, then id: the order a reader expects within one kind. */
const order = (a: GraphNode, b: GraphNode): number => {
  if (a.type === "task" && b.type === "task") {
    const [aKey, bKey] = [a.key ?? "", b.key ?? ""]
    const [aProject, aNumber] = [aKey.slice(0, aKey.lastIndexOf("-")), Number(aKey.slice(aKey.lastIndexOf("-") + 1))]
    const [bProject, bNumber] = [bKey.slice(0, bKey.lastIndexOf("-")), Number(bKey.slice(bKey.lastIndexOf("-") + 1))]
    return compare(aProject, bProject) || aNumber - bNumber
  }
  return compare(a.title, b.title) || compare(a.id, b.id)
}

export const layer = Layer.effect(LinkService, make)
