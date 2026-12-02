// Upgrading a database that already has data. 0003 rebuilds `attachments` (a page's files hang off its
// document, not a task) and must keep every row. 0005 adds build history to a copy of a database that
// has a board on it, and changes nothing else. 0006 rebuilds `statuses` (a new category, under the
// tasks that reference it) and `inbox_items`, and adds Needs input to the workspaces that lack it.
// 0010 rebuilds `reviews` (a new decision, under the evidence that references it) with its search triggers.
import * as fs from "node:fs"
import * as path from "node:path"
import * as SqliteMigrator from "@effect/sql-sqlite-bun/SqliteMigrator"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { APP_VERSION } from "@cello/release/version"
import { tempDataDir } from "../testing/tempDir.ts"
import * as Migrations from "./Migrations.ts"
import init from "./migrations/0001_init.ts"
import reviews from "./migrations/0002_reviews.ts"
import documents from "./migrations/0003_documents.ts"
import inbox from "./migrations/0004_inbox.ts"
import builds from "./migrations/0005_builds.ts"
import asks from "./migrations/0006_asks.ts"
import * as Sqlite from "./Sqlite.ts"

const untilReviews = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord({ "0001_init": init, "0002_reviews": reviews }),
  table: "migrations",
}).pipe(Effect.orDie)

describe("migration 0003_documents", () => {
  it.effect("keeps review attachments when it rebuilds the table, and lets a document own files", () =>
    Effect.gen(function* () {
      yield* untilReviews
      const sql = yield* SqlClient.SqlClient
      yield* sql`INSERT INTO actors (id, kind, name, color, created_at) VALUES ('a1', 'human', 'Lucas', '#5E6AD2', 1)`
      yield* sql`INSERT INTO workspaces (id, name, slug, position, created_at, updated_at) VALUES ('w1', 'Personal', 'personal', 'a0', 1, 1)`
      yield* sql`INSERT INTO projects (id, workspace_id, name, key, color, created_at, updated_at) VALUES ('p1', 'w1', 'Cello', 'CEL', '#5E6AD2', 1, 1)`
      yield* sql`INSERT INTO statuses (id, workspace_id, name, category, position, color, created_at, updated_at)
        VALUES ('s1', 'w1', 'Todo', 'unstarted', 'a0', '#999999', 1, 1)`
      yield* sql`INSERT INTO tasks (id, project_id, number, title, status_id, position, created_by_actor_id, created_at, updated_at)
        VALUES ('t1', 'p1', 1, 'Evidence', 's1', 'a0', 'a1', 1, 1)`
      yield* sql`INSERT INTO reviews (id, task_id, summary, steps, actor_id, created_at) VALUES ('r1', 't1', 'Done', '[]', 'a1', 1)`
      yield* sql`INSERT INTO attachments (id, task_id, review_id, kind, name, path, caption, mime, bytes, poster_path, actor_id, created_at)
        VALUES ('f1', 't1', 'r1', 'video', 'flow.mp4', 't1/f1.mp4', 'The flow', 'video/mp4', 1024, 't1/f1.poster.jpg', 'a1', 1)`
      const before = yield* sql`SELECT id, task_id, review_id, kind, name, path, caption, mime, bytes, poster_path, actor_id, created_at FROM attachments`

      yield* Migrations.run
      expect(yield* sql`SELECT id, task_id, review_id, kind, name, path, caption, mime, bytes, poster_path, actor_id, created_at FROM attachments`)
        .toEqual(before)

      yield* sql`INSERT INTO documents (id, workspace_id, project_id, kind, slug, title, body, created_by_actor_id, updated_by_actor_id, created_at, updated_at)
        VALUES ('d1', 'w1', 'p1', 'page', 'report', 'Report', '# Report', 'a1', 'a1', 1, 1)`
      yield* sql`INSERT INTO attachments (id, document_id, kind, name, path, mime, bytes, sha256, actor_id, created_at)
        VALUES ('f2', 'd1', 'image', 'chart.png', 'documents/d1/f2.png', 'image/png', 10, 'abc', 'a1', 1)`
      // Every file belongs to a task or a document.
      const orphan = yield* Effect.exit(sql`INSERT INTO attachments (id, kind, name, actor_id, created_at) VALUES ('f3', 'file', 'x.txt', 'a1', 1)`)
      expect(orphan._tag).toBe("Failure")
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})

// Lucas's live board already has tasks and their events: 0007 adds the stage and "last changed" columns
// without touching anything else, and fills "last changed" from each task's latest event.
describe("migration 0007_task_stage", () => {
  it.effect("adds the columns, keeps every task, and backfills who changed each task last", () =>
    Effect.gen(function* () {
      yield* untilInbox
      const sql = yield* SqlClient.SqlClient
      yield* sql`INSERT INTO actors (id, kind, name, color, created_at) VALUES ('human', 'human', 'Lucas', '#5E6AD2', 1)`
      yield* sql`INSERT INTO actors (id, kind, name, client, color, created_at) VALUES ('agent', 'agent', 'Claude Code', 'Claude Code', '#10B981', 1)`
      yield* sql`INSERT INTO agent_sessions (id, actor_id, external_id, client_name, identity_json, started_at, last_seen_at, created_at)
        VALUES ('sess', 'agent', '2fd0505c-1', 'Claude Code', '{}', 1, 1, 1)`
      yield* sql`INSERT INTO workspaces (id, name, slug, position, created_at, updated_at) VALUES ('w1', 'Personal', 'personal', 'a0', 1, 1)`
      yield* sql`INSERT INTO projects (id, workspace_id, name, key, color, created_at, updated_at) VALUES ('p1', 'w1', 'Cello', 'CEL', '#5E6AD2', 1, 1)`
      yield* sql`INSERT INTO statuses (id, workspace_id, name, category, position, color, created_at, updated_at)
        VALUES ('s1', 'w1', 'Todo', 'unstarted', 'a0', '#999999', 1, 1)`
      for (const n of [1, 2, 3]) {
        yield* sql`INSERT INTO tasks (id, project_id, number, title, status_id, position, created_by_actor_id, created_at, updated_at)
          VALUES (${`t${n}`}, 'p1', ${n}, ${`Task ${n}`}, 's1', ${`a${n}`}, 'human', 1, 1)`
      }
      const event = (entityType: string, entityId: string, actor: string, session: string | null) =>
        sql`INSERT INTO events (ts, type, entity_type, entity_id, workspace_id, project_id, command_id, actor_id, session_id, schema_version, payload, created_at)
          VALUES (1, 'x.y', ${entityType}, ${entityId}, 'w1', 'p1', 'c', ${actor}, ${session}, 1, '{}', 1)`
      // t1: created by Lucas, then claimed by the agent session. t2: the agent's comment isn't a task change.
      yield* event("task", "t1", "human", null)
      yield* event("task", "t1", "agent", "sess")
      yield* event("task", "t2", "human", null)
      yield* event("comment", "t2", "agent", "sess")
      // t3 has no events at all: its creator stands in.
      const before = yield* sql`SELECT id, title, status_id, position, version FROM tasks ORDER BY id`

      yield* Migrations.run
      expect(yield* sql`SELECT id, title, status_id, position, version FROM tasks ORDER BY id`).toEqual(before)
      expect(yield* sql`SELECT id, stage, updated_by_actor_id, updated_by_session_id FROM tasks ORDER BY id`).toEqual([
        { id: "t1", stage: null, updated_by_actor_id: "agent", updated_by_session_id: "sess" },
        { id: "t2", stage: null, updated_by_actor_id: "human", updated_by_session_id: null },
        { id: "t3", stage: null, updated_by_actor_id: "human", updated_by_session_id: null },
      ])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})

const untilInbox = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord({ "0001_init": init, "0002_reviews": reviews, "0003_documents": documents, "0004_inbox": inbox }),
  table: "migrations",
}).pipe(Effect.orDie)

/** Every table's rows but the migrations bookkeeping and the new builds table: what 0005 must leave alone. */
const boardRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const tables = yield* sql<{ name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('migrations', 'builds') AND name NOT LIKE 'sqlite_%' ORDER BY name`
  const rows: Record<string, unknown> = {}
  for (const { name } of tables) rows[name] = yield* sql.unsafe(`SELECT * FROM "${name}" ORDER BY rowid`)
  return rows
})

describe("migration 0005_builds", () => {
  it.effect("adds the builds table to a copy of a database with a board on it, keeps every row, and is safe to run again", () =>
    Effect.gen(function* () {
      const dir = yield* tempDataDir
      const original = path.join(dir, "cello.db")
      // A database as the live board has it before CEL-50: migrated to 0004, seeded, with a project and a task.
      const before = yield* Effect.gen(function* () {
        yield* untilInbox
        const sql = yield* SqlClient.SqlClient
        // Seeded as that build seeded it (today's defaults carry Needs input, a category 0004 doesn't know).
        yield* sql`INSERT INTO actors (id, kind, name, color, created_at) VALUES ('human', 'human', 'Lucas', '#3B82F6', 1)`
        yield* sql`INSERT INTO workspaces (id, name, slug, position, created_at, updated_at) VALUES ('w1', 'Personal', 'personal', 'a0', 1, 1)`
        yield* sql`INSERT INTO statuses (id, workspace_id, name, category, position, color, created_at, updated_at)
          VALUES ('s1', 'w1', 'Todo', 'unstarted', 'a1', '#6B7280', 1, 1)`
        const [human] = yield* sql<{ id: string }>`SELECT id FROM actors`
        const [workspace] = yield* sql<{ id: string }>`SELECT id FROM workspaces`
        const [status] = yield* sql<{ id: string }>`SELECT id FROM statuses ORDER BY position LIMIT 1`
        yield* sql`INSERT INTO projects (id, workspace_id, name, key, color, created_at, updated_at)
          VALUES ('p1', ${workspace!.id}, 'Cello', 'CEL', '#5E6AD2', 1, 1)`
        yield* sql`INSERT INTO tasks (id, project_id, number, title, status_id, position, created_by_actor_id, created_at, updated_at)
          VALUES ('t1', 'p1', 1, 'Build history', ${status!.id}, 'a0', ${human!.id}, 1, 1)`
        return yield* boardRows
      }).pipe(Effect.provide(Sqlite.layer(original)), Effect.scoped)

      // Migrate a copy, the way a migration is checked before it reaches the live board.
      const copy = path.join(dir, "copy.db")
      fs.copyFileSync(original, copy)
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        // Up to 0005 only: 0006 (asks, CEL-47) adds a status, and has its own test below.
        yield* beforeAsks
        expect(yield* boardRows).toEqual(before)
        expect(yield* sql`SELECT * FROM builds`).toEqual([])
        expect((yield* sql<{ name: string }>`SELECT name FROM migrations`).map((m) => m.name)).toContain("builds")

        // Again, as every server start does (nothing pending), and the migration itself twice: no change, no error.
        yield* beforeAsks
        yield* builds
        yield* sql`INSERT INTO builds (id, number, version, commit_hash, web_built_at, started_at, last_started_at, changes, created_at)
          VALUES ('0.2.0+aaaaaaa.1', 1, '0.2.0', 'aaaaaaa', 1, 2, 2, '[]', 2)`
        yield* builds
        expect(yield* sql`SELECT id FROM builds`).toEqual([{ id: "0.2.0+aaaaaaa.1" }])
        expect(yield* boardRows).toEqual(before)
      }).pipe(Effect.provide(Sqlite.layer(copy)), Effect.scoped)
    }).pipe(Effect.scoped))
})

/** Up to 0006: 0007 (task stage, CEL-35) changes task rows on purpose, and has its own test. */
const untilAsks = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord({ "0001_init": init, "0002_reviews": reviews, "0003_documents": documents, "0004_inbox": inbox, "0005_builds": builds, "0006_asks": asks }),
  table: "migrations",
}).pipe(Effect.orDie)

const beforeAsks = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord({ "0001_init": init, "0002_reviews": reviews, "0003_documents": documents, "0004_inbox": inbox, "0005_builds": builds }),
  table: "migrations",
}).pipe(Effect.orDie)

/**
 * A board as it is before CEL-47, with every table 0006 rebuilds or touches holding rows: Personal
 * (the default statuses), Work (renamed and reordered statuses, no In Review), Old (archived, with a
 * status of its own already named "needs input"), tasks in every status, some claimed, a review with
 * evidence, comments with inbox items (one read), a document and an event.
 */
const realisticBoard = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`INSERT INTO actors (id, kind, name, color, created_at) VALUES ('human', 'human', 'Lucas', '#3B82F6', 1),
    ('claude', 'agent', 'Claude Code', '#F97316', 2)`
  yield* sql`INSERT INTO agent_sessions (id, actor_id, external_id, client_name, identity_json, started_at, last_seen_at, created_at)
    VALUES ('sess', 'claude', '2fd0505c', 'Claude Code', '{}', 2, 2, 2)`
  yield* sql`INSERT INTO workspaces (id, name, slug, position, created_at, updated_at, archived_at) VALUES
    ('personal', 'Personal', 'personal', 'a0', 1, 1, NULL), ('work', 'Work', 'work', 'a1', 1, 1, NULL), ('old', 'Old', 'old', 'a2', 1, 1, 9)`
  const statuses: ReadonlyArray<readonly [string, string, string, string, string, number]> = [
    ["p-backlog", "personal", "Backlog", "backlog", "a0", 1],
    ["p-todo", "personal", "Todo", "unstarted", "a1", 0],
    ["p-doing", "personal", "In Progress", "started", "a2", 0],
    ["p-review", "personal", "In Review", "started", "a3", 0],
    ["p-done", "personal", "Done", "completed", "a4", 0],
    ["p-canceled", "personal", "Canceled", "canceled", "a5", 1],
    ["w-todo", "work", "Up next", "unstarted", "Zz", 0],
    ["w-building", "work", "Building", "started", "a0V", 0],
    ["w-shipped", "work", "Shipped", "completed", "a1", 0],
    ["o-todo", "old", "Todo", "unstarted", "a1", 0],
    ["o-input", "old", "needs input", "started", "a2", 0],
    ["o-done", "old", "Done", "completed", "a3", 0],
  ]
  for (const [id, ws, name, category, position, hidden] of statuses) {
    yield* sql`INSERT INTO statuses (id, workspace_id, name, category, position, color, hidden, created_at, updated_at)
      VALUES (${id}, ${ws}, ${name}, ${category}, ${position}, '#999999', ${hidden}, 3, 4)`
  }
  yield* sql`INSERT INTO projects (id, workspace_id, name, key, color, created_at, updated_at) VALUES
    ('cel', 'personal', 'Cello', 'CEL', '#5E6AD2', 1, 1), ('wrk', 'work', 'Work', 'WRK', '#5E6AD2', 1, 1), ('old', 'old', 'Old', 'OLD', '#5E6AD2', 1, 1)`
  let n = 0
  for (const [statusId, ws] of statuses) {
    const project = ws === "personal" ? "cel" : ws === "work" ? "wrk" : "old"
    for (let i = 0; i < 3; i++) {
      n++
      yield* sql`INSERT INTO tasks (id, project_id, number, title, status_id, position, assignee_actor_id, assignee_session_id,
                                    created_by_actor_id, version, created_at, updated_at)
        VALUES (${`t${n}`}, ${project}, ${n}, ${`Task ${n}`}, ${statusId}, ${`a${i}`}, ${i === 0 ? "claude" : null},
                ${i === 0 ? "sess" : null}, 'human', ${n}, ${n}, ${n})`
    }
  }
  yield* sql`INSERT INTO reviews (id, task_id, summary, steps, actor_id, session_id, created_at) VALUES ('r1', 't10', 'Done', '["Run it"]', 'claude', 'sess', 5)`
  yield* sql`INSERT INTO attachments (id, task_id, review_id, kind, name, path, caption, mime, bytes, poster_path, actor_id, session_id, created_at)
    VALUES ('f1', 't10', 'r1', 'video', 'flow.mp4', 't10/f1.mp4', 'The flow', 'video/mp4', 1024, 't10/f1.poster.jpg', 'claude', 'sess', 5)`
  yield* sql`INSERT INTO comments (id, task_id, body, actor_id, created_at, updated_at) VALUES
    ('c1', 't7', 'Please cover the empty state', 'human', 6, 6), ('c2', 't7', 'Also the dark theme', 'human', 7, 7)`
  yield* sql`INSERT INTO inbox_items (id, session_id, comment_id, task_id, kind, created_at, read_at) VALUES
    ('i1', 'sess', 'c1', 't7', 'comment', 6, 8), ('i2', 'sess', 'c2', 't7', 'send_back', 7, NULL)`
  yield* sql`INSERT INTO documents (id, workspace_id, project_id, kind, slug, title, body, created_by_actor_id, updated_by_actor_id, created_at, updated_at)
    VALUES ('d1', 'personal', 'cel', 'spec', 'needs-input', 'Needs input', '# Spec', 'human', 'human', 1, 1)`
  yield* sql`INSERT INTO events (ts, type, entity_type, entity_id, workspace_id, project_id, command_id, actor_id, schema_version, payload, created_at)
    VALUES (5, 'task.moved', 'task', 't10', 'personal', 'cel', 'cmd1', 'claude', 1, '{}', 5)`
})

/** Every row 0006 might touch, every column that was there before it. */
const everything = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return {
    statuses: yield* sql`SELECT id, workspace_id, name, category, position, color, hidden, created_at, updated_at FROM statuses ORDER BY id`,
    tasks: yield* sql`SELECT * FROM tasks ORDER BY id`,
    reviews: yield* sql`SELECT * FROM reviews ORDER BY id`,
    attachments: yield* sql`SELECT id, task_id, document_id, review_id, kind, name, path, url, caption, mime, bytes, poster_path, sha256,
                                   actor_id, session_id, created_at, deleted_at FROM attachments ORDER BY id`,
    comments: yield* sql`SELECT * FROM comments ORDER BY id`,
    inbox: yield* sql`SELECT id, session_id, comment_id, task_id, kind, created_at, read_at FROM inbox_items ORDER BY id`,
    documents: yield* sql`SELECT * FROM documents ORDER BY id`,
    events: yield* sql`SELECT * FROM events ORDER BY seq`,
  }
})

describe("migration 0006_asks", () => {
  it.effect("adds Needs input to every workspace without one, between In Progress and In Review, and changes nothing else", () =>
    Effect.gen(function* () {
      yield* beforeAsks
      yield* realisticBoard
      const sql = yield* SqlClient.SqlClient
      const before = yield* everything

      yield* untilAsks
      const after = yield* everything

      // Every existing row, every column, as it was; the only new rows are the Needs input statuses.
      const added = after.statuses.filter((s) => !before.statuses.some((b) => b.id === s.id))
      expect(after.statuses.filter((s) => before.statuses.some((b) => b.id === s.id))).toEqual(before.statuses)
      expect({ ...after, statuses: before.statuses }).toEqual(before)
      expect(added.map((s) => [s.workspace_id, s.name, s.category, s.hidden]).sort((a, b) => byText(a[0], b[0]))).toEqual([
        ["personal", "Needs input", "waiting", 0],
        ["work", "Needs input", "waiting", 0],
      ])

      const order = (ws: string) =>
        sql<{ name: string }>`SELECT name FROM statuses WHERE workspace_id = ${ws} ORDER BY position`.pipe(
          Effect.map((rows) => rows.map((r) => r.name)),
        )
      expect(yield* order("personal")).toEqual(["Backlog", "Todo", "In Progress", "Needs input", "In Review", "Done", "Canceled"])
      expect(yield* order("work")).toEqual(["Up next", "Building", "Needs input", "Shipped"])
      // Old already had one of its own: left alone.
      expect(yield* order("old")).toEqual(["Todo", "needs input", "Done"])

      // The database is whole: every reference resolves, and the integrity check passes.
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([])
      expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])
      // Foreign keys still hold on the rebuilt table; the new category is the only new one allowed.
      const orphan = yield* Effect.exit(sql`INSERT INTO tasks (id, project_id, number, title, status_id, position, created_by_actor_id, created_at, updated_at)
        VALUES ('tx', 'cel', 99, 'Orphan', 'no-such-status', 'a0', 'human', 1, 1)`)
      expect(orphan._tag).toBe("Failure")
      const bad = yield* Effect.exit(sql`INSERT INTO statuses (id, workspace_id, name, category, position, color, created_at, updated_at)
        VALUES ('sx', 'work', 'Bad', 'later', 'b0', '#999999', 1, 1)`)
      expect(bad._tag).toBe("Failure")

      // The next start runs the migrations again: nothing changes.
      const migrated = yield* everything
      yield* untilAsks
      expect(yield* everything).toEqual(migrated)
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))

  it.effect("an inbox item holds a comment or an ask's answers, never both; a task has one open ask at most", () =>
    Effect.gen(function* () {
      yield* beforeAsks
      yield* realisticBoard
      yield* untilAsks
      const sql = yield* SqlClient.SqlClient
      yield* sql`INSERT INTO asks (id, task_id, actor_id, session_id, title, questions, state, created_at)
        VALUES ('k1', 't7', 'claude', 'sess', 'Which layout?', '[]', 'answered', 10)`
      yield* sql`INSERT INTO inbox_items (id, session_id, ask_id, task_id, kind, created_at) VALUES ('i3', 'sess', 'k1', 't7', 'answers', 10)`
      const both = yield* Effect.exit(sql`INSERT INTO inbox_items (id, session_id, comment_id, ask_id, task_id, kind, created_at)
        VALUES ('i4', 'sess', 'c1', 'k1', 't7', 'answers', 10)`)
      expect(both._tag).toBe("Failure")
      const twice = yield* Effect.exit(sql`INSERT INTO inbox_items (id, session_id, ask_id, task_id, kind, created_at)
        VALUES ('i5', 'sess', 'k1', 't7', 'answers', 11)`)
      expect(twice._tag).toBe("Failure")
      yield* sql`INSERT INTO asks (id, task_id, actor_id, title, questions, state, created_at) VALUES ('k2', 't7', 'claude', 'Again', '[]', 'open', 11)`
      const second = yield* Effect.exit(sql`INSERT INTO asks (id, task_id, actor_id, title, questions, state, created_at)
        VALUES ('k3', 't7', 'claude', 'And again', '[]', 'open', 12)`)
      expect(second._tag).toBe("Failure")
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})

/** Up to 0008: what the live board has run before CEL-52. */
const untilSearch = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord(Object.fromEntries(Object.entries(Migrations.records).filter(([id]) => id < "0009"))),
  table: "migrations",
}).pipe(Effect.orDie)

/** Up to 0009: what the live board ran before CEL-71 and CEL-55 (later ones change tables, and have their own tests). */
const untilLabelGroup = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord(Object.fromEntries(Object.entries(Migrations.records).filter(([id]) => id < "0010"))),
  table: "migrations",
}).pipe(Effect.orDie)

/** Plain text order, what `.sort()` does without a comparator. */
const byText = (a: unknown, b: unknown) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0)

const CEL_AREAS = ["board", "list", "task-panel", "review", "pages", "sidebar", "search", "viewer", "agents", "cli", "server", "data", "desktop", "tests", "release"]

// CEL-52: labels get a group (kind, area, milestone or none). Additive: one column with a default, then
// CEL-56's labels put in their groups by name, in any case. Nothing else changes.
describe("migration 0009_label_group", () => {
  it.effect("adds the group, fills it from CEL-56's names, and leaves every other row and column as it was", () =>
    Effect.gen(function* () {
      yield* untilSearch
      yield* realisticBoard
      const sql = yield* SqlClient.SqlClient
      const labels: ReadonlyArray<readonly [string, string, string, number | null]> = [
        ["l-feature", "personal", "feature", null],
        ["l-bug", "personal", "Bug", null],
        ["l-polish", "personal", "polish", null],
        ["l-chore", "personal", "chore", null],
        ["l-docs", "personal", "docs", null],
        ["l-m2", "personal", "M2", null],
        ["l-m3", "personal", "m3", null],
        ...CEL_AREAS.map((name) => [`l-${name}`, "personal", name, null] as const),
        ["l-ui", "personal", "ui", 9],
        ["l-later", "personal", "someday", null],
        ["w-bug", "work", "bug", null],
      ]
      for (const [id, ws, name, archived] of labels) {
        yield* sql`INSERT INTO labels (id, workspace_id, name, color, created_at, updated_at, archived_at)
          VALUES (${id}, ${ws}, ${name}, '#999999', 1, 2, ${archived})`
      }
      yield* sql`INSERT INTO task_labels (task_id, label_id, created_at) VALUES ('t1', 'l-bug', 1), ('t1', 'l-board', 1), ('t2', 'l-m2', 1)`
      const taskLabels = sql`SELECT * FROM task_labels ORDER BY task_id, label_id`
      const labelsBefore = yield* sql<Record<string, unknown>>`SELECT * FROM labels ORDER BY id`
      const before = { ...(yield* everything), taskLabels: yield* taskLabels }

      yield* untilLabelGroup
      const after = yield* sql<Record<string, unknown>>`SELECT * FROM labels ORDER BY id`
      expect(after.map(({ label_group: _, ...rest }) => rest)).toEqual(labelsBefore)
      expect({ ...(yield* everything), taskLabels: yield* taskLabels }).toEqual(before)

      const group = new Map(after.map((l) => [l["id"], l["label_group"]]))
      expect(["l-feature", "l-bug", "l-polish", "l-chore", "l-docs", "w-bug"].map((id) => group.get(id))).toEqual(Array(6).fill("kind"))
      expect([group.get("l-m2"), group.get("l-m3")]).toEqual(["milestone", "milestone"])
      expect(after.filter((l) => l["label_group"] === "area").map((l) => String(l["name"])).sort(byText)).toEqual([...CEL_AREAS].sort(byText))
      expect([group.get("l-ui"), group.get("l-later")]).toEqual(["none", "none"])

      // A label made without a group is in none.
      yield* sql`INSERT INTO labels (id, workspace_id, name, color, created_at, updated_at) VALUES ('l-new', 'personal', 'new', '#999999', 3, 3)`
      expect(yield* sql`SELECT label_group FROM labels WHERE id = 'l-new'`).toEqual([{ label_group: "none" }])

      // The next start runs the migrations again: nothing changes.
      const migrated = yield* sql`SELECT * FROM labels ORDER BY id`
      yield* untilLabelGroup
      expect(yield* sql`SELECT * FROM labels ORDER BY id`).toEqual(migrated)
      expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})

/** Up to 0010 (CEL-71): 0011 adds agent columns and a table, and has its own test. */
const throughReviewWithdrawn = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord(Object.fromEntries(Object.entries(Migrations.records).filter(([id]) => id < "0011"))),
  table: "migrations",
}).pipe(Effect.orDie)

/**
 * Every table, all rows and columns, without the migrations bookkeeping and the link tables 0031 adds (CEL-215:
 * `links_pending` has no rowid, and its own test, 0031_links.test.ts, checks what it holds).
 */
const allRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const tables = yield* sql<{ name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'migrations' AND name NOT LIKE 'sqlite_%'
      AND name NOT LIKE 'search_words%' AND name NOT LIKE 'search_stems%' AND name NOT LIKE 'links%' ORDER BY name`
  const rows: Record<string, unknown> = {}
  for (const { name } of tables) rows[name] = yield* sql.unsafe(`SELECT * FROM "${name}" ORDER BY rowid`)
  return rows
})

/**
 * The rows without what later migrations add, for the tests of the migrations before them: 0014's
 * `inbox_items.read_via` (CEL-76), 0016's `profile_fields` table (CEL-89, empty after migrating),
 * 0017's `inbox_items.cause` (CEL-46, null on every row it finds), 0018's session columns and its
 * `session_runs` and `wake_settings` tables (CEL-92, empty after migrating), 0019's transcript and
 * current step columns on sessions and subagents (CEL-106, null on every row it finds), and 0021's
 * `tasks.last_holder_session_id` and `inbox_items.reopened_from` (CEL-110, null on rows no claim event names),
 * 0022's `model` and `effort` on comments, events, sessions and subagents (CEL-119, null on every row it finds),
 * 0023's `agent_sessions.orchestrating` (CEL-124, 0 on every row it finds),
 * 0025's activity columns on sessions and subagents (CEL-133, CEL-134, null on every row it finds),
 * 0024's `milestones` table and `tasks.milestone_id` (CEL-113, empty and null where no Milestone label was),
 * 0026's `agent_sessions.terminal` (CEL-137, null on every row it finds),
 * 0027's `projects.merge_after_approval` (CEL-143, 0 on every row it finds),
 * 0028's `session_agents.verdict` (CEL-160, null on every row it finds),
 * and 0029's `reviews.relayed_session_id` (CEL-169, null on every row it finds).
 */
/** Every table's rows, by table name (what `allRows` reads). */
interface TableDump {
  readonly [table: string]: unknown
}

const withoutLaterAdditions = (rows: TableDump): TableDump => {
  const { profile_fields: _profiles, session_runs: _runs, wake_settings: _wake, milestones: _milestones, ...rest } = rows
  return {
    ...rest,
    inbox_items: ((rows["inbox_items"] ?? []) as ReadonlyArray<Record<string, unknown>>).map(
      ({ read_via: _via, cause: _cause, reopened_from: _from, ...row }) => row,
    ),
    ...("tasks" in rows
      ? { tasks: (rows["tasks"] as ReadonlyArray<Record<string, unknown>>).map(({ last_holder_session_id: _holder, milestone_id: _milestone, ...row }) => row) }
      : {}),
    agent_sessions: ((rows["agent_sessions"] ?? []) as ReadonlyArray<Record<string, unknown>>).map(
      ({ permission_mode: _mode, agent_kind: _kind, transcript_path: _path, current_step: _step, current_step_at: _at, model: _m, effort: _e, orchestrating: _o, background_json: _bg, tests_json: _t, terminal: _term, ...row }) =>
        row,
    ),
    ...("session_agents" in rows
      ? {
        session_agents: (rows["session_agents"] as ReadonlyArray<Record<string, unknown>>).map(
          ({ transcript_path: _path, current_step: _step, current_step_at: _at, model: _m, effort: _e, orchestrating: _o, background_json: _bg, tests_json: _t, waiting_json: _w, verdict: _v, ...row }) => row,
        ),
      }
      : {}),
    ...("reviews" in rows
      ? { reviews: (rows["reviews"] as ReadonlyArray<Record<string, unknown>>).map(({ relayed_session_id: _relayed, ...row }) => row) }
      : {}),
    ...("projects" in rows
      ? { projects: (rows["projects"] as ReadonlyArray<Record<string, unknown>>).map(({ merge_after_approval: _merge, ...row }) => row) }
      : {}),
    ...Object.fromEntries((["comments", "events"] as const).flatMap((t) => t in rows ? [[
      t,
      (rows[t] as ReadonlyArray<Record<string, unknown>>).map(({ model: _m, effort: _e, ...row }) => row),
    ]] : [])),
    // 0032's source (CEL-232): events written before it have none. 0033's own events go, after undoing
    // their changes to the statuses below.
    ...("events" in rows
      ? {
        events: customColumnsEvents(rows).other.map(({ model: _m, effort: _e, source: _s, ...row }) => row),
      }
      : {}),
    // 0033 (CEL-234): `deleted_at`, and Needs input's `waiting` (now `started`) put back from its events.
    ...("statuses" in rows
      ? {
        statuses: (rows["statuses"] as ReadonlyArray<Record<string, unknown>>).map(({ deleted_at: _deleted, ...row }) => ({
          ...row,
          ...customColumnsEvents(rows).before.get(row["id"] as string),
        })),
      }
      : {}),
  }
}

/** 0033's events apart from the rest, and what each names as the status's fields before it. */
const customColumnsEvents = (rows: Record<string, unknown>) => {
  const events = (rows["events"] ?? []) as ReadonlyArray<Record<string, unknown>>
  const mine = (e: Record<string, unknown>) => e["command_id"] === "migration:0033_custom_columns"
  return {
    other: events.filter((e) => !mine(e)),
    before: new Map(events.filter(mine).map((e) => {
      const payload = JSON.parse(e["payload"] as string) as { id: string; before: Record<string, unknown> }
      return [payload.id, payload.before]
    })),
  }
}

// CEL-71: a packet whose task leaves In Review by a plain move closes as `withdrawn`. SQLite can't change
// the decision CHECK in place, so 0010 rebuilds `reviews` under the attachments that reference it, and
// puts back its indexes and the search triggers that went with the old table.
describe("migration 0010_review_withdrawn", () => {
  it.effect("lets a packet be withdrawn, and keeps every row, the evidence links and the search index as they were", () =>
    Effect.gen(function* () {
      yield* untilLabelGroup
      yield* realisticBoard
      const sql = yield* SqlClient.SqlClient
      yield* sql`INSERT INTO reviews (id, task_id, summary, steps, actor_id, session_id, created_at, decided_at, decision, decision_note) VALUES
        ('r2', 't10', 'Backups every day', '["Run cello backup"]', 'claude', 'sess', 6, 7, 'sent_back', 'The list is empty'),
        ('r3', 't11', 'Stages on cards', '[]', 'claude', NULL, 8, 9, 'approved', NULL),
        ('r4', 't11', 'An older packet', '["Step"]', 'claude', 'sess', 7, 8, 'superseded', NULL)`
      yield* sql`INSERT INTO attachments (id, task_id, review_id, kind, name, url, caption, actor_id, session_id, created_at)
        VALUES ('f2', 't10', 'r2', 'link', 'https://example.com', 'https://example.com', 'The page', 'claude', 'sess', 6)`
      const before = yield* allRows
      expect((before["search_entries"] as ReadonlyArray<{ kind: string }>).filter((e) => e.kind === "packet")).toHaveLength(3)
      const indexes = sql`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'reviews' ORDER BY name`
      const triggers = sql`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'reviews' ORDER BY name`
      const indexesBefore = yield* indexes
      const triggersBefore = yield* triggers
      expect(triggersBefore).toHaveLength(3)

      yield* throughReviewWithdrawn
      expect(yield* allRows).toEqual(before)
      expect(yield* indexes).toEqual(indexesBefore)
      expect(yield* triggers).toEqual(triggersBefore)
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([])
      expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])

      // Withdrawn is a decision now; anything else still isn't.
      yield* sql`UPDATE reviews SET decided_at = 10, decision = 'withdrawn' WHERE id = 'r1'`
      expect(yield* sql`SELECT decision FROM reviews WHERE id = 'r1'`).toEqual([{ decision: "withdrawn" }])
      expect((yield* Effect.exit(sql`UPDATE reviews SET decision = 'maybe' WHERE id = 'r2'`))._tag).toBe("Failure")
      // The search index still follows the table: a withdrawn packet stays findable, a new one is added.
      yield* sql`INSERT INTO reviews (id, task_id, summary, steps, actor_id, created_at) VALUES ('r5', 't12', 'Withdrawn packets', '[]', 'claude', 11)`
      expect(yield* sql`SELECT ref_id FROM search_entries WHERE kind = 'packet' ORDER BY ref_id`).toEqual(
        [{ ref_id: "r1" }, { ref_id: "r2" }, { ref_id: "r3" }, { ref_id: "r5" }],
      )
      expect(yield* sql`SELECT e.ref_id FROM search_words JOIN search_entries e ON e.id = search_words.rowid WHERE search_words MATCH 'withdrawn'`)
        .toEqual([{ ref_id: "r5" }])
      // Evidence still has to belong to a packet that exists.
      expect((yield* Effect.exit(sql`INSERT INTO attachments (id, task_id, review_id, kind, name, actor_id, created_at)
        VALUES ('f3', 't10', 'nope', 'file', 'x.txt', 'claude', 12)`))._tag).toBe("Failure")

      // The next start runs the migrations again: nothing changes.
      const migrated = yield* allRows
      yield* throughReviewWithdrawn
      expect(yield* allRows).toEqual(migrated)
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})

// CEL-55: subagents under a session. Additive only: a new table, and a nullable agent column on events,
// comments and tasks' "last changed". Every row keeps every value it had; old rows read as "the session
// itself" (null). Safe to run on a board with sessions, claims, comments and events.
describe("migration 0011_agents", () => {
  it.effect("adds the agents table and the agent columns, null on every row it finds, and changes nothing else", () =>
    Effect.gen(function* () {
      yield* throughReviewWithdrawn
      yield* realisticBoard
      const sql = yield* SqlClient.SqlClient
      const before = yield* everything

      yield* Migrations.run
      const strip = (rows: ReadonlyArray<Record<string, unknown>>, column: string) =>
        rows.map(({ [column]: value, ...rest }) => {
          expect(value).toBeNull()
          return rest
        })
      const after = yield* everything
      expect({
        ...after,
        // 0021's last holder (CEL-110): the board's claims were never events, so null too.
        tasks: strip(strip(strip(after.tasks, "updated_by_agent_id"), "last_holder_session_id"), "milestone_id"),
        // 0022's model and effort (CEL-119): nothing written before it has one.
        comments: strip(strip(strip(after.comments, "agent_id"), "model"), "effort"),
        events: strip(strip(strip(strip(after.events, "agent_id"), "model"), "effort"), "source"),
        // 0029's relayed session (CEL-169): approvals decided before it were all the human's own.
        reviews: strip(after.reviews, "relayed_session_id"),
      }).toEqual(before)
      expect(yield* sql`SELECT * FROM session_agents`).toEqual([])

      // One row per agent of a session; the same agent id under another session would be another agent.
      yield* sql`INSERT INTO session_agents (session_id, agent_id, agent_type, task_id, description, started_at, last_seen_at)
        VALUES ('sess', 'a13bfb89', 'cello-builder', 't1', 'CEL-1 build it', 10, 10)`
      const twice = yield* Effect.exit(sql`INSERT INTO session_agents (session_id, agent_id, started_at, last_seen_at) VALUES ('sess', 'a13bfb89', 11, 11)`)
      expect(twice._tag).toBe("Failure")

      // The next start runs the migrations again: nothing changes.
      const migrated = { ...(yield* everything), agents: yield* sql`SELECT * FROM session_agents` }
      yield* Migrations.run
      expect({ ...(yield* everything), agents: yield* sql`SELECT * FROM session_agents` }).toEqual(migrated)
      expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})

/** Up to 0011 (CEL-55): 0012 links attachments to comments, and has its own test. */
const throughAgents = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord(Object.fromEntries(Object.entries(Migrations.records).filter(([id]) => id < "0012"))),
  table: "migrations",
}).pipe(Effect.orDie)

// CEL-73: screenshots in comments. Additive only: a nullable comment column on attachments, null on every
// row there is (evidence, an ask's files, Lucas's answer screenshots), and an index. Nothing is rebuilt.
describe("migration 0012_comment_attachments", () => {
  it.effect("adds a comment column to attachments, null on every row it finds, and changes nothing else", () =>
    Effect.gen(function* () {
      yield* throughAgents
      yield* realisticBoard
      const sql = yield* SqlClient.SqlClient
      const before = yield* allRows

      yield* Migrations.run
      // The reactions table is 0013's (CEL-77), with its own test below.
      const { comment_reactions: _reactions, ...after } = withoutLaterAdditions(yield* allRows)
      const attachments = (after["attachments"] as ReadonlyArray<Record<string, unknown>>).map(({ comment_id, ...rest }) => {
        expect(comment_id).toBeNull()
        return rest
      })
      expect({ ...after, attachments }).toEqual(before)
      expect(yield* sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'attachments_comment'`).toEqual([{ name: "attachments_comment" }])

      // A screenshot belongs to a comment that exists.
      yield* sql`INSERT INTO attachments (id, task_id, comment_id, kind, name, path, mime, bytes, actor_id, created_at)
        VALUES ('f9', 't7', 'c1', 'image', 'shot.png', 't7/f9.png', 'image/png', 3, 'human', 9)`
      expect((yield* Effect.exit(sql`INSERT INTO attachments (id, task_id, comment_id, kind, name, actor_id, created_at)
        VALUES ('f10', 't7', 'nope', 'image', 'x.png', 'human', 10)`))._tag).toBe("Failure")

      // The next start runs the migrations again: nothing changes.
      const migrated = yield* allRows
      yield* Migrations.run
      expect(yield* allRows).toEqual(migrated)
      expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})

/** Every migration before 0013 (CEL-77), CEL-73's 0012 included. */
const beforeReactions = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord(Object.fromEntries(Object.entries(Migrations.records).filter(([id]) => id < "0013"))),
  table: "migrations",
}).pipe(Effect.orDie)

// CEL-77: emoji reactions on comments. Additive: one new table, nothing rebuilt, every row as it was.
describe("migration 0013_reactions", () => {
  it.effect("adds the reactions table, changes nothing else, and keeps one reaction per party and emoji", () =>
    Effect.gen(function* () {
      yield* beforeReactions
      yield* realisticBoard
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE comments SET actor_id = 'claude', session_id = 'sess' WHERE id = 'c2'`
      const before = yield* allRows

      yield* Migrations.run
      const { comment_reactions: added, ...after } = withoutLaterAdditions(yield* allRows)
      expect(added).toEqual([])
      expect(after).toEqual(before)

      const react = (id: string, emoji: string, actor: string, session: string | null) =>
        Effect.exit(sql`INSERT INTO comment_reactions (id, comment_id, task_id, emoji, actor_id, session_id, created_at)
          VALUES (${id}, 'c2', 't7', ${emoji}, ${actor}, ${session}, 10)`)
      expect((yield* react("x1", "👍", "human", null))._tag).toBe("Success")
      expect((yield* react("x2", "👍", "claude", "sess"))._tag).toBe("Success")
      expect((yield* react("x3", "🎉", "human", null))._tag).toBe("Success")
      // The same party and emoji twice is refused, the human (no session) included.
      expect((yield* react("x4", "👍", "human", null))._tag).toBe("Failure")
      expect((yield* react("x5", "👍", "claude", "sess"))._tag).toBe("Failure")
      // A reaction on a comment that doesn't exist.
      expect((yield* Effect.exit(sql`INSERT INTO comment_reactions (id, comment_id, task_id, emoji, actor_id, created_at)
        VALUES ('x6', 'nope', 't7', '👍', 'human', 10)`))._tag).toBe("Failure")

      // The next start runs the migrations again: nothing changes.
      const migrated = yield* allRows
      yield* Migrations.run
      expect(yield* allRows).toEqual(migrated)
      expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})

/** Every migration before 0014 (CEL-76). */
const beforeReadVia = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord(Object.fromEntries(Object.entries(Migrations.records).filter(([id]) => id < "0014"))),
  table: "migrations",
}).pipe(Effect.orDie)

// CEL-76: comment receipts. Additive: a nullable column on inbox_items saying how the session took each
// item (its hook, `cello inbox` or `cello inbox --wait`), null on every row there is. Nothing rebuilt.
describe("migration 0014_inbox_read_via", () => {
  it.effect("adds read_via to inbox_items, null on every row it finds, and changes nothing else", () =>
    Effect.gen(function* () {
      yield* beforeReadVia
      yield* realisticBoard
      const sql = yield* SqlClient.SqlClient
      const before = yield* allRows
      expect((before["inbox_items"] as ReadonlyArray<unknown>).length).toBeGreaterThan(0)

      yield* Migrations.run
      const after = yield* allRows
      for (const row of after["inbox_items"] as ReadonlyArray<Record<string, unknown>>) expect(row["read_via"]).toBeNull()
      expect(withoutLaterAdditions(after)).toEqual(before)

      // Only the three ways a session takes an item.
      expect((yield* Effect.exit(sql`UPDATE inbox_items SET read_via = 'hook' WHERE rowid = (SELECT MIN(rowid) FROM inbox_items)`))._tag)
        .toBe("Success")
      expect((yield* Effect.exit(sql`UPDATE inbox_items SET read_via = 'carrier pigeon'`))._tag).toBe("Failure")

      const migrated = yield* allRows
      yield* Migrations.run
      expect(yield* allRows).toEqual(migrated)
      expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})

// CEL-149: an older Cello (a download behind the board's own build) must not open a database a newer one
// already migrated. It refuses before it migrates or writes anything, and says which build to get.
describe("a database a newer Cello migrated", () => {
  it.effect("is refused with BoardTooNew, naming the migration it doesn't know and this build's version, and nothing is written", () =>
    Effect.gen(function* () {
      yield* Migrations.run
      const sql = yield* SqlClient.SqlClient
      const known = yield* Migrations.migrations
      const [newestId, newestName] = known.at(-1)!
      const future = newestId + 1
      yield* sql`INSERT INTO migrations (migration_id, name) VALUES (${future}, 'from_a_newer_cello')`
      const before = yield* sql`SELECT migration_id, name FROM migrations ORDER BY migration_id`

      const error = yield* Effect.flip(Migrations.run)
      expect(error).toMatchObject({
        _tag: "BoardTooNew",
        newest: `${String(future).padStart(4, "0")}_from_a_newer_cello`,
        known: `${String(newestId).padStart(4, "0")}_${newestName}`,
        version: APP_VERSION,
        dataDir: null,
      })
      expect(error.message).toBe(
        `This board was opened by a newer Cello (migration ${String(future).padStart(4, "0")}_from_a_newer_cello); ` +
          `this cello is v${APP_VERSION}. Update Cello, or use another board. Nothing was changed.`,
      )
      expect(yield* sql`SELECT migration_id, name FROM migrations ORDER BY migration_id`).toEqual(before)
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))

  it.effect("an older database, or a new one, migrates as before", () =>
    Effect.gen(function* () {
      yield* beforeReadVia
      yield* Migrations.run
      yield* Migrations.run
      const sql = yield* SqlClient.SqlClient
      const known = yield* Migrations.migrations
      expect((yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM migrations`)[0]!.n).toBe(known.length)
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})

// CEL-215: migration 0031 only queues what needs links (a trigger does the same for every later change); the
// start that runs it, and every start after one that was cut short, derives them.
describe("links queued before a start", () => {
  /** A migrated board with two tasks, the first naming the second, whose links have not been derived yet. */
  const queuedBoard = Effect.gen(function* () {
    yield* Migrations.run
    const sql = yield* SqlClient.SqlClient
    yield* sql`INSERT INTO actors (id, kind, name, color, created_at) VALUES ('human', 'human', 'Lucas', '#3B82F6', 1)`
    yield* sql`INSERT INTO workspaces (id, name, slug, position, created_at, updated_at) VALUES ('w', 'Personal', 'personal', 'a0', 1, 1)`
    yield* sql`INSERT INTO statuses (id, workspace_id, name, category, position, color, created_at, updated_at) VALUES ('s', 'w', 'Todo', 'unstarted', 'a1', '#999999', 1, 1)`
    yield* sql`INSERT INTO projects (id, workspace_id, name, key, color, created_at, updated_at) VALUES ('p', 'w', 'Cello', 'CEL', '#5E6AD2', 1, 1)`
    yield* sql`INSERT INTO tasks (id, project_id, number, title, description, status_id, position, created_by_actor_id, created_at, updated_at)
      VALUES ('t1', 'p', 1, 'One', 'After CEL-2', 's', 'a0', 'human', 1, 1), ('t2', 'p', 2, 'Two', '', 's', 'a1', 'human', 1, 1)`
    return sql
  })

  it.effect("the next start builds them and empties the queue, and a start with nothing queued changes nothing", () =>
    Effect.gen(function* () {
      const sql = yield* queuedBoard
      expect(yield* sql`SELECT type, id FROM links_pending ORDER BY id`).toEqual([{ type: "task", id: "t1" }, { type: "task", id: "t2" }])
      expect(yield* sql`SELECT id FROM links`).toEqual([])

      yield* Migrations.run
      expect(yield* sql`SELECT kind, from_type, from_id, to_type, to_id FROM links`).toEqual([
        { kind: "mention", from_type: "task", from_id: "t1", to_type: "task", to_id: "t2" },
      ])
      expect(yield* sql`SELECT id FROM links_pending`).toEqual([])

      const before = yield* sql`SELECT * FROM links`
      yield* Migrations.run
      expect(yield* sql`SELECT * FROM links`).toEqual(before)
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))

  it.effect("a database a newer Cello migrated is refused before anything is derived", () =>
    Effect.gen(function* () {
      const sql = yield* queuedBoard
      const known = yield* Migrations.migrations
      yield* sql`INSERT INTO migrations (migration_id, name) VALUES (${known.at(-1)![0] + 1}, 'from_a_newer_cello')`

      expect(yield* Effect.flip(Migrations.run)).toMatchObject({ _tag: "BoardTooNew" })
      expect(yield* sql`SELECT id FROM links`).toEqual([])
      expect(yield* sql`SELECT id FROM links_pending ORDER BY id`).toEqual([{ id: "t1" }, { id: "t2" }])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})
