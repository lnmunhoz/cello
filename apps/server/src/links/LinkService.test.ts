// What a task is linked to (CEL-215): `task.related` walks the `links` table outward from one task, 1 or 2 steps,
// and returns the nodes it reaches and every link between them, in a fixed order.
import type { TaskGraph } from "@cello/contract/links"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as LinkIndex from "./LinkIndex.ts"
import * as CommentService from "../comment/CommentService.ts"
import * as DocumentService from "../document/DocumentService.ts"
import * as TaskService from "../task/TaskService.ts"
import { cmd, setupProject } from "../testing/fixtures.ts"
import { asAgent, asHuman, services } from "../testing/TestLayers.ts"
import * as LinkService from "./LinkService.ts"

const run = <A, E>(effect: Effect.Effect<A, E, any>) =>
  asHuman(effect).pipe(Effect.provide(services()), Effect.scoped) as Effect.Effect<A, E>

const agent = asAgent("Claude Code")

/**
 * CEL-1 is the parent of CEL-2. CEL-3's description and one comment name CEL-1. A page is linked to CEL-1 and CEL-4
 * and names CEL-1 too. CEL-1 has an answered question and an open packet with a PR link that names CEL-4, as builds
 * before CEL-233 stored them: the graph leaves them out. CEL-4 names CEL-5.
 * CEL-6 is archived and names CEL-1.
 */
const board = Effect.gen(function* () {
  const tasks = yield* TaskService.TaskService
  const { project, status } = yield* setupProject
  const make = (title: string, extra: Partial<TaskService.CreateTask> = {}) =>
    tasks.create({ commandId: cmd(), projectId: project.id, title, statusId: status["Todo"]!.id, ...extra }).pipe(Effect.map((w) => w.result))
  const cel1 = yield* make("Root")
  const cel2 = yield* make("Child", { parentId: cel1.id })
  const cel3 = yield* make("Names the root", { description: "Needs CEL-1" })
  const cel4 = yield* make("Four")
  yield* make("Five")
  // CEL-5 exists now: text written before it did wouldn't link it.
  yield* tasks.update({ commandId: cmd(), id: cel4.id, expectedVersion: cel4.version, description: "After CEL-5" })
  const cel6 = yield* make("Archived", { description: "See CEL-1" })
  yield* tasks.archive({ commandId: cmd(), id: cel6.id })

  const comment = (yield* (yield* CommentService.CommentService).add({ commandId: cmd(), taskId: cel3.id, body: "Also CEL-1" })).result
  yield* agent((yield* DocumentService.DocumentService).publish({
    commandId: cmd(), project: { key: "CEL" }, slug: "plan", body: "# Plan\n\nStart with CEL-1.", taskKeys: ["CEL-1", "CEL-4"],
  }))

  const sql = yield* SqlClient.SqlClient
  const [actor] = yield* sql<{ id: string }>`SELECT id FROM actors ORDER BY created_at LIMIT 1`
  yield* sql.withTransaction(Effect.gen(function* () {
    yield* sql`INSERT INTO asks (id, task_id, actor_id, title, intro, questions, state, created_at, answers, note)
      VALUES ('q1', ${cel1.id}, ${actor!.id}, 'Approve the plan', '', '[{"prompt": "Go?"}]', 'answered', 1, '[{"comment": "Go"}]', '')`
    yield* sql`INSERT INTO reviews (id, task_id, summary, steps, actor_id, created_at)
      VALUES ('r1', ${cel1.id}, ${"Links done\n\nSee CEL-4"}, '["Run it"]', ${actor!.id}, 1)`
    yield* sql`INSERT INTO attachments (id, task_id, review_id, kind, name, url, actor_id, created_at)
      VALUES ('l1', ${cel1.id}, 'r1', 'link', 'PR', 'https://github.com/lnmunhoz/cello/pull/9', ${actor!.id}, 1)`
    yield* LinkIndex.flushPending(sql, 1)
  })).pipe(Effect.orDie)
  // The old rows are in the links table, as a board from before CEL-233 has them.
  const old = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM links WHERE from_type IN ('packet', 'ask')`.pipe(Effect.orDie)
  expect(old[0]!.n).toBeGreaterThan(0)
  return { tasks, make, project, cel1, cel2, cel3, comment }
})

/** The graph as readable lines: nodes as `depth label`, edges as `kind from > to`, in the order returned. */
const show = (graph: TaskGraph) => {
  const label = new Map(graph.nodes.map((n) => [n.id, n.type === "task" ? n.key! : n.type === "document" ? n.slug! : n.type]))
  return {
    nodes: graph.nodes.map((n) => `${n.depth} ${label.get(n.id)}`),
    edges: graph.edges.map((e) => `${e.kind} ${label.get(e.from)} > ${label.get(e.to)}${e.via.length > 0 ? ` via ${e.via.map((v) => v.type).join("+")}` : ""}`),
  }
}

describe("LinkService.related", () => {
  it.effect("one step: what links to the task, with each link once, and nothing from an archived task, an old packet or question", () =>
    run(Effect.gen(function* () {
      const { cel1 } = yield* board
      const graph = yield* (yield* LinkService.LinkService).related({ key: "CEL-1" })
      expect(graph).toMatchObject({ root: cel1.id, depth: 1, truncated: false })
      expect(show(graph)).toEqual({
        nodes: ["0 CEL-1", "1 CEL-2", "1 CEL-3", "1 plan"],
        edges: [
          // The task's description and a comment on it, in one edge.
          "mention CEL-3 > CEL-1 via description+comment",
          // The page's own mention of CEL-1 is left out: its page link says it already. Its link to CEL-4 is too: CEL-4 is two steps away.
          "page plan > CEL-1",
          "subtask CEL-2 > CEL-1",
        ],
      })
    })))

  it.effect("each node says what the graph view and the CLI show: key, status, title, and what the node is", () =>
    run(Effect.gen(function* () {
      const { cel1, cel3, comment } = yield* board
      const graph = yield* (yield* LinkService.LinkService).related({ key: "CEL-1" })
      const node = (type: string) => graph.nodes.find((n) => n.type === type)!
      expect(graph.nodes[0]).toMatchObject({
        id: cel1.id, type: "task", depth: 0, title: "Root", key: "CEL-1", projectKey: "CEL", status: "Todo", statusCategory: "unstarted",
      })
      expect(node("document")).toMatchObject({ title: "Plan", slug: "plan", docKind: "page", key: null, projectKey: "CEL", status: null })
      // Where a mention was written: the task's own text, then the comment.
      expect(graph.edges.find((e) => e.kind === "mention")!.via).toEqual([{ type: "description", id: cel3.id }, { type: "comment", id: comment.id }])
      // Every edge joins two nodes in the graph.
      const ids = new Set(graph.nodes.map((n) => n.id))
      expect(graph.edges.every((e) => ids.has(e.from) && ids.has(e.to))).toBe(true)
    })))

  it.effect("two steps adds what the page and the other tasks link to, and stops there", () =>
    run(Effect.gen(function* () {
      yield* board
      const graph = yield* (yield* LinkService.LinkService).related({ key: "CEL-1", depth: 2 })
      expect(graph.depth).toBe(2)
      // CEL-4 through the page (not through the old packet). CEL-5 is three steps away.
      expect(show(graph).nodes).toEqual(["0 CEL-1", "1 CEL-2", "1 CEL-3", "1 plan", "2 CEL-4"])
      expect(show(graph).edges).toContain("page plan > CEL-4")
      expect(show(graph).edges.some((e) => e.includes("CEL-5"))).toBe(false)
    })))

  it.effect("starts from any task: it sees what names it and what it names, in both directions", () =>
    run(Effect.gen(function* () {
      yield* board
      const links = yield* LinkService.LinkService
      // CEL-4 names CEL-5: from CEL-5 it reads the same edge.
      expect(show(yield* links.related({ key: "CEL-5" }))).toEqual({ nodes: ["0 CEL-5", "1 CEL-4"], edges: ["mention CEL-4 > CEL-5 via description"] })
      // A subtask sees its parent, and the parent's other links stay two steps away.
      expect(show(yield* links.related({ key: "CEL-2" }))).toEqual({ nodes: ["0 CEL-2", "1 CEL-1"], edges: ["subtask CEL-2 > CEL-1"] })
    })))

  it.effect("a task nothing links to is a lone node", () =>
    run(Effect.gen(function* () {
      const { make } = yield* board
      yield* make("Alone")
      expect(show(yield* (yield* LinkService.LinkService).related({ key: "CEL-7" }))).toEqual({ nodes: ["0 CEL-7"], edges: [] })
    })))

  it.effect("an archived task can be asked about; it's hidden only as a neighbour", () =>
    run(Effect.gen(function* () {
      yield* board
      const graph = yield* (yield* LinkService.LinkService).related({ key: "CEL-6" })
      expect(show(graph)).toEqual({ nodes: ["0 CEL-6", "1 CEL-1"], edges: ["mention CEL-6 > CEL-1 via description"] })
    })))

  it.effect("a depth other than 1 or 2 is Invalid, and an unknown task NotFound", () =>
    run(Effect.gen(function* () {
      yield* board
      const links = yield* LinkService.LinkService
      for (const depth of [0, 3, -1, 1.5]) {
        expect(yield* Effect.flip(links.related({ key: "CEL-1", depth }))).toMatchObject({ _tag: "Invalid", field: "depth" })
      }
      expect(yield* Effect.flip(links.related({ key: "CEL-99" }))).toMatchObject({ _tag: "NotFound", entity: "task" })
      expect(yield* Effect.flip(links.related({ key: "nonsense" }))).toMatchObject({ _tag: "NotFound" })
    })))

  it.effect("stops adding at 200 nodes and says so", () =>
    run(Effect.gen(function* () {
      const { make } = yield* board
      for (let i = 0; i < 205; i++) yield* make(`Mentions ${i}`, { description: "See CEL-5" })
      const graph = yield* (yield* LinkService.LinkService).related({ key: "CEL-5" })
      expect(graph.truncated).toBe(true)
      expect(graph.nodes).toHaveLength(200)
      const ids = new Set(graph.nodes.map((n) => n.id))
      expect(graph.edges.every((e) => ids.has(e.from) && ids.has(e.to))).toBe(true)
      // Not truncated just under the limit.
      const small = yield* (yield* LinkService.LinkService).related({ key: "CEL-1" })
      expect(small.truncated).toBe(false)
    })))

  it.effect("nodes come by step, then kind, then key; edges by kind, so the same board always reads the same", () =>
    run(Effect.gen(function* () {
      const { make } = yield* board
      // Created in an order that isn't the key order they should be listed in.
      yield* make("Late", { description: "See CEL-1" })
      yield* make("Later", { description: "See CEL-1" })
      const links = yield* LinkService.LinkService
      const graph = yield* links.related({ key: "CEL-1" })
      expect(show(graph).nodes).toEqual([
        "0 CEL-1", "1 CEL-2", "1 CEL-3", "1 CEL-7", "1 CEL-8", "1 plan",
      ])
      expect(graph.edges.map((e) => e.kind)).toEqual(["mention", "mention", "mention", "page", "subtask"])
      expect(yield* links.related({ key: "CEL-1" })).toEqual(graph)
    })))
})
