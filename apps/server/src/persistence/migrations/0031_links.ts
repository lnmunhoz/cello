// Links (CEL-215): one table of what the board's data already says is connected: a subtask and its parent, a
// page and its tasks, a question or review packet and its task, a packet and its PR links, and every
// `KEY-n` written in a title, description, comment, packet, question or page. Additive only: new tables and
// triggers, existing rows untouched.
//
// - `links` holds one row per link: its kind, where it comes from (`from_type`, `from_id`, and `from_task_id`:
//   the task a comment, packet or question is on, or the task itself), where it goes (`to_type`, `to_id`),
//   and the project of the thing that wrote it. A link is derived from its source's current text and state,
//   so a source's links are replaced as a set (LinkIndex.flushPending), never edited one by one.
// - `kind`, `from_type` and `to_type` have no CHECK: typed relations set by hand (CEL-216), commits (CEL-115)
//   and PRs (CEL-218) add kinds without rebuilding the table. The contract's `LINK_KINDS` is the list, and
//   the flush only ever replaces the kinds it derives (`DERIVED_KINDS`), so rows of other kinds survive it.
// - `links_pending` is the queue of sources whose links are out of date. Mentions need `taskKeysIn` (a JS
//   regex, and SQLite has no user functions here), so triggers can only mark a changed row; JS derives its
//   links right after, in the same transaction (`Commands.write`), and once at start-up for what the
//   migration queued (`Migrations.run`). A queued row costs nothing until then.
// - Triggers on tasks, comments, reviews (as `packet`), asks, documents, `document_tasks` and the link
//   attachments of a packet queue a source when something its links read changes: its text, its parent,
//   its archived, deleted or decision state, its tasks, its URLs. A change nothing reads (a task's position,
//   status or updated_at, an image) queues nothing.
// - Every existing task, comment, packet, question and page is queued here, so the first start after the
//   release builds the table. Nothing is linked by the migration itself: it only queues, so it never reads
//   a column a later migration changes.
// - A later migration that rebuilds one of these tables (drop and recreate) drops its links_* triggers with
//   it: it must run `linkTriggers` again for that table, or its changes stop reaching the queue.
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"

/**
 * Each table whose rows are sources of links: the kind of source it queues, and the columns whose change
 * queues it. `document_tasks` and `attachments` queue the page or packet they belong to instead.
 */
const SOURCES = {
  tasks: { type: "task", columns: ["title", "description", "parent_id"] },
  comments: { type: "comment", columns: ["body", "deleted_at"] },
  reviews: { type: "packet", columns: ["summary", "steps", "decision_note", "decision"] },
  asks: { type: "ask", columns: ["title", "intro", "questions", "answers", "note", "state"] },
  documents: { type: "document", columns: ["title", "summary", "body", "archived_at"] },
} as const

/** An attachment a link reads: a packet's `link` row (a PR or URL). Images and videos change no link. */
const LINK_ATTACHMENT = (r: "new" | "old") => `${r}.kind = 'link' AND ${r}.review_id IS NOT NULL`

const queue = (type: string, id: string) => `INSERT OR IGNORE INTO links_pending (type, id) VALUES ('${type}', ${id});`

export type LinkSourceTable = keyof typeof SOURCES | "document_tasks" | "attachments"

/** Every table `linkTriggers` covers. */
export const LINK_SOURCE_TABLES: ReadonlyArray<LinkSourceTable> = [
  ...Object.keys(SOURCES).filter((table): table is keyof typeof SOURCES => table in SOURCES),
  "document_tasks",
  "attachments",
]

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  yield* sql`CREATE TABLE links (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    from_type TEXT NOT NULL,
    from_id TEXT NOT NULL,
    from_task_id TEXT,
    to_type TEXT NOT NULL,
    to_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (kind, from_type, from_id, to_type, to_id)
  )`
  yield* sql`CREATE INDEX links_from ON links (from_type, from_id)`
  yield* sql`CREATE INDEX links_from_task ON links (from_task_id)`
  yield* sql`CREATE INDEX links_to ON links (to_type, to_id)`
  yield* sql`CREATE TABLE links_pending (
    type TEXT NOT NULL,
    id TEXT NOT NULL,
    PRIMARY KEY (type, id)
  ) WITHOUT ROWID`

  // Every existing source, once.
  for (const [table, { type }] of Object.entries(SOURCES)) {
    yield* sql.unsafe(`INSERT INTO links_pending (type, id) SELECT '${type}', id FROM ${table}`)
  }

  for (const table of LINK_SOURCE_TABLES) {
    for (const statement of linkTriggers(table)) yield* sql.unsafe(statement)
  }
})

/**
 * The triggers that queue one table's changed rows. A later migration that rebuilds the table runs these
 * again (as 0010 does for the search triggers), so links keep following it.
 */
export const linkTriggers = (table: LinkSourceTable): ReadonlyArray<string> => {
  if (table === "document_tasks") {
    return [
      `CREATE TRIGGER links_document_tasks_insert AFTER INSERT ON document_tasks BEGIN ${queue("document", "new.document_id")} END`,
      `CREATE TRIGGER links_document_tasks_delete AFTER DELETE ON document_tasks BEGIN ${queue("document", "old.document_id")} END`,
    ]
  }
  if (table === "attachments") {
    // Only a packet's links read attachments: its `link` rows. An image or video changes none.
    return [
      `CREATE TRIGGER links_attachments_insert AFTER INSERT ON attachments WHEN ${LINK_ATTACHMENT("new")} BEGIN ${queue("packet", "new.review_id")} END`,
      `CREATE TRIGGER links_attachments_update AFTER UPDATE OF url, deleted_at ON attachments
        WHEN ${LINK_ATTACHMENT("new")} AND (old.url IS NOT new.url OR old.deleted_at IS NOT new.deleted_at) BEGIN ${queue("packet", "new.review_id")} END`,
      `CREATE TRIGGER links_attachments_delete AFTER DELETE ON attachments WHEN ${LINK_ATTACHMENT("old")} BEGIN ${queue("packet", "old.review_id")} END`,
    ]
  }
  const { type, columns } = SOURCES[table]
  const changed = columns.map((c) => `old.${c} IS NOT new.${c}`).join(" OR ")
  return [
    `CREATE TRIGGER links_${table}_insert AFTER INSERT ON ${table} BEGIN ${queue(type, "new.id")} END`,
    `CREATE TRIGGER links_${table}_update AFTER UPDATE OF ${columns.join(", ")} ON ${table} WHEN ${changed} BEGIN ${queue(type, "new.id")} END`,
    `CREATE TRIGGER links_${table}_delete AFTER DELETE ON ${table} BEGIN ${queue(type, "old.id")} END`,
  ]
}
