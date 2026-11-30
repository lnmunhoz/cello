// Reading rows into contract entities. Every service and the snapshot read through these, so a
// column maps to a field in exactly one place. Each reader takes a WHERE fragment over its aliases.
import type {
  Actor,
  Attachment,
  AttachmentKind,
  Comment,
  DocumentKind,
  DocumentSummary,
  Label,
  LabelGroup,
  Milestone,
  MilestoneState,
  Priority,
  Project,
  Reaction,
  Status,
  KnownStatusCategory,
  Task,
  Workspace,
} from "@cello/contract/entities"
import { formatTaskKey } from "@cello/domain/taskKey"
import * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import type * as Statement from "effect/sql/Statement"

type Sql = SqlClient.SqlClient
type Where = Statement.Fragment

interface ActorRow {
  id: string
  kind: "human" | "agent"
  name: string
  client: string | null
  color: string
  created_at: number
}

export const selectActors = (sql: Sql) =>
  sql<ActorRow>`SELECT id, kind, name, client, color, created_at FROM actors ORDER BY created_at, id`.pipe(
    Effect.map((rows) =>
      rows.map((r): Actor => ({
        id: r.id,
        kind: r.kind,
        name: r.name,
        client: r.client,
        color: r.color,
        createdAt: r.created_at,
      }))),
  )

interface WorkspaceRow {
  id: string
  name: string
  slug: string
  position: string
  created_at: number
  updated_at: number
  archived_at: number | null
}

/** Alias: `w`. */
export const selectWorkspaces = (sql: Sql, where: Where) =>
  sql<WorkspaceRow>`SELECT w.* FROM workspaces w WHERE ${where} ORDER BY w.position, w.id`.pipe(
    Effect.map((rows) =>
      rows.map((r): Workspace => ({
        id: r.id,
        name: r.name,
        slug: r.slug,
        position: r.position,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        archivedAt: r.archived_at,
      }))),
  )

interface ProjectRow {
  id: string
  workspace_id: string
  name: string
  key: string
  color: string
  description: string
  repo_path: string | null
  created_at: number
  updated_at: number
  archived_at: number | null
}

/** Alias: `p`. */
export const selectProjects = (sql: Sql, where: Where) =>
  sql<ProjectRow>`
    SELECT p.id, p.workspace_id, p.name, p.key, p.color, p.description, r.path AS repo_path,
           p.created_at, p.updated_at, p.archived_at
    FROM projects p LEFT JOIN project_repos r ON r.project_id = p.id AND r.is_main = 1
    WHERE ${where} ORDER BY p.created_at, p.id`.pipe(
    Effect.map((rows) =>
      rows.map((r): Project => ({
        id: r.id,
        workspaceId: r.workspace_id,
        name: r.name,
        key: r.key,
        color: r.color,
        description: r.description,
        repoPath: r.repo_path,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        archivedAt: r.archived_at,
      }))),
  )

interface StatusRow {
  id: string
  workspace_id: string
  name: string
  category: KnownStatusCategory
  position: string
  color: string
  hidden: number
  created_at: number
  updated_at: number
  deleted_at: number | null
}

/** Alias: `s`. Deleted columns too (CEL-234): filter on `s.deleted_at IS NULL` for live ones. */
export const selectStatuses = (sql: Sql, where: Where) =>
  sql<StatusRow>`SELECT s.* FROM statuses s WHERE ${where} ORDER BY s.position, s.id`.pipe(
    Effect.map((rows) =>
      rows.map((r): Status => ({
        id: r.id,
        workspaceId: r.workspace_id,
        name: r.name,
        category: r.category,
        position: r.position,
        color: r.color,
        hidden: r.hidden === 1,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        deletedAt: r.deleted_at,
      }))),
  )

interface LabelRow {
  id: string
  workspace_id: string
  project_id: string
  name: string
  color: string
  label_group: LabelGroup
  created_at: number
  updated_at: number
  archived_at: number | null
}

/** Alias: `l`. */
export const selectLabels = (sql: Sql, where: Where) =>
  sql<LabelRow>`SELECT l.* FROM labels l WHERE ${where} ORDER BY l.name, l.id`.pipe(
    Effect.map((rows) =>
      rows.map((r): Label => ({
        id: r.id,
        workspaceId: r.workspace_id,
        projectId: r.project_id,
        name: r.name,
        color: r.color,
        group: r.label_group,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        archivedAt: r.archived_at,
      }))),
  )

interface MilestoneRow {
  id: string
  project_id: string
  name: string
  goal: string
  target_date: string | null
  position: string
  state: MilestoneState
  closed_at: number | null
  created_at: number
  updated_at: number
}

/** Alias: `m`. In the order the human set (CEL-113). */
export const selectMilestones = (sql: Sql, where: Where) =>
  sql<MilestoneRow>`SELECT m.* FROM milestones m WHERE ${where} ORDER BY m.project_id, m.position, m.id`.pipe(
    Effect.map((rows) =>
      rows.map((r): Milestone => ({
        id: r.id,
        projectId: r.project_id,
        name: r.name,
        goal: r.goal,
        targetDate: r.target_date,
        position: r.position,
        state: r.state,
        closedAt: r.closed_at,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }))),
  )

interface TaskRow {
  id: string
  project_id: string
  project_key: string
  number: number
  title: string
  description: string
  status_id: string
  priority: Priority
  position: string
  due_date: string | null
  parent_id: string | null
  milestone_id: string | null
  created_by_actor_id: string
  updated_by_actor_id: string | null
  version: number
  created_at: number
  updated_at: number
  archived_at: number | null
}

/** Aliases: `t` (tasks) and `p` (its project). */
export const selectTasks = (sql: Sql, where: Where) =>
  Effect.gen(function* () {
    const rows = yield* sql<TaskRow>`
      SELECT t.*, p.key AS project_key FROM tasks t JOIN projects p ON p.id = t.project_id
      WHERE ${where} ORDER BY t.project_id, t.number`
    const links = yield* sql<{ task_id: string; label_id: string }>`
      SELECT tl.task_id, tl.label_id FROM task_labels tl
      JOIN tasks t ON t.id = tl.task_id JOIN projects p ON p.id = t.project_id
      WHERE ${where} ORDER BY tl.created_at, tl.label_id`
    const commentRows = yield* sql<{ task_id: string; count: number; last_at: number }>`
      SELECT c.task_id, COUNT(*) AS count, MAX(c.updated_at) AS last_at FROM comments c
      JOIN tasks t ON t.id = c.task_id JOIN projects p ON p.id = t.project_id
      WHERE ${where} AND c.deleted_at IS NULL GROUP BY c.task_id`
    const comments = new Map(commentRows.map((c) => [c.task_id, c]))
    const labelIds = new Map<string, string[]>()
    for (const link of links) {
      const list = labelIds.get(link.task_id)
      if (list) list.push(link.label_id)
      else labelIds.set(link.task_id, [link.label_id])
    }
    return rows.map((r): Task => ({
      id: r.id,
      projectId: r.project_id,
      number: r.number,
      key: formatTaskKey(r.project_key, r.number),
      title: r.title,
      description: r.description,
      statusId: r.status_id,
      priority: r.priority,
      position: r.position,
      dueDate: r.due_date,
      parentId: r.parent_id,
      labelIds: labelIds.get(r.id) ?? [],
      milestoneId: r.milestone_id,
      createdByActorId: r.created_by_actor_id,
      updatedByActorId: r.updated_by_actor_id,
      commentCount: comments.get(r.id)?.count ?? 0,
      lastCommentAt: comments.get(r.id)?.last_at ?? null,
      version: r.version,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      archivedAt: r.archived_at,
    }))
  })

interface CommentRow {
  id: string
  task_id: string
  body: string
  actor_id: string
  created_at: number
  updated_at: number
  deleted_at: number | null
}

const toComment = (r: CommentRow, attachments: ReadonlyArray<Attachment>): Comment => ({
  id: r.id,
  taskId: r.task_id,
  body: r.body,
  actorId: r.actor_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  deletedAt: r.deleted_at,
  attachments,
})

interface ReactionRow {
  id: string
  comment_id: string
  task_id: string
  emoji: string
  actor_id: string
  created_at: number
}

const toReaction = (r: ReactionRow): Reaction => ({
  id: r.id,
  commentId: r.comment_id,
  taskId: r.task_id,
  emoji: r.emoji,
  actorId: r.actor_id,
  createdAt: r.created_at,
})

/** Alias: `r` (comment_reactions). Oldest first. */
export const selectReactions = (sql: Sql, where: Where) =>
  sql<ReactionRow>`SELECT r.id, r.comment_id, r.task_id, r.emoji, r.actor_id, r.created_at
    FROM comment_reactions r WHERE ${where} ORDER BY r.created_at, r.rowid`.pipe(Effect.map((rows) => rows.map(toReaction)))

/** The comments with their reactions (CEL-77), in one more query. */
const withReactions = (sql: Sql, comments: ReadonlyArray<Comment>) =>
  Effect.gen(function* () {
    if (comments.length === 0) return comments
    const reactions = yield* selectReactions(sql, sql.in("r.comment_id", [...new Set(comments.map((c) => c.id))]))
    return comments.map((c): Comment => ({ ...c, reactions: reactions.filter((r) => r.commentId === c.id) }))
  })

/** The screenshots of these comments that aren't deleted (CEL-73), by comment id, oldest first. */
const commentAttachments = (sql: Sql, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const byComment = new Map<string, Attachment[]>()
    if (ids.length === 0) return byComment
    const files = yield* sql<AttachmentRow & { comment_id: string }>`
      SELECT * FROM attachments WHERE ${sql.in("comment_id", ids)} AND deleted_at IS NULL ORDER BY created_at, rowid`
    for (const f of files) byComment.set(f.comment_id, [...(byComment.get(f.comment_id) ?? []), toAttachment(f)])
    return byComment
  })

/** The comments of these rows, each with its screenshots (CEL-73) and its reactions (CEL-77). */
const commentsOf = (sql: Sql, rows: ReadonlyArray<CommentRow>) =>
  Effect.gen(function* () {
    const files = yield* commentAttachments(sql, rows.map((r) => r.id))
    return yield* withReactions(sql, rows.map((r) => toComment(r, files.get(r.id) ?? [])))
  })

/** Alias: `c`. Each comment comes with its screenshots and its reactions. */
export const selectComments = (sql: Sql, where: Where) =>
  Effect.gen(function* () {
    const rows = yield* sql<CommentRow>`SELECT c.* FROM comments c WHERE ${where} ORDER BY c.created_at, c.rowid`
    return yield* commentsOf(sql, rows)
  })

interface AttachmentRow {
  id: string
  task_id: string
  answer_to: string | null
  kind: AttachmentKind
  name: string
  url: string | null
  caption: string
  mime: string | null
  bytes: number | null
  poster_path: string | null
  actor_id: string
  created_at: number
  deleted_at: number | null
}

export const toAttachment = (r: AttachmentRow): Attachment => ({
  id: r.id,
  taskId: r.task_id,
  kind: r.kind,
  name: r.name,
  url: r.url,
  caption: r.caption,
  mime: r.mime,
  bytes: r.bytes,
  hasPoster: r.poster_path !== null,
  actorId: r.actor_id,
  createdAt: r.created_at,
  deletedAt: r.deleted_at,
})

interface DocumentRow {
  id: string
  workspace_id: string
  project_id: string
  kind: DocumentKind
  slug: string
  title: string
  summary: string
  version: number
  created_by_actor_id: string
  updated_by_actor_id: string
  created_at: number
  updated_at: number
  archived_at: number | null
  author_name: string
  author_color: string
}

/**
 * Aliases: `d` (documents) and `p` (its project). Newest first, without bodies; each comes with the
 * tasks it links to (oldest link first) and who saved its latest version.
 */
export const selectDocuments = (sql: Sql, where: Where) =>
  Effect.gen(function* () {
    const rows = yield* sql<DocumentRow>`
      SELECT d.id, d.workspace_id, d.project_id, d.kind, d.slug, d.title, d.summary, d.version,
             d.created_by_actor_id, d.updated_by_actor_id, d.created_at, d.updated_at, d.archived_at,
             a.name AS author_name, a.color AS author_color
      FROM documents d JOIN projects p ON p.id = d.project_id
      JOIN actors a ON a.id = d.updated_by_actor_id
      WHERE ${where} ORDER BY d.updated_at DESC, d.id DESC`
    const links = rows.length === 0 ? [] : yield* sql<{ document_id: string; task_id: string; project_key: string; number: number }>`
      SELECT dt.document_id, t.id AS task_id, tp.key AS project_key, t.number
      FROM document_tasks dt JOIN tasks t ON t.id = dt.task_id JOIN projects tp ON tp.id = t.project_id
      WHERE ${sql.in("dt.document_id", rows.map((r) => r.id))} ORDER BY dt.created_at, t.number`
    return rows.map((r): DocumentSummary => ({
      id: r.id,
      workspaceId: r.workspace_id,
      projectId: r.project_id,
      kind: r.kind,
      slug: r.slug,
      title: r.title,
      summary: r.summary,
      version: r.version,
      tasks: links.filter((l) => l.document_id === r.id).map((l) => ({ id: l.task_id, key: formatTaskKey(l.project_key, l.number) })),
      createdByActorId: r.created_by_actor_id,
      updatedByActorId: r.updated_by_actor_id,
      updatedBy: { name: r.author_name, color: r.author_color },
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      archivedAt: r.archived_at,
    }))
  })

