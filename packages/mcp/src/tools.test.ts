import { CelloClient } from "@cello/client/client"
import type { CliFailure } from "@cello/client/output/errors"
import { TaskActions } from "@cello/client/TaskActions"
import { MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { LocalFiles, McpBoard } from "./McpBoard.ts"
import { TOOLS, upload } from "./tools.ts"

/** A board that records what goes up and names each upload after its file. */
const board = (sent: Array<[string, number]>) =>
  McpBoard.of({
    httpUrl: "http://127.0.0.1:4747",
    flavor: "release",
    version: "1.0.0",
    project: null,
    source: null,
    explain: String,
    upload: (name, bytes) => Effect.sync(() => (sent.push([name, bytes.length]), `up-${name}`)),
  })

const failure = (effect: Effect.Effect<unknown, CliFailure, McpBoard>) =>
  Effect.map(Effect.flip(Effect.provideService(effect, McpBoard, board([]))), (e) => e.message)

describe("upload", () => {
  it.effect("sends base64 data under its name, with a path that's only that name", () =>
    Effect.gen(function* () {
      const sent: Array<[string, number]> = []
      const files = yield* upload([{ name: "shot.png", data: btoa("abc") }]).pipe(Effect.provideService(McpBoard, board(sent)))
      expect(files).toEqual([{ path: "/mcp/shot.png", upload: "up-shot.png" }])
      expect(sent).toEqual([["shot.png", 3]])
    }))

  it.effect("reads a path through LocalFiles, and refuses one where nothing provides it", () =>
    Effect.gen(function* () {
      const local = LocalFiles.of({ read: (p) => Effect.succeed({ path: `/repo/${p}`, bytes: new Uint8Array(2) }) })
      const files = yield* upload([{ path: "a/b.png" }]).pipe(Effect.provideService(McpBoard, board([])), Effect.provideService(LocalFiles, local))
      expect(files).toEqual([{ path: "/repo/a/b.png", upload: "up-b.png" }])
      expect(yield* failure(upload([{ path: "b.png" }]))).toBe(
        "A file by path works only with `cello mcp` on your machine; send it as data (base64) with its name.",
      )
    }))

  it.effect("refuses a file with neither, a name with a folder, data that isn't base64, and one over the cap", () =>
    Effect.gen(function* () {
      expect(yield* failure(upload([{ name: "a.png" }]))).toBe("Each file needs path, or data (base64) and name.")
      expect(yield* failure(upload([{ name: "../a.png", data: "" }]))).toContain("isn't a file name")
      expect(yield* failure(upload([{ name: "a.png", data: "***" }]))).toBe("a.png's data isn't base64.")
      const big = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64")
      expect(yield* failure(upload([{ name: "a.mp4", data: big }]))).toMatch(/^a\.mp4 is .* MB; the limit is .* MB\.$/)
    }))

  it.effect("takes base64 without its = padding, refuses empty data, and measures data over the cap before decoding it", () =>
    Effect.gen(function* () {
      const sent: Array<[string, number]> = []
      yield* upload([{ name: "a.txt", data: "YWI" }]).pipe(Effect.provideService(McpBoard, board(sent)))
      expect(sent).toEqual([["a.txt", 2]])
      expect(yield* failure(upload([{ name: "a.png", data: "" }]))).toBe("a.png's data is empty: send the file's bytes as base64.")
      // Not base64 at all: only its length is looked at.
      expect(yield* failure(upload([{ name: "a.mp4", data: "*".repeat(MAX_ATTACHMENT_BYTES * 2) }]))).toMatch(/^a\.mp4 is .* MB; the limit is .* MB\.$/)
    }))
})

describe("TOOLS", () => {
  it("has 28 tools, each with a description and a name MCP accepts", () => {
    expect(TOOLS).toHaveLength(28)
    for (const tool of TOOLS) {
      expect(tool.name).toMatch(/^[a-z_]{1,64}$/)
      expect(tool.description.length).toBeGreaterThan(20)
    }
    expect(TOOLS.filter((t) => t.kind === "destructive").map((t) => t.name)).toEqual(["task_archive", "comment_delete", "label_archive", "column_delete", "doc_archive"])
  })
})

/** A connection the board closed before answering. */
const lost = { _tag: "RpcClientError", reason: { _tag: "SocketCloseError" } }

const task = (n: number, title = `Task ${n}`) =>
  ({ id: `t${n}`, key: `CEL-${n}`, title, version: 1, statusId: "s1", labelIds: [], milestoneId: null, priority: "none" })

/** The project CEL as `context` and `task.get` answer it, with one column. */
const names = { project: { id: "p", key: "CEL" }, statuses: [{ id: "s1", name: "Backlog", category: "backlog", deletedAt: null, hidden: false }], labels: [], milestones: [] }

/** Runs tool `name` on a fake board: `rpcs` answers each RPC, TaskActions is the real one over it. */
/** The fields of an RPC's payload the fake board reads. */
interface Payload {
  readonly id: string
  readonly key: string
  readonly title: string
}

const runTool = (name: string, input: unknown, rpcs: Record<string, (payload: Payload) => Effect.Effect<unknown, unknown>>) => {
  const client = Layer.succeed(CelloClient)({ context: () => Effect.succeed(names), ...rpcs } as never)
  return Effect.flatten(TOOLS.find((t) => t.name === name)!.decode(input)).pipe(
    Effect.provide(Layer.mergeAll(TaskActions.layer, Layer.succeed(McpBoard)(board([]))).pipe(Layer.provideMerge(client))),
  )
}

/** An RPC that answers the first `n` calls, then loses the connection. */
const answersThenDrops = (n: number, answer: (payload: Payload, call: number) => object) => {
  let calls = 0
  return (payload: Payload) => Effect.suspend(() => (++calls > n ? Effect.fail(lost) : Effect.succeed(answer(payload, calls))))
}

describe("a batch whose connection drops part-way", () => {
  it.effect("task_create reports the tasks it made, the one that may or may not exist, and the ones never tried", () =>
    Effect.gen(function* () {
      const reply = yield* runTool("task_create", { project: "CEL", items: ["A", "B", "C", "D", "E"].map((title) => ({ title })) }, {
        "task.create": answersThenDrops(2, (p, n) => ({ result: task(n + 1, p.title), seq: n })),
      })
      expect(reply.isError).toBe(true)
      expect(reply.data).toMatchObject({
        done: [{ key: "CEL-2", title: "A" }, { key: "CEL-3", title: "B" }],
        failed: { key: "C", message: `"C" may or may not have been created. Search for it before trying again.` },
        notRun: ["D", "E"],
      })
    }))

  it.effect("task_update and task_archive report what changed before the connection went", () =>
    Effect.gen(function* () {
      const get = ({ key }: Payload) => Effect.succeed({ ...names, task: task(Number(key.split("-")[1])) })
      const updated = yield* runTool("task_update", { items: [1, 2, 3].map((n) => ({ key: `CEL-${n}`, title: "x" })) }, {
        "task.get": get,
        "task.update": answersThenDrops(1, (p) => ({ result: { ...task(Number(p.id.slice(1))), title: "x", version: 2 }, seq: 1 })),
      })
      expect(updated.data).toMatchObject({ done: [{ key: "CEL-1" }], failed: { key: "CEL-2", message: expect.stringContaining("may or may not have changed") }, notRun: ["CEL-3"] })
      const archived = yield* runTool("task_archive", { keys: ["CEL-1", "CEL-2"] }, {
        "task.get": get,
        "task.archive": answersThenDrops(1, (p) => ({ result: task(Number(p.id.slice(1))), seq: 1 })),
      })
      expect(archived.data).toMatchObject({ done: [{ key: "CEL-1" }], failed: { key: "CEL-2" }, notRun: [] })
    }))

  it.effect("task_comment whose answer is lost says it may have gone in, rather than that the board can't be reached", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(runTool("task_comment", { key: "CEL-1", body: "Done" }, {
        "task.get": () => Effect.succeed({ ...names, task: task(1) }),
        "comment.add": () => Effect.fail(lost),
      }))
      expect(failure).toMatchObject({ _tag: "CliFailure", message: "CEL-1 may or may not have changed. Read it with task_get before trying again." })
    }))
})

describe("task_update", () => {
  it.effect("refuses an item whose only change is an empty list, before reading anything", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(runTool("task_update", { items: [{ key: "CEL-1", addLabels: [] }] }, {}))
      expect(failure).toMatchObject({ message: "Each item changes something besides its key." })
    }))
})

describe("doc_publish", () => {
  it.effect("answers the published page and its link even when the board goes away right after", () =>
    Effect.gen(function* () {
      let published = false
      const reply = yield* runTool("doc_publish", { body: "# Audit", project: "CEL" }, {
        "label.list": () => (published ? Effect.fail(lost) : Effect.succeed({ project: names.project, labels: [] })),
        "document.publish": () =>
          Effect.sync(() => {
            published = true
            return { result: { slug: "audit", kind: "page", title: "Audit", version: 1, createdAt: 1, updatedAt: 1, tasks: [] }, seq: 1 }
          }),
      })
      expect(reply.isError).toBeUndefined()
      expect(reply.text).toContain("http://127.0.0.1:4747/CEL/pages/audit")
      expect(reply.data).toMatchObject({ link: expect.stringMatching(/^cello:\/\//) })
    }))
})
