// What a task is linked to (CEL-215): `task.related` walks the `links` table outward from one task, 1 or 2 steps,
// and returns the nodes it reaches and every link between them, in a fixed order.
import type { TaskGraph } from "@cello/contract/links"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as AskService from "../ask/AskService.ts"
import * as CommentService from "../comment/CommentService.ts"
import * as DocumentService from "../document/DocumentService.ts"
import * as ReviewService from "../review/ReviewService.ts"
import * as TaskService from "../task/TaskService.ts"
import { cmd, setupProject } from "../testing/fixtures.ts"
import { writePng } from "../testing/media.ts"
import { tempDataDir } from "../testing/tempDir.ts"
import { asAgent, asHuman, services } from "../testing/TestLayers.ts"
import * as LinkService from "./LinkService.ts"

const run = <A, E>(effect: Effect.Effect<A, E, any>) =>
  asHuman(effect).pipe(Effect.provide(services({ ffmpeg: null })), Effect.scoped) as Effect.Effect<A, E>

const agent = asAgent({ session: "session-related", client: "Claude Code", pid: process.pid })

/**
 * CEL-1 is the parent of CEL-2. CEL-3's description and one comment name CEL-1. A page is linked to CEL-1 and CEL-4
 * and names CEL-1 too. CEL-1 has an answered question and an approved-or-open packet with a PR link. CEL-4 names CEL-5.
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

  yield* agent(tasks.claim({ commandId: cmd(), key: cel1.key }))
  const asks = yield* AskService.AskService
  const { result: asked } = yield* agent(asks.create({
    commandId: cmd(), key: cel1.key, title: "Approve the plan", intro: "", questions: [{ prompt: "Go?" }], files: [], links: [],
  }))
  yield* asks.answer({ commandId: cmd(), askId: asked.ask.id, answers: [{ questionId: "q1", optionIds: [], comment: "Go" }], note: "" })
  const files = yield* tempDataDir
  const { result: packet } = yield* agent((yield* ReviewService.ReviewService).submit({
    commandId: cmd(), key: cel1.key, summary: "Links done\n\nSecond line", steps: ["Run it"], files: [{ path: writePng(files, "a.png") }],
    links: [{ url: "https://github.com/lnmunhoz/cello/pull/9" }],
  }))
  return { tasks, make, project, cel1, cel2, cel3, comment, ask: asked.ask, packet: packet.review }
})

/** The graph as readable lines: nodes as `depth label`, edges as `kind from > to`, in the order returned. */
const show = (graph: TaskGraph) => {
  const label = new Map(graph.nodes.map((n) => [n.id, n.type === "task" ? n.key! : n.type === "document" ? n.slug! : n.type === "url" ? n.id : n.type]))
  return {
    nodes: graph.nodes.map((n) => `${n.depth} ${label.get(n.id)}`),
    edges: graph.edges.map((e) => `${e.kind} ${label.get(e.from)} > ${label.get(e.to)}${e.via.length > 0 ? ` via ${e.via.map((v) => v.type).join("+")}` : ""}`),
  }
}

describe("LinkService.related", () => {
  it.effect("one step: what links to the task, with each link once, and nothing from an archived task", () =>
    run(Effect.gen(function* () {
      const { cel1 } = yield* board
      const graph = yield* (yield* LinkService.LinkService).related({ key: "CEL-1" })
      expect(graph).toMatchObject({ root: cel1.id, depth: 1, truncated: false })
      expect(show(graph)).toEqual({
        nodes: ["0 CEL-1", "1 CEL-2", "1 CEL-3", "1 plan", "1 ask", "1 packet", "2 https://github.com/lnmunhoz/cello/pull/9"],
        edges: [
          "ask ask > CEL-1",
          "link packet > https://github.com/lnmunhoz/cello/pull/9",
          // The task's description and a comment on it, in one edge.
          "mention CEL-3 > CEL-1 via description+comment",
          "packet packet > CEL-1",
          // The page's own mention of CEL-1 is left out: its page link says it already. Its link to CEL-4 is too: CEL-4 is two steps away.
          "page plan > CEL-1",
          "subtask CEL-2 > CEL-1",
        ],
      })
    })))

  it.effect("each node says what the graph view and the CLI show: key, status, title, and what the node is", () =>
    run(Effect.gen(function* () {
      const { cel1, cel3, comment, ask, packet } = yield* board
      const graph = yield* (yield* LinkService.LinkService).related({ key: "CEL-1" })
      const node = (type: string) => graph.nodes.find((n) => n.type === type)!
      expect(graph.nodes[0]).toMatchObject({
        id: cel1.id, type: "task", depth: 0, title: "Root", key: "CEL-1", projectKey: "CEL", status: "In Review", statusCategory: "started", taskId: null, url: null,
      })
      expect(node("document")).toMatchObject({ title: "Plan", slug: "plan", docKind: "page", key: null, projectKey: "CEL", status: null })
      expect(node("ask")).toMatchObject({ id: ask.id, title: "Approve the plan", askState: "answered", taskId: cel1.id, key: null, status: "In Review" })
      // A packet is its summary's first line, with its decision (none yet).
      expect(node("packet")).toMatchObject({ id: packet.id, title: "Links done", decision: null, taskId: cel1.id, key: null })
      expect(node("url")).toMatchObject({ id: "https://github.com/lnmunhoz/cello/pull/9", url: "https://github.com/lnmunhoz/cello/pull/9", title: "https://github.com/lnmunhoz/cello/pull/9" })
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
      // CEL-4 through the page. CEL-5 is three steps away; the packet, question and URL lead nowhere.
      expect(show(graph).nodes).toEqual(["0 CEL-1", "1 CEL-2", "1 CEL-3", "1 plan", "1 ask", "1 packet", "2 CEL-4", "2 https://github.com/lnmunhoz/cello/pull/9"])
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
        "0 CEL-1", "1 CEL-2", "1 CEL-3", "1 CEL-7", "1 CEL-8", "1 plan", "1 ask", "1 packet", "2 https://github.com/lnmunhoz/cello/pull/9",
      ])
      expect(graph.edges.map((e) => e.kind)).toEqual(["ask", "link", "mention", "mention", "mention", "packet", "page", "subtask"])
      expect(yield* links.related({ key: "CEL-1" })).toEqual(graph)
    })))
})
