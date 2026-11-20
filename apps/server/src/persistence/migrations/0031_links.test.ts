// Migration 0031_links on a board that already has data: it adds the links tables and the triggers that
// queue changed rows, queues every existing task, comment, packet, question and page once, and changes no
// existing row. The links themselves are built by `LinkIndex.flushPending` (they need JS: task keys in
// text), which runs at the next start. Run on a copy of a database file, the way a migration is checked
// before it reaches the live board.
import * as fs from "node:fs"
import * as path from "node:path"
import * as SqliteMigrator from "@effect/sql-sqlite-bun/SqliteMigrator"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as LinkIndex from "../../links/LinkIndex.ts"
import { tempDataDir } from "../../testing/tempDir.ts"
import * as Migrations from "../Migrations.ts"
import * as Sqlite from "../Sqlite.ts"

const upTo = (keep: (id: string) => boolean) =>
  SqliteMigrator.run({
    loader: SqliteMigrator.fromRecord(Object.fromEntries(Object.entries(Migrations.records).filter(([id]) => keep(id)))),
    table: "migrations",
  }).pipe(Effect.orDie)

/** Every migration before this one, whatever lands before it. */
const beforeLinks = upTo((id) => id < "0031_links")
/** Up to this one: later migrations change tables on purpose and have their own tests. */
const throughLinks = upTo((id) => id <= "0031_links")

/**
 * A board the size of a few weeks' use: two workspaces, three projects, 120 tasks (some archived, some
 * subtasks) with task keys in their titles and descriptions, 300 comments (some deleted), packets in every
 * state (one whose steps aren't JSON) with link attachments, questions in every state (a key sits right after
 * a newline in an option's `because`), and pages (one archived) linked to tasks.
 */
const realisticBoard = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`INSERT INTO actors (id, kind, name, color, created_at) VALUES ('human', 'human', 'Lucas', '#3B82F6', 1), ('claude', 'agent', 'Claude Code', '#F97316', 2)`
  yield* sql`INSERT INTO workspaces (id, name, slug, position, created_at, updated_at) VALUES ('personal', 'Personal', 'personal', 'a0', 1, 1), ('work', 'Work', 'work', 'a1', 1, 1)`
  yield* sql`INSERT INTO statuses (id, workspace_id, name, category, position, color, created_at, updated_at) VALUES
    ('todo', 'personal', 'Todo', 'unstarted', 'a1', '#999999', 1, 1), ('done', 'personal', 'Done', 'completed', 'a2', '#999999', 1, 1),
    ('w-todo', 'work', 'Todo', 'unstarted', 'a1', '#999999', 1, 1)`
  yield* sql`INSERT INTO projects (id, workspace_id, name, key, color, created_at, updated_at, archived_at) VALUES
    ('cel', 'personal', 'Cello', 'CEL', '#5E6AD2', 1, 1, NULL), ('thai', 'personal', 'Thai Lookup', 'THAI', '#5E6AD2', 1, 1, NULL),
    ('old', 'work', 'Old', 'OLD', '#5E6AD2', 1, 1, 5)`
  // t1 is CEL-1, t2 THAI-1, t3 OLD-1, t4 CEL-2 ...: each project has 40 tasks numbered from 1.
  const projects = [["cel", "todo"], ["thai", "done"], ["old", "w-todo"]] as const
  const keyNumber = (n: number) => Math.floor((n - 1) / 3) + 1
  for (let n = 1; n <= 120; n++) {
    const [project, status] = projects[(n - 1) % 3]!
    const parent = n > 3 && n % 4 === 0 ? `t${n - 3}` : null
    yield* sql`INSERT INTO tasks (id, project_id, number, title, description, status_id, position, parent_id, created_by_actor_id, created_at, updated_at, archived_at)
      VALUES (${`t${n}`}, ${project}, ${keyNumber(n)}, ${n % 10 === 0 ? `Task ${n}, after CEL-${n - 1}` : `Task ${n}`},
              ${`## Why\n\nStep ${n}. Mentions CEL-${(n % 40) + 1} and THAI-2.`},
              ${status}, 'a0', ${parent}, 'human', ${n}, ${n}, ${n % 25 === 0 ? 1000 : null})`
  }
  for (let n = 1; n <= 300; n++) {
    yield* sql`INSERT INTO comments (id, task_id, body, actor_id, created_at, updated_at, deleted_at)
      VALUES (${`c${n}`}, ${`t${(n % 120) + 1}`}, ${`Re-recorded the videos; see CEL-${(n % 30) + 1}.`},
              ${n % 2 ? "human" : "claude"}, ${n}, ${n}, ${n % 50 === 0 ? 2000 : null})`
  }
  yield* sql`INSERT INTO reviews (id, task_id, summary, steps, actor_id, created_at, decided_at, decision, decision_note) VALUES
    ('r-open', 't1', 'Search everything', '["Press ⌘K", "Type evidence, see CEL-7"]', 'claude', 10, NULL, NULL, NULL),
    ('r-approved', 't2', 'Backups every day', '[]', 'claude', 11, 12, 'approved', NULL),
    ('r-sent', 't4', 'Stages on cards', '["Open the board"]', 'claude', 13, 14, 'sent_back', 'The stage chip is too loud'),
    ('r-old', 't7', 'An older packet', '["Step"]', 'claude', 15, 16, 'superseded', NULL),
    ('r-gone', 't8', 'A withdrawn packet', '[]', 'claude', 17, 18, 'withdrawn', NULL),
    ('r-bad', 't10', 'Broken steps', 'not json', 'claude', 19, NULL, NULL, NULL)`
  yield* sql`INSERT INTO attachments (id, task_id, review_id, kind, name, url, actor_id, created_at) VALUES
    ('l1', 't1', 'r-open', 'link', 'https://github.com/lnmunhoz/cello/pull/9', 'https://github.com/lnmunhoz/cello/pull/9', 'claude', 10),
    ('l2', 't2', 'r-approved', 'link', 'https://example.com/a', 'https://example.com/a', 'claude', 11)`
  yield* sql`INSERT INTO attachments (id, task_id, review_id, kind, name, path, mime, bytes, actor_id, created_at)
    VALUES ('img1', 't1', 'r-open', 'image', 'shot.png', 't1/shot.png', 'image/png', 10, 'claude', 10)`
  const questions = JSON.stringify([{ id: "q1", kind: "choice", prompt: "Which?", options: [{ label: "A", because: "Fast.\nCEL-5 needs it" }] }])
  yield* sql`INSERT INTO asks (id, task_id, actor_id, title, intro, questions, state, created_at, answers, note) VALUES
    ('a-open', 't1', 'claude', 'Approve the plan', 'See CEL-3', ${questions}, 'open', 20, NULL, NULL),
    ('a-done', 't2', 'claude', 'Pick one', '', ${questions}, 'answered', 21, '{"q1":"A"}', 'Thanks, THAI-4 too'),
    ('a-gone', 't3', 'claude', 'Withdrawn', '', ${questions}, 'withdrawn', 22, NULL, NULL),
    ('a-old', 't5', 'claude', 'Superseded', '', ${questions}, 'superseded', 23, NULL, NULL)`
  yield* sql`INSERT INTO documents (id, workspace_id, project_id, kind, slug, title, summary, body, created_by_actor_id, updated_by_actor_id, created_at, updated_at, archived_at) VALUES
    ('d-scope', 'personal', 'cel', 'spec', 'search-scope', 'Search scope', 'The bar and the index', '# Search scope\n\nSee CEL-11.', 'claude', 'claude', 30, 30, NULL),
    ('d-page', 'personal', 'thai', 'page', 'pricing', 'Baht prices', 'Checkout in baht', '# Baht prices', 'claude', 'claude', 31, 31, NULL),
    ('d-gone', 'personal', 'cel', 'doc', 'old-notes', 'Old notes', '', '# Old notes about CEL-2', 'human', 'human', 32, 32, 40)`
  yield* sql`INSERT INTO document_tasks (document_id, task_id, created_at) VALUES ('d-scope', 't1', 30), ('d-scope', 't2', 30), ('d-page', 't3', 31), ('d-gone', 't1', 32)`
})

/**
 * Every table but the migrations bookkeeping and the new link tables: what the migration must leave alone. The
 * search index's own storage tables have no rowid; its entries (`search_entries`) are compared like the rest.
 */
const boardRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const tables = yield* sql<{ name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'migrations' AND name NOT LIKE 'links%' AND name NOT LIKE 'sqlite_%'
      AND name NOT LIKE 'search_words%' AND name NOT LIKE 'search_stems%' ORDER BY name`
  const rows: Record<string, unknown> = {}
  for (const { name } of tables) rows[name] = yield* sql.unsafe(`SELECT * FROM "${name}" ORDER BY rowid`)
  return rows
})

const pending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ type: string; id: string }>`SELECT type, id FROM links_pending ORDER BY type, id`
  return rows.map((r) => `${r.type}:${r.id}`)
})

const clearPending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DELETE FROM links_pending`
})

const links = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<{ kind: string; from_type: string; from_id: string; from_task_id: string | null; to_type: string; to_id: string; project_id: string }>`
    SELECT kind, from_type, from_id, from_task_id, to_type, to_id, project_id FROM links ORDER BY kind, from_type, from_id, to_type, to_id`
})

describe("migration 0031_links", () => {
  it.effect("queues every row of a copy of a busy board once, changes no existing row, and is a no-op the next start", () =>
    Effect.gen(function* () {
      const dir = yield* tempDataDir
      const original = path.join(dir, "cello.db")
      const before = yield* Effect.gen(function* () {
        yield* beforeLinks
        yield* realisticBoard
        return yield* boardRows
      }).pipe(Effect.provide(Sqlite.layer(original)), Effect.scoped)

      const copy = path.join(dir, "copy.db")
      fs.copyFileSync(original, copy)
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* throughLinks
        expect(yield* boardRows).toEqual(before)

        // One pending row per task, comment, packet, question and page; archived and deleted rows too, so the
        // flush can find they have nothing to link. Nothing is linked yet: the migration only queues.
        const queued = yield* pending
        const count = (type: string) => queued.filter((q) => q.startsWith(`${type}:`)).length
        expect([count("task"), count("comment"), count("packet"), count("ask"), count("document")]).toEqual([120, 300, 6, 4, 3])
        expect(queued).toHaveLength(120 + 300 + 6 + 4 + 3)
        expect(queued).toEqual(expect.arrayContaining(["task:t1", "comment:c50", "packet:r-bad", "ask:a-old", "document:d-gone"]))
        expect(yield* links).toEqual([])

        // The tables hold no CHECK on a kind or type: later tasks (typed relations, commits, PRs) add them without a rebuild.
        yield* sql`INSERT INTO links (kind, from_type, from_id, from_task_id, to_type, to_id, project_id, created_at)
          VALUES ('commit', 'commit', 'abc123', NULL, 'task', 't1', 'cel', 1)`
        yield* sql`DELETE FROM links`
        expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])
        yield* sql`INSERT INTO search_words (search_words, rank) VALUES ('integrity-check', 1)`
        yield* sql`INSERT INTO search_stems (search_stems, rank) VALUES ('integrity-check', 1)`

        // The next start runs the migrations again: nothing changes.
        yield* throughLinks
        expect(yield* pending).toEqual(queued)
        expect(yield* boardRows).toEqual(before)
      }).pipe(Effect.provide(Sqlite.layer(copy)), Effect.scoped)
    }).pipe(Effect.scoped))

  it.effect("flushing the queue on the busy board builds the links its rows imply and empties the queue", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* beforeLinks
      yield* realisticBoard
      yield* throughLinks
      yield* LinkIndex.flushPending(sql, 5000)
      expect(yield* pending).toEqual([])

      const all = yield* links
      const of = (kind: string) => all.filter((l) => l.kind === kind)
      // t4, t8 ... t120 have a parent three tasks before them.
      expect(of("subtask")).toHaveLength(30)
      expect(of("subtask")).toContainEqual({ kind: "subtask", from_type: "task", from_id: "t8", from_task_id: "t8", to_type: "task", to_id: "t5", project_id: "thai" })
      // Packets: the open, approved, sent back and broken ones link to their task; superseded and withdrawn ones to nothing.
      expect(of("packet").map((l) => l.from_id)).toEqual(["r-approved", "r-bad", "r-open", "r-sent"])
      expect(of("link").map((l) => `${l.from_id}>${l.to_id}`)).toEqual(["r-approved>https://example.com/a", "r-open>https://github.com/lnmunhoz/cello/pull/9"])
      // Questions: open and answered ones.
      expect(of("ask").map((l) => l.from_id)).toEqual(["a-done", "a-open"])
      // Pages: the archived one links nothing.
      expect(of("page").map((l) => `${l.from_id}>${l.to_id}`)).toEqual(["d-page>t3", "d-scope>t1", "d-scope>t2"])
      // A key right after a newline inside a question's JSON still links.
      expect(all).toContainEqual({ kind: "mention", from_type: "ask", from_id: "a-open", from_task_id: "t1", to_type: "task", to_id: "t13", project_id: "cel" })
      // A packet's step, a document's body, and a deleted comment (none).
      expect(all).toContainEqual({ kind: "mention", from_type: "packet", from_id: "r-open", from_task_id: "t1", to_type: "task", to_id: "t19", project_id: "cel" })
      expect(all).toContainEqual({ kind: "mention", from_type: "document", from_id: "d-scope", from_task_id: null, to_type: "task", to_id: "t31", project_id: "cel" })
      expect(all.filter((l) => l.from_type === "comment" && l.from_id === "c50")).toEqual([])
      expect(all.filter((l) => l.from_type === "document" && l.from_id === "d-gone")).toEqual([])

      // Flushing again finds nothing queued and changes nothing.
      yield* LinkIndex.flushPending(sql, 6000)
      expect(yield* links).toEqual(all)
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))

  it.effect("a change to a source row queues it, and a change to what no link depends on does not", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* beforeLinks
      yield* realisticBoard
      yield* throughLinks
      yield* clearPending

      // What links read: a new comment, a task's description, title or parent, a page's task, a packet's link.
      yield* sql`INSERT INTO comments (id, task_id, body, actor_id, created_at, updated_at) VALUES ('c-new', 't9', 'See CEL-1', 'human', 1, 1)`
      expect(yield* pending).toEqual(["comment:c-new"])
      yield* clearPending
      yield* sql`UPDATE comments SET body = 'See CEL-2' WHERE id = 'c1'`
      yield* sql`UPDATE comments SET deleted_at = 5 WHERE id = 'c2'`
      expect(yield* pending).toEqual(["comment:c1", "comment:c2"])
      yield* clearPending

      yield* sql`UPDATE tasks SET description = 'Now CEL-9' WHERE id = 't1'`
      yield* sql`UPDATE tasks SET title = 'Renamed' WHERE id = 't2'`
      yield* sql`UPDATE tasks SET parent_id = 't1' WHERE id = 't3'`
      expect(yield* pending).toEqual(["task:t1", "task:t2", "task:t3"])
      yield* clearPending

      yield* sql`INSERT INTO document_tasks (document_id, task_id, created_at) VALUES ('d-page', 't1', 1)`
      expect(yield* pending).toEqual(["document:d-page"])
      yield* clearPending

      yield* sql`INSERT INTO attachments (id, task_id, review_id, kind, name, url, actor_id, created_at)
        VALUES ('l3', 't4', 'r-sent', 'link', 'https://example.com/b', 'https://example.com/b', 'claude', 1)`
      expect(yield* pending).toEqual(["packet:r-sent"])
      yield* clearPending
      yield* sql`UPDATE attachments SET deleted_at = 9 WHERE id = 'l3'`
      expect(yield* pending).toEqual(["packet:r-sent"])
      yield* clearPending

      yield* sql`UPDATE reviews SET decision = 'superseded' WHERE id = 'r-open'`
      yield* sql`UPDATE asks SET state = 'withdrawn' WHERE id = 'a-open'`
      yield* sql`UPDATE documents SET archived_at = 9 WHERE id = 'd-scope'`
      expect(yield* pending).toEqual(["ask:a-open", "document:d-scope", "packet:r-open"])
      yield* clearPending

      // What links don't read: where a task sits on the board, when it changed, a view of a packet, an image, a page's version.
      yield* sql`UPDATE tasks SET position = 'a9', status_id = 'done', updated_at = 99, version = version + 1 WHERE id = 't6'`
      yield* sql`UPDATE tasks SET archived_at = NULL WHERE id = 't25'`
      yield* sql`UPDATE comments SET updated_at = 99 WHERE id = 'c3'`
      yield* sql`INSERT INTO attachments (id, task_id, review_id, kind, name, path, mime, bytes, actor_id, created_at)
        VALUES ('img2', 't4', 'r-sent', 'image', 'b.png', 't4/b.png', 'image/png', 10, 'claude', 1)`
      yield* sql`UPDATE attachments SET deleted_at = 9 WHERE id = 'img1'`
      yield* sql`UPDATE documents SET updated_at = 99, version = version + 1 WHERE id = 'd-page'`
      expect(yield* pending).toEqual([])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))

  it.effect("a deleted row is queued too, so the flush drops its links", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* beforeLinks
      yield* realisticBoard
      yield* throughLinks
      yield* clearPending
      yield* sql`DELETE FROM comments WHERE id = 'c4'`
      yield* sql`DELETE FROM document_tasks WHERE document_id = 'd-scope' AND task_id = 't2'`
      expect(yield* pending).toEqual(["comment:c4", "document:d-scope"])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})
