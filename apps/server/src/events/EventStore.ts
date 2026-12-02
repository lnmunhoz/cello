// The events table. `append` runs inside the caller's transaction; reads decode stored rows
// through the contract's `decodeEvent`, so an unreadable row is a defect, except in `activity`, which skips it.
import type { Scope } from "@cello/contract/entities"
import { CURRENT_SCHEMA_VERSION, decodeEvent, LEGACY_EVENT_TYPES, type CelloEvent, type EventBody } from "@cello/contract/events"
import { ACTIVITY_EVENT_TYPES, MIGRATION_COMMAND_PREFIX } from "@cello/domain/activity"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import type { SqlError } from "effect/sql/SqlError"
import type { ResolvedScope } from "./scope.ts"

/** Where an event belongs and who caused it: everything in the envelope except `seq`. */
export interface EventContext {
  readonly ts: number
  readonly commandId: string
  readonly actorId: string
  /** The tool that ran the CLI (CEL-232); null for the human. */
  readonly source: string | null
  readonly workspaceId: string
  readonly projectId: string | null
}

/** A page of a project's activity to read (CEL-45); see `EventStore.activity`. */
export interface ActivityRead {
  readonly projectId: string
  readonly workspaceId: string
  /** Only events before this seq. */
  readonly before?: number | undefined
  readonly limit: number
  readonly actorIds?: ReadonlyArray<string> | undefined
}

interface EventRow {
  seq: number
  ts: number
  type: string
  workspace_id: string
  project_id: string | null
  command_id: string
  actor_id: string
  source: string | null
  schema_version: number
  payload: string
}

/** The entity an event is about. */
export interface EntityRef {
  readonly type: string
  readonly id: string
}

/** The entity an event is about: the `type` prefix, and the id from the payload. */
export const entityOf = (body: EventBody): EntityRef => {
  const type = body.type.slice(0, body.type.indexOf("."))
  switch (body.type) {
    case "workspace.created":
      return { type, id: body.workspace.id }
    case "project.created":
      return { type, id: body.project.id }
    case "status.created":
      return { type, id: body.status.id }
    case "label.created":
      return { type, id: body.label.id }
    case "milestone.created":
      return { type, id: body.milestone.id }
    case "task.created":
      return { type, id: body.task.id }
    case "comment.added":
      return { type, id: body.comment.id }
    case "reaction.added":
    case "reaction.removed":
      return { type, id: body.reaction.id }
    case "document.published":
      return { type, id: body.document.id }
    case "build.recorded":
      return { type, id: body.build.id }
    default:
      return { type, id: body.id }
  }
}

const decodeRow = (row: EventRow): CelloEvent =>
  decodeEvent({
    ...JSON.parse(row.payload),
    seq: row.seq,
    ts: row.ts,
    type: row.type,
    commandId: row.command_id,
    actorId: row.actor_id,
    source: row.source,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    schemaVersion: row.schema_version,
  })

export class EventStore extends Context.Service<EventStore, {
  /** Appends one event. Call inside the transaction that makes the change. */
  readonly append: (body: EventBody, context: EventContext) => Effect.Effect<CelloEvent, SqlError>
  /** Every event about one entity, oldest first. */
  readonly history: (entityId: string) => Effect.Effect<ReadonlyArray<CelloEvent>>
  /** Looks up a project's workspace. A missing workspace or project resolves to an empty scope. */
  readonly resolveScope: (scope: Scope) => Effect.Effect<ResolvedScope>
  /** Events in scope after `afterSeq`, oldest first. */
  readonly readAfter: (scope: ResolvedScope, afterSeq: number) => Effect.Effect<ReadonlyArray<CelloEvent>>
  /** How many events in scope come after `afterSeq`. */
  readonly countAfter: (scope: ResolvedScope, afterSeq: number) => Effect.Effect<number>
  /** The highest committed seq, 0 when there are none. */
  readonly latestSeq: Effect.Effect<number>
  /** A project's latest events on tasks and comments, newest first; not ones a migration wrote. */
  readonly recent: (projectId: string, limit: number) => Effect.Effect<ReadonlyArray<CelloEvent>>
  /**
   * A page of a project's activity (@cello/domain/activity's `isActivity`), newest first: up to `limit` of
   * its own events, plus the workspace's column events between the oldest of those and `before` (on the
   * last page, back to the project's first event). `next` is the oldest project event's seq when there's
   * more. A row that doesn't decode is skipped with a warning.
   */
  readonly activity: (read: ActivityRead) => Effect.Effect<{ readonly events: ReadonlyArray<CelloEvent>; readonly next: number | null }>
  /** Everyone with activity in a project, its workspace's column changes since the project began included. */
  readonly activityActors: (project: { readonly projectId: string; readonly workspaceId: string }) => Effect.Effect<ReadonlyArray<string>>
}>()("cello/EventStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  const scopeWhere = (scope: ResolvedScope, afterSeq: number) =>
    scope.projectId === null
      ? sql`workspace_id = ${scope.workspaceId} AND seq > ${afterSeq}`
      : sql`seq > ${afterSeq} AND (project_id = ${scope.projectId} OR (project_id IS NULL AND workspace_id = ${scope.workspaceId}))`

  const append = Effect.fn("EventStore.append")(function* (body: EventBody, context: EventContext) {
    const entity = entityOf(body)
    const { type, ...payload } = body
    const rows = yield* sql<{ seq: number }>`
      INSERT INTO events (ts, type, entity_type, entity_id, workspace_id, project_id, command_id, actor_id, source,
                          schema_version, payload, created_at)
      VALUES (${context.ts}, ${type}, ${entity.type}, ${entity.id}, ${context.workspaceId}, ${context.projectId},
              ${context.commandId}, ${context.actorId}, ${context.source}, ${CURRENT_SCHEMA_VERSION}, ${JSON.stringify(payload)}, ${context.ts})
      RETURNING seq`
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc needs this cast (without it, TS2719); oxlint's type-aware pass (tsrs) disagrees and its fix would remove it
    return { ...context, ...body, seq: rows[0]!.seq, schemaVersion: CURRENT_SCHEMA_VERSION } as CelloEvent
  })

  const history = Effect.fn("EventStore.history")(function* (entityId: string) {
    const rows = yield* sql<EventRow>`SELECT * FROM events WHERE entity_id = ${entityId} ORDER BY seq`
    return rows.map(decodeRow)
  }, Effect.orDie)

  const resolveScope = Effect.fn("EventStore.resolveScope")(function* (scope: Scope) {
    if ("workspaceId" in scope) return { workspaceId: scope.workspaceId, projectId: null }
    const rows = yield* sql<{ workspace_id: string }>`SELECT workspace_id FROM projects WHERE id = ${scope.projectId}`
    return { workspaceId: rows[0]?.workspace_id ?? "", projectId: scope.projectId }
  }, Effect.orDie)

  const readAfter = Effect.fn("EventStore.readAfter")(function* (scope: ResolvedScope, afterSeq: number) {
    const rows = yield* sql<EventRow>`SELECT * FROM events WHERE ${scopeWhere(scope, afterSeq)} ORDER BY seq`
    return rows.map(decodeRow)
  }, Effect.orDie)

  const countAfter = Effect.fn("EventStore.countAfter")(function* (scope: ResolvedScope, afterSeq: number) {
    const rows = yield* sql<{ count: number }>`SELECT COUNT(*) AS count FROM events WHERE ${scopeWhere(scope, afterSeq)}`
    return rows[0]!.count
  }, Effect.orDie)

  const latestSeq = sql<{ seq: number }>`SELECT COALESCE(MAX(seq), 0) AS seq FROM events`.pipe(
    Effect.map((rows) => rows[0]!.seq),
    Effect.orDie,
    Effect.withSpan("EventStore.latestSeq"),
  )

  // Older builds' receipts, packets, questions and testing-profile changes aren't in it (LEGACY_EVENT_TYPES).
  const recent = Effect.fn("EventStore.recent")(function* (projectId: string, limit: number) {
    const rows = yield* sql<EventRow>`
      SELECT * FROM events WHERE project_id = ${projectId} AND entity_type IN ('task', 'comment')
        AND NOT ${sql.in("type", LEGACY_EVENT_TYPES)} AND command_id NOT LIKE ${`${MIGRATION_COMMAND_PREFIX}%`}
      ORDER BY seq DESC LIMIT ${limit}`
    return rows.map(decodeRow)
  }, Effect.orDie)

  // The SQL form of `isActivity`; the parity test in ActivityService.test.ts holds the two together.
  const isActivity = (actorIds: ReadonlyArray<string> | undefined) =>
    sql`${sql.in("type", ACTIVITY_EVENT_TYPES)} AND command_id NOT LIKE ${`${MIGRATION_COMMAND_PREFIX}%`}
      AND NOT (type = 'task.moved' AND json_extract(payload, '$.from.statusId') IS json_extract(payload, '$.to.statusId'))
      ${actorIds === undefined ? sql`` : sql`AND ${sql.in("actor_id", actorIds)}`}`

  const readable = Effect.fnUntraced(function* (rows: ReadonlyArray<EventRow>) {
    const events: CelloEvent[] = []
    for (const row of rows) {
      try {
        events.push(decodeRow(row))
      } catch (error) {
        yield* Effect.logWarning(`Activity skipped event ${row.seq} (${row.type}): it doesn't decode`, error)
      }
    }
    return events
  })

  // Its reads run in one transaction, so they all see the same events.
  const activity = Effect.fn("EventStore.activity")(function* (read: ActivityRead) {
    const before = read.before ?? Number.MAX_SAFE_INTEGER
    const { page, next, columns } = yield* sql.withTransaction(activityRows(read, before))
    const events = [...page, ...columns].sort((a, b) => b.seq - a.seq)
    return { events: yield* readable(events), next }
  }, Effect.orDie)

  const activityRows = Effect.fnUntraced(function* (read: ActivityRead, before: number) {
    // One more than asked for says whether there's another page.
    const rows = yield* sql<EventRow>`
      SELECT * FROM events WHERE project_id = ${read.projectId} AND seq < ${before} AND ${isActivity(read.actorIds)}
      ORDER BY seq DESC LIMIT ${read.limit + 1}`
    const page = rows.slice(0, read.limit)
    const next = rows.length > read.limit ? page.at(-1)!.seq : null
    const from = next ?? (yield* sql<{ seq: number | null }>`SELECT MIN(seq) AS seq FROM events WHERE project_id = ${read.projectId}`)[0]!.seq
    const columns = from === null ? [] : yield* sql<EventRow>`
      SELECT * FROM events WHERE workspace_id = ${read.workspaceId} AND project_id IS NULL AND seq > ${from} AND seq < ${before}
        AND ${isActivity(read.actorIds)}`
    return { page, next, columns }
  })

  const activityActors = Effect.fn("EventStore.activityActors")(function* (project: { readonly projectId: string; readonly workspaceId: string }) {
    const rows = yield* sql<{ actor_id: string }>`
      SELECT actor_id FROM events WHERE project_id = ${project.projectId} AND ${isActivity(undefined)}
      UNION
      SELECT actor_id FROM events WHERE workspace_id = ${project.workspaceId} AND project_id IS NULL AND ${isActivity(undefined)}
        AND seq > (SELECT MIN(seq) FROM events WHERE project_id = ${project.projectId})`
    return rows.map((r) => r.actor_id)
  }, Effect.orDie)

  return EventStore.of({ append, history, resolveScope, readAfter, countAfter, latestSeq, recent, activity, activityActors })
})

export const layer = Layer.effect(EventStore, make)
