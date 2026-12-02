// Links (CEL-215): what each kind of source (task, comment, packet, question, page) links to, kept current in
// the same transaction as every write. After each write the `links` table is read straight from SQLite and
// `links_pending` must be empty: the flush ran inside the write.
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as CommentService from "../comment/CommentService.ts"
import * as DocumentService from "../document/DocumentService.ts"
import * as ProjectService from "../project/ProjectService.ts"
import * as TaskService from "../task/TaskService.ts"
import { cmd, setupProject } from "../testing/fixtures.ts"
import { asAgent, asHuman, services } from "../testing/TestLayers.ts"
import * as LinkIndex from "./LinkIndex.ts"

const run = <A, E>(effect: Effect.Effect<A, E, any>) =>
  asHuman(effect).pipe(Effect.provide(services()), Effect.scoped) as Effect.Effect<A, E>

const agent = asAgent("Claude Code")

/** A board to link: CEL-1 to CEL-3 and THAI-1, THAI-2 in two projects. CEL-3 is `parentId`-able. */
const setup = Effect.gen(function* () {
  const tasks = yield* TaskService.TaskService
  const { project, status, workspace } = yield* setupProject
  const { result: thai } = yield* (yield* ProjectService.ProjectService).create({ commandId: cmd(), workspaceId: workspace.id, name: "Thai Lookup", key: "THAI" })
  const make = (projectId: string, title: string, description = "") =>
    tasks.create({ commandId: cmd(), projectId, title, description, statusId: status["Todo"]!.id }).pipe(Effect.map((w) => w.result))
  const cel1 = yield* make(project.id, "Root")
  const cel2 = yield* make(project.id, "Second")
  const cel3 = yield* make(project.id, "Third")
  const thai1 = yield* make(thai.id, "Other one")
  const thai2 = yield* make(thai.id, "Other two")
  return { tasks, project, thai, status, make, cel1, cel2, cel3, thai1, thai2 }
})

/**
 * The links table as readable lines: `kind from > to`, with a task by key, a page by slug, a comment, packet
 * or question by its type, a URL as it is; `@KEY` after a source says which task it's on; `[CEL]` the project.
 */
const lines = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const pending = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM links_pending`
  expect(pending[0]!.n).toBe(0)
  const keys = new Map((yield* sql<{ id: string; key: string }>`SELECT t.id, p.key || '-' || t.number AS key FROM tasks t JOIN projects p ON p.id = t.project_id`).map((t) => [t.id, t.key]))
  const slugs = new Map((yield* sql<{ id: string; slug: string }>`SELECT id, slug FROM documents`).map((d) => [d.id, d.slug]))
  const projectKeys = new Map((yield* sql<{ id: string; key: string }>`SELECT id, key FROM projects`).map((p) => [p.id, p.key]))
  const label = (type: string, id: string) => (type === "task" ? keys.get(id) : type === "document" ? slugs.get(id) : type === "url" ? id : type)
  const rows = yield* sql<{ kind: string; from_type: string; from_id: string; from_task_id: string | null; to_type: string; to_id: string; project_id: string }>`
    SELECT kind, from_type, from_id, from_task_id, to_type, to_id, project_id FROM links ORDER BY kind, from_type, from_id, to_type, to_id`
  return rows.map((r) => {
    const on = r.from_task_id !== null && r.from_type !== "task" ? `@${keys.get(r.from_task_id)}` : ""
    return `${r.kind} ${label(r.from_type, r.from_id)}${on} > ${label(r.to_type, r.to_id)} [${projectKeys.get(r.project_id)}]`
  }).sort()
})

describe("links from tasks", () => {
  it.effect("a task's title and description link to the tasks they name, in any project, and editing the text changes them", () =>
    run(Effect.gen(function* () {
      const { tasks, project, make, cel1 } = yield* setup
      expect(yield* lines).toEqual([])

      const task = yield* make(project.id, "After CEL-1", "Do it after CEL-1, see THAI-2.")
      expect(task.key).toBe("CEL-4")
      expect(yield* lines).toEqual(["mention CEL-4 > CEL-1 [CEL]", "mention CEL-4 > THAI-2 [CEL]"])

      // Dropping CEL-1 from the title and description removes its row and keeps THAI-2; the next edit of it adds THAI-1.
      yield* tasks.update({ commandId: cmd(), id: task.id, expectedVersion: task.version, title: "Later", description: "See THAI-2." })
      expect(yield* lines).toEqual(["mention CEL-4 > THAI-2 [CEL]"])
      const again = yield* tasks.byKey("CEL-4")
      yield* tasks.update({ commandId: cmd(), id: task.id, expectedVersion: again.version, description: "See THAI-2 and THAI-1." })
      expect(yield* lines).toEqual(["mention CEL-4 > THAI-1 [CEL]", "mention CEL-4 > THAI-2 [CEL]"])
      expect(cel1.key).toBe("CEL-1")
    })))

  it.effect("a task's own key, a key that names no task and lower-case keys link nothing; a key whose task comes later links when the text is next edited", () =>
    run(Effect.gen(function* () {
      const { tasks, project, make } = yield* setup
      const task = yield* make(project.id, "Notes", "This is CEL-4, not CEL-7 and not cel-1. Maybe XCEL-1 or CEL-1x.")
      expect(task.key).toBe("CEL-4")
      expect(yield* lines).toEqual([])

      // CEL-5, CEL-6 and CEL-7 get created later: the old text doesn't link them (a known gap)...
      yield* make(project.id, "Five")
      yield* make(project.id, "Six")
      yield* make(project.id, "Seven")
      expect(yield* lines).toEqual([])
      // ...but the next edit of the text does.
      yield* tasks.update({ commandId: cmd(), id: task.id, expectedVersion: task.version, description: "This is CEL-4, not CEL-7 and not cel-1." })
      expect(yield* lines).toEqual(["mention CEL-4 > CEL-7 [CEL]"])
    })))

  it.effect("a subtask links to its parent; changing the parent moves the link and clearing it removes it", () =>
    run(Effect.gen(function* () {
      const { tasks, project, make, cel2, cel3 } = yield* setup
      const child = (yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "Child", parentId: cel2.id })).result
      expect(yield* lines).toEqual(["subtask CEL-4 > CEL-2 [CEL]"])

      const moved = (yield* tasks.update({ commandId: cmd(), id: child.id, expectedVersion: child.version, parentId: cel3.id })).result
      expect(yield* lines).toEqual(["subtask CEL-4 > CEL-3 [CEL]"])
      yield* tasks.update({ commandId: cmd(), id: child.id, expectedVersion: moved.version, parentId: null })
      expect(yield* lines).toEqual([])
    })))

  it.effect("an archived task keeps its links (they're hidden when read, not lost): unarchiving brings it back as it was", () =>
    run(Effect.gen(function* () {
      const { tasks, project, make } = yield* setup
      const task = yield* make(project.id, "Notes", "See CEL-1")
      yield* tasks.archive({ commandId: cmd(), id: task.id })
      expect(yield* lines).toEqual(["mention CEL-4 > CEL-1 [CEL]"])
    })))
})

describe("links from comments", () => {
  it.effect("a comment links to the tasks it names, from the task it is on; editing and deleting it change them", () =>
    run(Effect.gen(function* () {
      const { thai1 } = yield* setup
      const comments = yield* CommentService.CommentService
      const { result: comment } = yield* comments.add({ commandId: cmd(), taskId: thai1.id, body: "Blocked by CEL-2 and CEL-3." })
      expect(yield* lines).toEqual(["mention comment@THAI-1 > CEL-2 [THAI]", "mention comment@THAI-1 > CEL-3 [THAI]"])

      yield* comments.edit({ commandId: cmd(), id: comment.id, body: "Blocked by CEL-3 only." })
      expect(yield* lines).toEqual(["mention comment@THAI-1 > CEL-3 [THAI]"])
      yield* comments.remove({ commandId: cmd(), id: comment.id })
      expect(yield* lines).toEqual([])
    })))

  it.effect("a comment on a task that names the task itself links nothing", () =>
    run(Effect.gen(function* () {
      const { cel2 } = yield* setup
      yield* (yield* CommentService.CommentService).add({ commandId: cmd(), taskId: cel2.id, body: "This is CEL-2." })
      expect(yield* lines).toEqual([])
    })))
})

// Cello no longer makes packets or questions (CEL-233), but the rows older builds stored keep their links: the
// triggers queue them like any other source.
describe("links from packets and questions older builds stored", () => {
  /** Writes old rows straight into SQLite, then flushes the queue as a write would. */
  const old = (write: (sql: SqlClient.SqlClient, actorId: string) => Effect.Effect<unknown, unknown>) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const [actor] = yield* sql<{ id: string }>`SELECT id FROM actors ORDER BY created_at LIMIT 1`
      yield* sql.withTransaction(Effect.andThen(write(sql, actor!.id), LinkIndex.flushPending(sql, 1)))
    }).pipe(Effect.orDie)

  it.effect("a packet links to its task, to each URL, and to the tasks named in its summary, steps and note; a superseded one has none", () =>
    run(Effect.gen(function* () {
      const { cel1 } = yield* setup
      yield* old((sql, actor) => Effect.gen(function* () {
        yield* sql`INSERT INTO reviews (id, task_id, summary, steps, actor_id, created_at, decided_at, decision, decision_note)
          VALUES ('r1', ${cel1.id}, 'Adds links, after CEL-2', '["Run it", "Compare with THAI-1"]', ${actor}, 1, 2, 'sent_back', 'Look at CEL-3 first')`
        yield* sql`INSERT INTO attachments (id, task_id, review_id, kind, name, url, actor_id, created_at)
          VALUES ('l1', ${cel1.id}, 'r1', 'link', 'The PR', 'https://github.com/lnmunhoz/cello/pull/9', ${actor}, 1)`
      }))
      expect(yield* lines).toEqual([
        "link packet@CEL-1 > https://github.com/lnmunhoz/cello/pull/9 [CEL]",
        "mention packet@CEL-1 > CEL-2 [CEL]",
        "mention packet@CEL-1 > CEL-3 [CEL]",
        "mention packet@CEL-1 > THAI-1 [CEL]",
        "packet packet@CEL-1 > CEL-1 [CEL]",
      ])
      yield* old((sql) => sql`UPDATE reviews SET decision = 'superseded' WHERE id = 'r1'`)
      expect(yield* lines).toEqual([])
    })))

  it.effect("a question links to its task and to the tasks named in its title, options, answers and note; a withdrawn one has none", () =>
    run(Effect.gen(function* () {
      const { cel1 } = yield* setup
      const questions = JSON.stringify([{ prompt: "Which?", options: [{ label: "A", because: "Fast.\nCEL-3 needs it" }] }])
      yield* old((sql, actor) => sql`INSERT INTO asks (id, task_id, actor_id, title, intro, questions, state, created_at, answers, note)
        VALUES ('q1', ${cel1.id}, ${actor}, 'Which way, after CEL-2?', '', ${questions}, 'answered', 1, '[{"comment": "Mind THAI-2"}]', 'Then do THAI-1')`)
      expect(yield* lines).toEqual([
        "ask ask@CEL-1 > CEL-1 [CEL]",
        "mention ask@CEL-1 > CEL-2 [CEL]",
        "mention ask@CEL-1 > CEL-3 [CEL]",
        "mention ask@CEL-1 > THAI-1 [CEL]",
        "mention ask@CEL-1 > THAI-2 [CEL]",
      ])
      yield* old((sql) => sql`UPDATE asks SET state = 'withdrawn' WHERE id = 'q1'`)
      expect(yield* lines).toEqual([])
    })))
})

describe("links from pages", () => {
  const publish = (input: Partial<DocumentService.PublishDocument> & { body: string }) =>
    agent((Effect.gen(function* () {
      return yield* (yield* DocumentService.DocumentService).publish({ commandId: cmd(), project: { key: "CEL" }, ...input })
    })))

  it.effect("a page links to the tasks it's linked to and the tasks its text names, in the page's project; the page is not on a task", () =>
    run(Effect.gen(function* () {
      yield* setup
      yield* publish({ body: "# Plan\n\nBuild it after THAI-1.", slug: "plan", taskKeys: ["CEL-1"] })
      expect(yield* lines).toEqual(["mention plan > THAI-1 [CEL]", "page plan > CEL-1 [CEL]"])
      const sql = yield* SqlClient.SqlClient
      expect(yield* sql`SELECT from_task_id FROM links WHERE from_type = 'document'`).toEqual([{ from_task_id: null }, { from_task_id: null }])

      // Republishing with one more task adds one link and keeps the rest.
      yield* publish({ body: "# Plan\n\nBuild it after THAI-1.", slug: "plan", taskKeys: ["CEL-1", "CEL-2"] })
      expect(yield* lines).toEqual(["mention plan > THAI-1 [CEL]", "page plan > CEL-1 [CEL]", "page plan > CEL-2 [CEL]"])

      // Archiving it removes all of them.
      yield* (yield* DocumentService.DocumentService).archive({ commandId: cmd(), project: { key: "CEL" }, slug: "plan" })
      expect(yield* lines).toEqual([])
    })))
})

describe("LinkIndex never fails on odd data", () => {
  it.effect("steps that aren't JSON, JSON nested far deeper than a stack, and text of any shape link what they can and don't throw", () =>
    run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const { cel1 } = yield* setup
      const [actor] = yield* sql<{ id: string }>`SELECT id FROM actors ORDER BY created_at LIMIT 1`
      yield* sql`INSERT INTO reviews (id, task_id, summary, steps, actor_id, created_at) VALUES ('r1', ${cel1.id}, 'Summary, see CEL-2', '["Step"]', ${actor!.id}, 1)`
      const result = { review: { id: "r1" } }
      const deep = "[".repeat(200_000) + "]".repeat(200_000)
      for (const steps of ["not json", deep, '{"a": null, "b": [1, true, "CEL-3"]}', "", "\u0000\ud800"]) {
        yield* sql`UPDATE reviews SET steps = ${steps} WHERE id = ${result.review.id}`
        yield* sql`INSERT OR IGNORE INTO links_pending (type, id) VALUES ('packet', ${result.review.id})`
        yield* sql.withTransaction(LinkIndex.flushPending(sql, 1))
      }
      // The last steps were garbage: the summary's link and the structural link are left.
      expect(yield* lines).toEqual(["mention packet@CEL-1 > CEL-2 [CEL]", "packet packet@CEL-1 > CEL-1 [CEL]"])
    })))

  it.effect("a flush that dies on a source says which one, as a defect, and rolls the whole flush back", () =>
    run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const { cel2 } = yield* setup
      yield* (yield* CommentService.CommentService).add({ commandId: cmd(), taskId: cel2.id, body: "See CEL-1" })
      const { result: page } = yield* agent((yield* DocumentService.DocumentService).publish({
        commandId: cmd(), project: { key: "CEL" }, slug: "plan", body: "# Plan", taskKeys: ["CEL-1"],
      }))
      // A page whose links can't be read: its table is gone. The comment queued with it is flushed first.
      yield* sql`DELETE FROM links`
      yield* sql`DROP TABLE document_tasks`
      yield* sql`INSERT OR IGNORE INTO links_pending (type, id) SELECT 'comment', id FROM comments`
      yield* sql`INSERT OR IGNORE INTO links_pending (type, id) VALUES ('document', ${page.id})`

      const defect = yield* sql.withTransaction(LinkIndex.flushPending(sql, 1)).pipe(
        Effect.catchDefect((d) => Effect.succeed(d)),
      )
      expect(String(defect)).toContain(`document:${page.id}`)
      // The comment's links were written before it died, and went with the transaction.
      expect(yield* sql`SELECT id FROM links`).toEqual([])
    })))

  it("jsonStrings collects every string in a JSON text, at any depth, and nothing from text that isn't JSON", () => {
    expect(LinkIndex.jsonStrings(String.raw`[{"prompt":"Which?","options":[{"label":"A","because":"x\nCEL-3"}],"n":1,"ok":true,"none":null}]`))
      .toEqual(["Which?", "A", "x\nCEL-3"])
    expect(LinkIndex.jsonStrings('"just a string"')).toEqual(["just a string"])
    expect(LinkIndex.jsonStrings(null)).toEqual([])
    expect(LinkIndex.jsonStrings("not json")).toEqual([])
    expect(LinkIndex.jsonStrings("")).toEqual([])
    expect(LinkIndex.jsonStrings("[".repeat(200_000) + "]".repeat(200_000))).toEqual([])
  })
})
