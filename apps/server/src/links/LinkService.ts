// What a task is linked to (CEL-215), for `cello related` and the graph view (CEL-210): the `links` table that
// every write keeps current (LinkIndex), read as the neighbourhood of one task.
//
// - The nodes are the task, then everything linked to it directly (step 1), then what those tasks and pages are
//   linked to (step 2, when asked). The links table still holds the review packets and questions of boards
//   from before CEL-233, and their URLs: they aren't shown.
// - The edges are every link between the nodes found, each kind once per pair. A mention is an edge from the
//   task (or page) that names the other, with where it was written in `via`; a page that is linked to a task
//   and names it too is one `page` edge.
// - An archived task is hidden as a neighbour (its node and its links), unless it's the one asked about.
//   Deleted comments and archived pages have no links to show.
// - At most 200 nodes: past that the walk stops adding and `truncated` says so.
// - Fixed order: nodes by step, kind (task, page) and key or title; edges by kind and ids.
import type { StatusCategory } from "@cello/contract/entities"
import type { NotFound } from "@cello/contract/errors"
import { Invalid } from "@cello/contract/errors"
import { LINK_KINDS, type GraphEdge, type GraphNode, type GraphNodeType, type MentionVia, type TaskGraph } from "@cello/contract/links"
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

// Only task and document nodes are ever built; `other` is in the contract for later, and sorts last.
const TYPE_ORDER: Record<GraphNodeType, number> = { task: 0, document: 1, other: 2 }
const VIA_ORDER: Record<MentionVia["type"], number> = { description: 0, comment: 1 }
const KNOWN_KINDS: ReadonlySet<string> = new Set(LINK_KINDS)

const isEdgeKind = (kind: string): kind is EdgeKind => KNOWN_KINDS.has(kind)
const keyOf = (ref: Ref) => `${ref.type}\u0000${ref.id}`
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
/** The ids of the refs of one type. */
const idsOfType = (refs: ReadonlyArray<Ref>, type: NodeType) => refs.flatMap((ref) => (ref.type === type ? [ref.id] : []))

/** One link row as an edge, or null for a kind or end this build doesn't know (a later task's rows are left alone). */
const toEdge = (row: LinkRow): Edge | null => {
  const kind = row.kind
  if (!isEdgeKind(kind)) return null
  const task = (id: string): Ref => ({ type: "task", id })
  switch (kind) {
    case "subtask":
      return { kind, from: task(row.from_id), to: task(row.to_id), via: [] }
    case "page":
      return { kind, from: { type: "document", id: row.from_id }, to: task(row.to_id), via: [] }
    case "mention": {
      if (row.to_type !== "task") return null
      if (row.from_type === "document") return { kind, from: { type: "document", id: row.from_id }, to: task(row.to_id), via: [] }
      if (row.from_type === "task") return { kind, from: task(row.from_id), to: task(row.to_id), via: [{ type: "description", id: row.from_id }] }
      // A comment names a task on behalf of the task it is on. (An old packet's or question's mention isn't shown.)
      if (row.from_task_id === null || row.from_type !== "comment") return null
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
          idsOfType(frontier, "task"),
          idsOfType(frontier, "document"),
        )
        // What this step reaches: every end of a link that isn't in the graph yet.
        const reached = new Map<string, Ref>()
        for (const edge of rows.map(toEdge)) {
          if (edge === null) continue
          for (const end of [edge.from, edge.to]) if (!found.has(keyOf(end))) reached.set(keyOf(end), end)
        }
        const liveTasks = yield* live(idsOfType([...reached.values()], "task"))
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
        frontier = added
      }
      return { found, truncated }
    })

  /** Every link between the nodes, one edge per kind and pair, in a fixed order. */
  const edgesBetween = (found: ReadonlyMap<string, { readonly ref: Ref }>) =>
    Effect.gen(function* () {
      const refs = [...found.values()].map((n) => n.ref)
      const rows = yield* touching(idsOfType(refs, "task"), idsOfType(refs, "document"))
      const merged = new Map<string, { edge: Edge; via: Map<string, MentionVia> }>()
      for (const edge of rows.map(toEdge)) {
        if (edge === null || !found.has(keyOf(edge.from)) || !found.has(keyOf(edge.to))) continue
        const id = `${edge.kind}\u0000${keyOf(edge.from)}\u0000${keyOf(edge.to)}`
        const entry = merged.get(id) ?? { edge, via: new Map() }
        for (const v of edge.via) entry.via.set(`${v.type}\u0000${v.id}`, v)
        merged.set(id, entry)
      }
      // A page that is linked to a task and names it: the page link says it.
      const pages = new Set([...merged.values()].flatMap((m) => (m.edge.kind === "page" ? [`${keyOf(m.edge.from)}\u0000${keyOf(m.edge.to)}`] : [])))
      return [...merged.values()]
        .flatMap(({ edge, via }): GraphEdge[] =>
          edge.kind === "mention" && edge.from.type === "document" && pages.has(`${keyOf(edge.from)}\u0000${keyOf(edge.to)}`)
            ? []
            : [{
              kind: edge.kind,
              from: edge.from.id,
              to: edge.to.id,
              via: [...via.values()].sort((a, b) => VIA_ORDER[a.type] - VIA_ORDER[b.type] || compare(a.id, b.id)),
            }])
        .sort((a, b) => compare(a.kind, b.kind) || compare(a.from, b.from) || compare(a.to, b.to))
    })

  /** What each node shows: titles, keys and statuses, read in one query per kind. */
  const describe = (found: ReadonlyMap<string, { readonly ref: Ref; readonly depth: number }>) =>
    Effect.gen(function* () {
      const nodes = [...found.values()]
      const idsOf = (type: NodeType) => idsOfType(nodes.map((n) => n.ref), type)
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
      const taskById = new Map(taskRows.map((t) => [t.id, t]))
      const documentById = new Map(documentRows.map((d) => [d.id, d]))

      const blank = { key: null, projectKey: null, status: null, statusCategory: null, docKind: null, slug: null } as const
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
        }
      }
      return out.sort((a, b) => a.depth - b.depth || TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || order(a, b))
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
