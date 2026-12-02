// Migration 0033_custom_columns (CEL-234) on a board shaped like the live one: Personal has the default
// columns plus a Needs input (`waiting`) column; Work has its own Needs input next to a "needs input" made
// later and a waiting "NEEDS INPUT" made last (the old UNIQUE compared names exactly, so all three could live), and "Shipped", a later " shipped" and
// an older "Shipped 2" (the rename must skip a name already taken). Tasks sit in every column, some
// archived. The table is rebuilt with `deleted_at` and a unique index on live names ignoring case.
import * as SqliteMigrator from "@effect/sql-sqlite-bun/SqliteMigrator"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import * as EventStore from "../../events/EventStore.ts"
import * as Migrations from "../Migrations.ts"
import * as Sqlite from "../Sqlite.ts"

const beforeCustomColumns = SqliteMigrator.run({
  loader: SqliteMigrator.fromRecord(Object.fromEntries(Object.entries(Migrations.records).filter(([id]) => id < "0033_custom_columns"))),
  table: "migrations",
}).pipe(Effect.orDie)

/** id, workspace, name, category, position, hidden, created_at */
type StatusSeed = readonly [string, string, string, string, string, number, number]

const PERSONAL: ReadonlyArray<StatusSeed> = [
  ["p-backlog", "personal", "Backlog", "backlog", "a0", 1, 1],
  ["p-todo", "personal", "Todo", "unstarted", "a1", 0, 1],
  ["p-doing", "personal", "In Progress", "started", "a2", 0, 1],
  ["p-input", "personal", "Needs input", "waiting", "a3", 0, 3],
  ["p-review", "personal", "In Review", "started", "a4", 0, 1],
  ["p-done", "personal", "Done", "completed", "a5", 0, 1],
  ["p-canceled", "personal", "Canceled", "canceled", "a6", 1, 1],
]

const WORK: ReadonlyArray<StatusSeed> = [
  ["w-todo", "work", "Up next", "unstarted", "a0", 0, 2],
  ["w-input", "work", "Needs input", "waiting", "a1", 0, 5],
  ["w-input2", "work", "needs input", "started", "a2", 0, 6],
  // A third of the name, and waiting too: one event carries both changes.
  ["w-input3", "work", "NEEDS INPUT", "waiting", "a2V", 0, 8],
  ["w-shipped2", "work", "Shipped 2", "completed", "a3", 1, 1],
  ["w-shipped", "work", "Shipped", "completed", "a4", 0, 2],
  ["w-shipped-late", "work", " shipped", "completed", "a5", 0, 7],
]

const insertStatuses = (rows: ReadonlyArray<StatusSeed>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    for (const [id, ws, name, category, position, hidden, createdAt] of rows) {
      yield* sql`INSERT INTO statuses (id, workspace_id, name, category, position, color, hidden, created_at, updated_at)
        VALUES (${id}, ${ws}, ${name}, ${category}, ${position}, '#999999', ${hidden}, ${createdAt}, ${createdAt + 10})`
    }
  })

const people = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  // The agent is older than the human: the events still go to the human.
  yield* sql`INSERT INTO actors (id, kind, name, color, created_at) VALUES ('claude', 'agent', 'Claude Code', '#F97316', 1), ('h', 'human', 'Lucas', '#3B82F6', 2)`
  yield* sql`INSERT INTO workspaces (id, name, slug, position, created_at, updated_at) VALUES
    ('personal', 'Personal', 'personal', 'a0', 1, 1), ('work', 'Work', 'work', 'a1', 1, 1)`
  yield* sql`INSERT INTO projects (id, workspace_id, name, key, color, created_at, updated_at) VALUES
    ('cel', 'personal', 'Cello', 'CEL', '#5E6AD2', 1, 1), ('wrk', 'work', 'Work', 'WRK', '#5E6AD2', 1, 1)`
})

const board = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* people
  yield* insertStatuses([...PERSONAL, ...WORK])
  let n = 0
  for (const [statusId, ws] of [...PERSONAL, ...WORK]) {
    for (let i = 0; i < 2; i++) {
      n++
      yield* sql`INSERT INTO tasks (id, project_id, number, title, status_id, position, created_by_actor_id, version, created_at, updated_at, archived_at)
        VALUES (${`t${n}`}, ${ws === "personal" ? "cel" : "wrk"}, ${n}, ${`Task ${n}`}, ${statusId}, ${`a${i}`}, 'h', ${n}, ${n}, ${n}, ${i === 1 ? 50 : null})`
    }
  }
  yield* sql`INSERT INTO events (ts, type, entity_type, entity_id, workspace_id, project_id, command_id, actor_id, schema_version, payload, created_at)
    VALUES (5, 'task.moved', 'task', 't1', 'personal', 'cel', 'cmd1', 'h', 1, '{}', 5)`
})

interface StatusRow {
  id: string
  workspace_id: string
  name: string
  category: string
  position: string
  color: string
  hidden: number
  created_at: number
  updated_at: number
  deleted_at?: number | null
}

const statuses = (sql: SqlClient.SqlClient) => sql<StatusRow>`SELECT * FROM statuses ORDER BY id`

describe("migration 0033_custom_columns", () => {
  it.effect("makes waiting columns Active, renames names that clash by case, notes each change in history, and keeps every row", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* beforeCustomColumns
      yield* board
      const before = yield* statuses(sql)
      const tasks = yield* sql`SELECT * FROM tasks ORDER BY id`
      const [{ seq: lastSeq }] = (yield* sql<{ seq: number }>`SELECT MAX(seq) AS seq FROM events`) as [{ seq: number }]

      yield* Migrations.run

      const after = yield* statuses(sql)
      // Same rows, same order; nobody is deleted.
      expect(after.map((s) => s.id)).toEqual(before.map((s) => s.id))
      expect(after.every((s) => s.deleted_at === null)).toBe(true)
      // What changed: two waiting columns became started, two clashing names got a number.
      const changed = Object.fromEntries(
        after.flatMap((s, i) => {
          const was = before[i]!
          return s.name === was.name && s.category === was.category ? [] : [[s.id, `${s.name} | ${s.category}`]]
        }),
      )
      expect(changed).toEqual({
        "p-input": "Needs input | started",
        "w-input": "Needs input | started",
        "w-input2": "needs input 2 | started",
        "w-input3": "NEEDS INPUT 3 | started",
        "w-shipped-late": "shipped 3 | completed",
      })
      // Everything else about every row is as it was, updated_at too: the migration isn't anyone's edit.
      expect(after.map(({ deleted_at: _d, name: _n, category: _c, ...s }) => s)).toEqual(before.map(({ name: _n, category: _c, ...s }) => s))
      expect(yield* sql`SELECT * FROM tasks ORDER BY id`).toEqual(tasks)

      // One status.updated per changed column, as the human, with only the fields that changed, marked as a migration's.
      const events = yield* sql<{ ts: number; type: string; entity_type: string; entity_id: string; workspace_id: string; project_id: string | null; command_id: string; actor_id: string; source: string | null; payload: string }>`
        SELECT ts, type, entity_type, entity_id, workspace_id, project_id, command_id, actor_id, source, payload FROM events WHERE seq > ${lastSeq} ORDER BY seq`
      const now = events[0]!.ts
      const common = { ts: now, type: "status.updated", entity_type: "status", project_id: null, command_id: "migration:0033_custom_columns", actor_id: "h", source: null }
      expect(events.map((e) => ({ ...e, payload: JSON.parse(e.payload) }))).toEqual([
        { ...common, entity_id: "p-input", workspace_id: "personal", payload: { id: "p-input", before: { category: "waiting" }, after: { category: "started" } } },
        { ...common, entity_id: "w-input", workspace_id: "work", payload: { id: "w-input", before: { category: "waiting" }, after: { category: "started" } } },
        { ...common, entity_id: "w-input2", workspace_id: "work", payload: { id: "w-input2", before: { name: "needs input" }, after: { name: "needs input 2" } } },
        { ...common, entity_id: "w-shipped-late", workspace_id: "work", payload: { id: "w-shipped-late", before: { name: " shipped" }, after: { name: "shipped 3" } } },
        { ...common, entity_id: "w-input3", workspace_id: "work", payload: { id: "w-input3", before: { name: "NEEDS INPUT", category: "waiting" }, after: { name: "NEEDS INPUT 3", category: "started" } } },
      ])
      // They decode as the contract reads them; the old `waiting` reads as `other`.
      const store = yield* EventStore.EventStore
      expect(yield* store.history("p-input")).toMatchObject([
        { type: "status.updated", id: "p-input", before: { category: "other" }, after: { category: "started" }, actorId: "h", source: null, projectId: null },
      ])
      expect(yield* store.history("w-input2")).toMatchObject([{ type: "status.updated", before: { name: "needs input" }, after: { name: "needs input 2" } }])
      expect(yield* store.history("p-todo")).toEqual([])

      // The database is whole, and foreign keys still hold on the rebuilt table.
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([])
      expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])
      expect((yield* sql<{ name: string }>`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'statuses' ORDER BY name`).map((i) => i.name))
        .toEqual(["sqlite_autoindex_statuses_1", "statuses_workspace", "statuses_workspace_live_name"])
      const orphan = yield* Effect.exit(sql`INSERT INTO tasks (id, project_id, number, title, status_id, position, created_by_actor_id, created_at, updated_at)
        VALUES ('tx', 'cel', 99, 'Orphan', 'no-such-status', 'a0', 'h', 1, 1)`)
      expect(orphan._tag).toBe("Failure")

      // The next start runs the migrations again: nothing changes.
      const migrated = { statuses: yield* statuses(sql), events: yield* sql`SELECT * FROM events ORDER BY seq` }
      yield* Migrations.run
      expect({ statuses: yield* statuses(sql), events: yield* sql`SELECT * FROM events ORDER BY seq` }).toEqual(migrated)
    }).pipe(Effect.provide(EventStore.layer.pipe(Layer.provideMerge(Sqlite.layer(":memory:"))))))

  it.effect("live names are unique per workspace ignoring case and outer spaces; a deleted column's name can be used again; waiting is refused", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* beforeCustomColumns
      yield* board
      yield* Migrations.run

      const insert = (id: string, ws: string, name: string, category = "started", deletedAt: number | null = null) =>
        Effect.exit(sql`INSERT INTO statuses (id, workspace_id, name, category, position, color, created_at, updated_at, deleted_at)
          VALUES (${id}, ${ws}, ${name}, ${category}, 'z0', '#999999', 1, 1, ${deletedAt})`)

      for (const clash of ["Todo", "TODO", " todo ", "todo"]) expect((yield* insert(`x-${clash}`, "personal", clash))._tag).toBe("Failure")
      // Another workspace may have the name.
      expect((yield* insert("w-todo-name", "work", "Todo"))._tag).toBe("Success")
      // Delete Todo: its name is free, and two deleted columns may share one.
      yield* sql`UPDATE statuses SET deleted_at = 99 WHERE id = 'p-todo'`
      expect((yield* insert("p-todo-again", "personal", "todo"))._tag).toBe("Success")
      expect((yield* insert("p-todo-old", "personal", "Todo", "unstarted", 98))._tag).toBe("Success")
      // Bringing back a deleted column whose name is live again is refused.
      expect((yield* Effect.exit(sql`UPDATE statuses SET deleted_at = NULL WHERE id = 'p-todo'`))._tag).toBe("Failure")
      // The five kinds are the only ones stored.
      expect((yield* insert("x-waiting", "personal", "Waiting", "waiting"))._tag).toBe("Failure")
      expect((yield* insert("x-other", "personal", "Other", "other"))._tag).toBe("Failure")
      for (const kind of ["backlog", "unstarted", "started", "completed", "canceled"]) {
        expect((yield* insert(`k-${kind}`, "personal", `Kind ${kind}`, kind))._tag).toBe("Success")
      }
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))

  it.effect("a board that never had a waiting column or a clashing name gets the new table and no events", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* beforeCustomColumns
      yield* people
      yield* insertStatuses(PERSONAL.filter(([id]) => id !== "p-input"))
      const before = yield* statuses(sql)

      yield* Migrations.run

      expect(yield* statuses(sql)).toEqual(before.map((s) => ({ ...s, deleted_at: null })))
      expect(yield* sql`SELECT * FROM events`).toEqual([])
      expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})
