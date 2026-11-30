// Custom board columns (CEL-234): columns can be added and deleted, so `statuses` changes shape. Decisions
// in docs/internals/custom-columns.md.
//
// - A deleted column stays as a row with `deleted_at` set: history names it, and tasks.status_id points at
//   it until its tasks move. Its name can be used again, so names are unique per workspace among live
//   columns only, ignoring case and outer spaces: a partial unique index replaces `UNIQUE (workspace_id, name)`.
// - The `waiting` category (Needs input) goes away: such a column becomes `started` (Active). Nothing moves.
// - SQLite can't drop a UNIQUE or change a CHECK in place, so the table is rebuilt under the tasks that
//   reference it, the way 0006 did: its rows are copied out, the table is dropped and made again, and the
//   rows go back with every column as it was but the category. All migrations run in one transaction,
//   where foreign keys can't be switched off, so they're deferred to the commit: if any task were left
//   without its status, the commit would fail and nothing would change. The row count is checked too.
// - The old UNIQUE compared names exactly, so "Needs input" and "needs input" could both live in a
//   workspace. Before the new index, the later of such names (by creation, then board order) is renamed
//   "<name> 2", "<name> 3"…, skipping any name already taken.
// - Each column whose category or name changed gets a `status.updated` event as the human, with
//   before/after, so a board left open shows the change. Its command id marks it as a migration's
//   (EventStore.recent leaves those out). As in 0024, updated_at stays: the migration isn't anyone's edit.
//   A board with no waiting column and no clash gets no events.
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import { MIGRATION_COMMAND_PREFIX } from "../../events/EventStore.ts"

const COMMAND_ID = `${MIGRATION_COMMAND_PREFIX}0033_custom_columns`

const COLUMNS = "id, workspace_id, name, category, position, color, hidden, created_at, updated_at"

interface Row {
  readonly id: string
  readonly workspace_id: string
  readonly name: string
  readonly category: string
  /** The name as the new index compares it: SQLite's own lower(trim()), so the two never disagree. */
  readonly name_key: string
}

interface Change {
  readonly row: Row
  readonly before: { name?: string; category?: string }
  readonly after: { name?: string; category?: string }
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const now = yield* Clock.currentTimeMillis

  // Workspaces in sidebar order, then each one's columns oldest first (board order breaks a tie): the
  // first of a clashing name keeps it.
  const rows = yield* sql<Row>`
    SELECT s.id, s.workspace_id, s.name, s.category, lower(trim(s.name)) AS name_key
    FROM statuses s LEFT JOIN workspaces w ON w.id = s.workspace_id
    ORDER BY w.position, w.id, s.created_at, s.position, s.id`
  const keyOf = (name: string) =>
    sql<{ key: string }>`SELECT lower(trim(${name})) AS key`.pipe(Effect.map((r) => r[0]!.key))

  const changes: Array<Change> = []
  for (const workspaceId of [...new Set(rows.map((r) => r.workspace_id))]) {
    const inWorkspace = rows.filter((r) => r.workspace_id === workspaceId)
    /** Every name in the workspace, so a new " 2" name never lands on one a later column already has. */
    const taken = new Set(inWorkspace.map((r) => r.name_key))
    const kept = new Set<string>()
    for (const row of inWorkspace) {
      const before: Change["before"] = {}
      const after: Change["after"] = {}
      if (kept.has(row.name_key)) {
        let n = 2
        let name = `${row.name.trim()} ${n}`
        while (taken.has(yield* keyOf(name))) name = `${row.name.trim()} ${++n}`
        taken.add(yield* keyOf(name))
        before.name = row.name
        after.name = name
      } else {
        kept.add(row.name_key)
      }
      if (row.category === "waiting") {
        before.category = "waiting"
        after.category = "started"
      }
      if (Object.keys(after).length > 0) changes.push({ row, before, after })
    }
  }

  yield* sql`PRAGMA defer_foreign_keys = ON`
  yield* sql.unsafe(`CREATE TABLE statuses_before_custom_columns AS SELECT ${COLUMNS} FROM statuses`)
  yield* sql`DROP TABLE statuses`
  yield* sql`CREATE TABLE statuses (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('backlog', 'unstarted', 'started', 'completed', 'canceled')),
    position TEXT NOT NULL,
    color TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  )`
  yield* sql.unsafe(`INSERT INTO statuses (${COLUMNS})
    SELECT id, workspace_id, name, CASE category WHEN 'waiting' THEN 'started' ELSE category END,
           position, color, hidden, created_at, updated_at
    FROM statuses_before_custom_columns`)
  const [copied] = yield* sql<{ before: number; after: number }>`
    SELECT (SELECT COUNT(*) FROM statuses_before_custom_columns) AS before, (SELECT COUNT(*) FROM statuses) AS after`
  if (copied!.before !== copied!.after) return yield* Effect.die(new Error(`statuses: copied ${copied!.after} of ${copied!.before} rows`))
  yield* sql`DROP TABLE statuses_before_custom_columns`

  for (const { row, after } of changes) {
    if (after.name !== undefined) yield* sql`UPDATE statuses SET name = ${after.name} WHERE id = ${row.id}`
  }
  yield* sql`CREATE UNIQUE INDEX statuses_workspace_live_name ON statuses (workspace_id, lower(trim(name))) WHERE deleted_at IS NULL`
  // The old UNIQUE's index also served every "this workspace's columns" read (the snapshot, `cello context`);
  // the partial index above can't, since those reads include deleted columns.
  yield* sql`CREATE INDEX statuses_workspace ON statuses (workspace_id, position)`

  if (changes.length === 0) return
  const [actor] = yield* sql<{ id: string }>`SELECT id FROM actors ORDER BY kind = 'human' DESC, created_at LIMIT 1`
  if (actor === undefined) return
  for (const { row, before, after } of changes) {
    yield* sql`INSERT INTO events (ts, type, entity_type, entity_id, workspace_id, project_id, command_id, actor_id, source,
                                   schema_version, payload, created_at)
      VALUES (${now}, 'status.updated', 'status', ${row.id}, ${row.workspace_id}, NULL, ${COMMAND_ID}, ${actor.id}, NULL,
              1, ${JSON.stringify({ id: row.id, before, after })}, ${now})`
  }
})
