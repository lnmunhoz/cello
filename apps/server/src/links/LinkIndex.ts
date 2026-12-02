// Links (CEL-215): deriving what one source (a task, comment, review packet, question or page) links to from
// its current text and state, and replacing its rows in `links`. Triggers (migration 0031) queue a source in
// `links_pending` whenever something its links read changes; `flushPending` derives every queued source. It
// runs inside each write's transaction (Commands.write), so a change, its links and its event commit or roll
// back together, and once at start-up for what the migration queued.
//
// Plain functions over the SqlClient rather than a service, so Commands and Migrations can call them without
// a new layer. Deriving never throws on what a row holds: the flush runs inside every write, and a throw
// there would stop the board from saving. (A SQL failure is still a defect, as everywhere.)
import { messageOf } from "@cello/domain/error"
import { parseTaskKey, taskKeysIn } from "@cello/domain/taskKey"
import * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import type { SqlError } from "effect/sql/SqlError"

type Sql = SqlClient.SqlClient

/** The kinds of link a source's text and state imply. A flush replaces only these: rows of any other kind (set by hand, or derived by a later task) are never touched. */
export const DERIVED_KINDS = ["subtask", "mention", "page", "ask", "packet", "link"] as const

/** What queues itself in `links_pending`: a task, comment, review packet, question or page. */
export type SourceType = "task" | "comment" | "packet" | "ask" | "document"

interface Link {
  readonly kind: (typeof DERIVED_KINDS)[number]
  readonly toType: "task" | "url"
  readonly toId: string
}

interface Derived {
  readonly projectId: string
  /** The task the source is or is on; null for a page. */
  readonly fromTaskId: string | null
  /** Empty when the source is archived, deleted, replaced or withdrawn: it links nothing. */
  readonly links: ReadonlyArray<Link>
}

/**
 * Every string in a JSON text, in order, at any depth; none when it isn't JSON. Packets' steps and questions
 * and answers are JSON: a key written in them is found in the strings, never in the raw text, where an escaped
 * newline (`\nCEL-5`) would hide it. Walks with a stack, so no nesting can overflow it.
 */
export const jsonStrings = (raw: string | null): string[] => {
  if (raw === null || raw === "") return []
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return []
  }
  const found: string[] = []
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const next = stack.pop()
    if (typeof next === "string") {
      found.push(next)
    } else if (Array.isArray(next)) {
      for (let i = next.length - 1; i >= 0; i--) stack.push(next[i])
    } else if (next !== null && typeof next === "object") {
      const values = Object.values(next)
      for (let i = values.length - 1; i >= 0; i--) stack.push(values[i])
    }
  }
  return found
}

/** Tasks by key within one flush: a key names the same task all the way through it. */
type Resolve = (key: string) => Effect.Effect<string | null, SqlError>

const resolver = (sql: Sql): Resolve => {
  const known = new Map<string, string | null>()
  return (key) =>
    Effect.gen(function* () {
      if (known.has(key)) return known.get(key)!
      const parsed = parseTaskKey(key)
      const rows = parsed === null
        ? []
        : yield* sql<{ id: string }>`SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.key = ${parsed.projectKey} AND t.number = ${parsed.number}`
      const id = rows[0]?.id ?? null
      known.set(key, id)
      return id
    })
}

/** The tasks the texts name that exist, other than `own`, as `mention` links. */
const mentions = (resolve: Resolve, own: string | null, texts: ReadonlyArray<string | null>) =>
  Effect.gen(function* () {
    const links: Link[] = []
    for (const key of taskKeysIn(texts.filter((t): t is string => t !== null).join("\n"))) {
      const id = yield* resolve(key)
      if (id !== null && id !== own) links.push({ kind: "mention", toType: "task", toId: id })
    }
    return links
  })

const none = (projectId: string, fromTaskId: string | null): Derived => ({ projectId, fromTaskId, links: [] })

/** What one source links to now, or null when its row is gone. */
const derive = (sql: Sql, resolve: Resolve, type: SourceType, id: string): Effect.Effect<Derived | null, SqlError> =>
  Effect.gen(function* () {
    switch (type) {
      case "task": {
        const [task] = yield* sql<{ project_id: string; title: string; description: string; parent_id: string | null }>`
          SELECT project_id, title, description, parent_id FROM tasks WHERE id = ${id}`
        if (!task) return null
        const structural: Link[] = task.parent_id === null ? [] : [{ kind: "subtask", toType: "task", toId: task.parent_id }]
        return { projectId: task.project_id, fromTaskId: id, links: [...structural, ...(yield* mentions(resolve, id, [task.title, task.description]))] }
      }
      case "comment": {
        const [comment] = yield* sql<{ project_id: string; task_id: string; body: string; deleted_at: number | null }>`
          SELECT t.project_id, c.task_id, c.body, c.deleted_at FROM comments c JOIN tasks t ON t.id = c.task_id WHERE c.id = ${id}`
        if (!comment) return null
        if (comment.deleted_at !== null) return none(comment.project_id, comment.task_id)
        return { projectId: comment.project_id, fromTaskId: comment.task_id, links: yield* mentions(resolve, comment.task_id, [comment.body]) }
      }
      case "packet": {
        const [packet] = yield* sql<{ project_id: string; task_id: string; summary: string; steps: string; decision: string | null; decision_note: string | null }>`
          SELECT t.project_id, r.task_id, r.summary, r.steps, r.decision, r.decision_note FROM reviews r JOIN tasks t ON t.id = r.task_id WHERE r.id = ${id}`
        if (!packet) return null
        if (packet.decision === "superseded" || packet.decision === "withdrawn") return none(packet.project_id, packet.task_id)
        const urls = yield* sql<{ url: string }>`
          SELECT url FROM attachments WHERE review_id = ${id} AND kind = 'link' AND deleted_at IS NULL AND url IS NOT NULL ORDER BY created_at, id`
        const links: Link[] = [
          { kind: "packet", toType: "task", toId: packet.task_id },
          ...urls.map((u): Link => ({ kind: "link", toType: "url", toId: u.url })),
          ...(yield* mentions(resolve, packet.task_id, [packet.summary, ...jsonStrings(packet.steps), packet.decision_note])),
        ]
        return { projectId: packet.project_id, fromTaskId: packet.task_id, links }
      }
      case "ask": {
        const [ask] = yield* sql<{
          project_id: string; task_id: string; title: string; intro: string; questions: string; answers: string | null; note: string | null; state: string
        }>`SELECT t.project_id, a.task_id, a.title, a.intro, a.questions, a.answers, a.note, a.state
           FROM asks a JOIN tasks t ON t.id = a.task_id WHERE a.id = ${id}`
        if (!ask) return null
        if (ask.state === "withdrawn" || ask.state === "superseded") return none(ask.project_id, ask.task_id)
        const links: Link[] = [
          { kind: "ask", toType: "task", toId: ask.task_id },
          ...(yield* mentions(resolve, ask.task_id, [ask.title, ask.intro, ...jsonStrings(ask.questions), ...jsonStrings(ask.answers), ask.note])),
        ]
        return { projectId: ask.project_id, fromTaskId: ask.task_id, links }
      }
      case "document": {
        const [page] = yield* sql<{ project_id: string; title: string; summary: string; body: string; archived_at: number | null }>`
          SELECT project_id, title, summary, body, archived_at FROM documents WHERE id = ${id}`
        if (!page) return null
        if (page.archived_at !== null) return none(page.project_id, null)
        const tasks = yield* sql<{ task_id: string }>`SELECT task_id FROM document_tasks WHERE document_id = ${id} ORDER BY created_at, task_id`
        const links: Link[] = [
          ...tasks.map((t): Link => ({ kind: "page", toType: "task", toId: t.task_id })),
          ...(yield* mentions(resolve, null, [page.title, page.summary, page.body])),
        ]
        return { projectId: page.project_id, fromTaskId: null, links }
      }
    }
  })

const SOURCE_TYPES: ReadonlySet<string> = new Set<SourceType>(["task", "comment", "packet", "ask", "document"])
const isSourceType = (type: string): type is SourceType => SOURCE_TYPES.has(type)
const SOURCE_TYPE_LIST = [...SOURCE_TYPES]

/** Replaces one source's derived links with what it implies now. */
const flushOne = (sql: Sql, resolve: Resolve, now: number, type: SourceType, id: string): Effect.Effect<void, SqlError> =>
  Effect.gen(function* () {
    const derived = yield* derive(sql, resolve, type, id)
    const kinds = DERIVED_KINDS.map(() => "?").join(", ")
    const existing = yield* sql.unsafe<{ id: number; kind: string; to_type: string; to_id: string }>(
      `SELECT id, kind, to_type, to_id FROM links WHERE from_type = ? AND from_id = ? AND kind IN (${kinds})`,
      [type, id, ...DERIVED_KINDS],
    )
    const wanted = new Map((derived?.links ?? []).map((l) => [`${l.kind}\u0000${l.toType}\u0000${l.toId}`, l]))
    const kept = new Set<string>()
    for (const row of existing) {
      const key = `${row.kind}\u0000${row.to_type}\u0000${row.to_id}`
      if (wanted.has(key)) kept.add(key)
      else yield* sql`DELETE FROM links WHERE id = ${row.id}`
    }
    if (derived === null) return
    for (const [key, link] of wanted) {
      if (kept.has(key)) continue
      yield* sql`INSERT INTO links (kind, from_type, from_id, from_task_id, to_type, to_id, project_id, created_at)
        VALUES (${link.kind}, ${type}, ${id}, ${derived.fromTaskId}, ${link.toType}, ${link.toId}, ${derived.projectId}, ${now})`
    }
  })

/** A failure on one source, as the defect it is, naming the source: the flush rolls back with its transaction. */
const dieOn = (type: string, id: string, failure: unknown) =>
  Effect.die(new Error(`links: flushing ${type}:${id} failed: ${messageOf(failure)}`, { cause: failure }))

/**
 * Derives the links of every source queued in `links_pending` and replaces its rows: links it no longer has
 * go, new ones are added with `now`, the rest keep their row. Only `DERIVED_KINDS` are ever removed. Then
 * the queue is empty. Call inside the transaction of the write that queued the rows. A source that fails
 * (a SQL error or a bug in deriving it) is a defect that names it as `type:id`; nothing is swallowed.
 */
export const flushPending = (sql: Sql, now: number): Effect.Effect<void, SqlError> =>
  Effect.gen(function* () {
    const queued = yield* sql<{ type: string; id: string }>`SELECT type, id FROM links_pending ORDER BY type, id`
    if (queued.length === 0) return
    const resolve = resolver(sql)
    for (const { type, id } of queued) {
      // A queue row of a type this build doesn't derive (a newer build's) is left for it to read.
      if (!isSourceType(type)) continue
      yield* flushOne(sql, resolve, now, type, id).pipe(
        Effect.catchTag("SqlError", (error) => dieOn(type, id, error)),
        Effect.catchDefect((defect) => dieOn(type, id, defect)),
      )
    }
    yield* sql.unsafe(`DELETE FROM links_pending WHERE type IN (${SOURCE_TYPE_LIST.map(() => "?").join(", ")})`, SOURCE_TYPE_LIST)
  })
