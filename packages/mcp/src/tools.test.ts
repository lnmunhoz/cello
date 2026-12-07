import { CelloClient } from "@cello/client/client"
import type { CliFailure } from "@cello/client/output/errors"
import { TaskActions } from "@cello/client/TaskActions"
import { MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { LocalFiles, McpBoard, ToolCall } from "./McpBoard.ts"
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

/** The fields of an RPC's payload the fake board reads. */
interface Payload {
  readonly id: string
  readonly key: string
  readonly title: string
  readonly [field: string]: unknown
}

type Rpcs = Record<string, (payload: Payload) => Effect.Effect<unknown, unknown>>

/** Where a call runs: the board's fields (Cello chat's workspace, its caps), and chat's tool call. */
interface Where {
  readonly board?: Partial<McpBoard["Service"]>
  readonly call?: { readonly baseId: string; readonly signal: AbortSignal | undefined }
}

/** Runs tool `name` on a fake board: `rpcs` answers each RPC, TaskActions is the real one over it. */
const runTool = (name: string, input: unknown, rpcs: Rpcs, where: Where = {}) => {
  const client = Layer.succeed(CelloClient)({ context: () => Effect.succeed(names), ...rpcs } as never)
  const run = Effect.flatten(TOOLS.find((t) => t.name === name)!.decode(input)).pipe(
    Effect.provide(Layer.mergeAll(TaskActions.layer, Layer.succeed(McpBoard)({ ...board([]), ...where.board })).pipe(Layer.provideMerge(client))),
  )
  return where.call === undefined ? run : Effect.provideService(run, ToolCall, where.call)
}

/** An RPC that records each payload it gets, then answers `answer`. */
const recording = (sent: Payload[], answer: (payload: Payload) => object = () => ({ result: {}, seq: 1 })) => (payload: Payload) =>
  Effect.sync(() => (sent.push(payload), answer(payload)))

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

  it.effect("task_comment whose answer is lost says it may have gone in, rather than that the board can't be reached, and keeps the id it sent", () =>
    Effect.gen(function* () {
      const reply = yield* runTool("task_comment", { key: "CEL-1", body: "Done" }, {
        "task.get": () => Effect.succeed({ ...names, task: task(1) }),
        "comment.add": () => Effect.fail(lost),
      }, { call: { baseId: "chat:s:tu1", signal: undefined } })
      expect(reply.isError).toBe(true)
      expect(reply.data).toMatchObject({ done: [], failed: { key: "CEL-1", message: "CEL-1 may or may not have changed. Read it with task_get before trying again." } })
      expect(reply.batch?.commandIds).toEqual(["chat:s:tu1:0:comment"])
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
      // Cello chat's row links to the page it made, and the docked board opens it (CEL-254).
      expect(reply.ref).toEqual({ kind: "doc", projectKey: "CEL", slug: "audit", name: "Audit", created: true })
    }))

  it.effect("publishing to a page that's there already updates it, so its ref isn't a new page", () =>
    Effect.gen(function* () {
      const reply = yield* runTool("doc_publish", { body: "# Audit", project: "CEL", slug: "audit" }, {
        "label.list": () => Effect.succeed({ project: names.project, labels: [] }),
        "document.publish": () =>
          Effect.succeed({ result: { slug: "audit", kind: "page", title: "Audit", version: 2, createdAt: 1, updatedAt: 2, tasks: [] }, seq: 2 }),
      })
      expect(reply.ref).toMatchObject({ kind: "doc", slug: "audit", created: false })
    }))
})

describe("task_comment", () => {
  it.effect("stopped before it ran says so and sends nothing: no ok, no Commented on", () =>
    Effect.gen(function* () {
      const sent: Payload[] = []
      const stop = new AbortController()
      stop.abort()
      const reply = yield* runTool("task_comment", { key: "CEL-1", body: "Done" }, {
        "task.get": () => Effect.succeed({ ...names, task: task(1) }),
        "comment.add": recording(sent),
      }, { call: { baseId: "chat:s:tu1", signal: stop.signal } })
      expect(sent).toEqual([])
      expect(reply.isError).toBe(true)
      expect(reply.batch).toMatchObject({ ok: false, items: { done: [], failed: null, notRun: ["CEL-1"] } })
    }))
})

describe("refused before anything is read (Cello chat asks before its card)", () => {
  const refusal = (name: string, input: unknown) => TOOLS.find((t) => t.name === name)!.refusal(input)

  it("task_comment with nothing to say, project_save with nothing to change, a task_update item with no change", () => {
    expect(refusal("task_comment", { key: "CEL-1", body: "  " })).toBe("Say something: give body, files, or both.")
    expect(refusal("task_comment", { key: "CEL-1", body: "Hi" })).toBeNull()
    expect(refusal("project_save", {})).toBe("Give name to make a project, or project to change one.")
    expect(refusal("project_save", { project: "CEL" })).toBe("Say what to change: name, color, description, or several.")
    expect(refusal("project_save", { project: "CEL", key: "X" })).toBe("key and workspace are a new project's: leave project out to make one.")
    expect(refusal("project_save", { project: "CEL", color: "#000000" })).toBeNull()
    expect(refusal("task_update", { items: [{ key: "CEL-1", title: "x" }, { key: "CEL-2", version: 3 }] })).toBe("Each item changes something besides its key.")
    expect(refusal("task_update", { items: [{ key: "CEL-1", title: "x" }] })).toBeNull()
  })

  it.effect("the run refuses the same, before any RPC", () =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(runTool("project_save", { project: "CEL" }, {}))).toMatchObject({ message: "Say what to change: name, color, description, or several." })
      expect(yield* Effect.flip(runTool("task_comment", { key: "CEL-1" }, {}))).toMatchObject({ message: "Say something: give body, files, or both." })
    }))
})

describe("a write that isn't a task batch, from Cello chat", () => {
  const milestones = { project: names.project, milestones: [] }

  it.effect("takes its command id from the tool call, so a replay writes nothing twice", () =>
    Effect.gen(function* () {
      const sent: Payload[] = []
      const reply = yield* runTool("milestone_save", { project: "CEL", name: "Beta" }, {
        "label.list": () => Effect.succeed({ project: names.project, labels: [] }),
        "milestone.list": () => Effect.succeed(milestones),
        "milestone.create": recording(sent, () => ({ result: { id: "m1", name: "Beta", state: "open", targetDate: null, goal: "" }, seq: 1 })),
      }, { call: { baseId: "chat:s:tu1", signal: undefined } })
      expect(sent.map((p) => p["commandId"])).toEqual(["chat:s:tu1:milestone.create"])
      // What it made, for Cello chat's row and docked board (CEL-254).
      expect(reply.ref).toEqual({ kind: "milestone", id: "m1", projectKey: "CEL", name: "Beta", created: true })
    }))

  it.effect("stopped after its reads, writes nothing and says so", () =>
    Effect.gen(function* () {
      const sent: Payload[] = []
      const stop = new AbortController()
      const failure = yield* Effect.flip(runTool("milestone_save", { project: "CEL", name: "Beta" }, {
        "label.list": () => Effect.succeed({ project: names.project, labels: [] }),
        "milestone.list": () => Effect.sync(() => (stop.abort(), milestones)),
        "milestone.create": recording(sent),
      }, { call: { baseId: "chat:s:tu1", signal: stop.signal } }))
      expect(sent).toEqual([])
      expect(failure).toMatchObject({ message: "Stopped before it ran: nothing was changed." })
    }))
})

describe("project_save", () => {
  it.effect("a new project whose description fails says it was made, so it isn't made twice", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(runTool("project_save", { name: "Docs", description: "All the docs" }, {
        "snapshot.get": () => Effect.succeed({ workspaces: [{ id: "w1", name: "Personal" }] }),
        "project.create": () => Effect.succeed({ result: { id: "p2", key: "DOCS", name: "Docs" }, seq: 1 }),
        "project.update": () => Effect.fail(lost),
      }))
      expect(failure).toMatchObject({
        message: "Created project DOCS · Docs, but setting its description failed: Can't reach the Cello server. Don't create it again: edit DOCS to set it.",
      })
    }))
})

describe("Cello chat's workspace and caps", () => {
  const snapshot = { projects: [{ key: "CEL", archivedAt: null }, { key: "OLD", archivedAt: 5 }], statuses: [] }

  it.effect("with no project, a call lists the workspace's live projects, and cello_search searches the workspace", () =>
    Effect.gen(function* () {
      const asked: Payload[] = []
      const failure = yield* Effect.flip(runTool("task_list", {}, { "snapshot.get": recording(asked, () => snapshot) }, { board: { workspaceId: "w2" } }))
      expect(failure).toMatchObject({ message: "No project here: pass project, one of CEL." })
      expect(asked).toEqual([{ scope: { workspaceId: "w2" } }])
      const searched: Payload[] = []
      yield* runTool("cello_search", { query: "dark" }, { "search.query": recording(searched, () => ({ query: "dark", terms: [], key: null, jump: null, groups: [] })) }, {
        board: { workspaceId: "w2" },
      })
      expect(searched).toEqual([{ query: "dark", limit: 5, workspaceId: "w2" }])
      // Over MCP, with neither: which project to search.
      expect(yield* Effect.flip(runTool("cello_search", { query: "dark" }, { "snapshot.get": () => Effect.succeed(snapshot) }))).toMatchObject({
        message: "No project here: pass project, one of CEL.",
      })
    }))

  it.effect("column_save on All projects makes the column in chat's workspace", () =>
    Effect.gen(function* () {
      const sent: Payload[] = []
      const column = { id: "s9", name: "QA", category: "active", deletedAt: null, hidden: false }
      yield* runTool("column_save", { name: "QA", color: "#000000" }, {
        "snapshot.get": () => Effect.succeed({ statuses: names.statuses }),
        "status.create": recording(sent, () => ({ result: column, seq: 1 })),
      }, { board: { workspaceId: "w2" } })
      expect(sent).toMatchObject([{ workspaceId: "w2", name: "QA" }])
    }))

  it.effect("task_list lists 25 at most unless asked; task_get and doc_get cut long text and say so", () =>
    Effect.gen(function* () {
      const caps = { tasks: 25, description: 10, comment: 5, doc: 8 }
      const tasks = Array.from({ length: 30 }, (_, i) => task(i + 1))
      const list = { "task.list": () => Effect.succeed({ ...names, tasks }) }
      expect((yield* runTool("task_list", { project: "CEL" }, list, { board: { readCaps: caps } })).data).toMatchObject({ total: 30, truncated: true })
      expect((yield* runTool("task_list", { project: "CEL", limit: 30 }, list, { board: { readCaps: caps } })).data).toMatchObject({ truncated: false })
      expect((yield* runTool("task_list", { project: "CEL" }, list)).data).toMatchObject({ truncated: false })
      const detail = { ...names, actors: [], documents: [], history: [], task: { ...task(1), description: "a".repeat(30) }, comments: [{ id: "c1", actorId: "a", body: "hello world", createdAt: 1, deletedAt: null, reactions: [] }] }
      const got = yield* runTool("task_get", { key: "CEL-1" }, { "task.get": () => Effect.succeed(detail) }, { board: { readCaps: caps } })
      expect(got.data).toMatchObject({ truncated: true, task: { description: `${"a".repeat(10)}…` }, comments: [{ body: "hello…" }] })
      expect(got.text).toContain("Cut short here")
      const doc = { id: "d1", slug: "audit", kind: "page", title: "Audit", body: "# Audit and more", version: 1 }
      const read = yield* runTool("doc_get", { project: "CEL", slug: "audit" }, {
        "label.list": () => Effect.succeed({ project: names.project, labels: [] }),
        "document.get": () => Effect.succeed(doc),
      }, { board: { readCaps: caps } })
      expect(read.data).toMatchObject({ truncated: true, body: "# Audit …" })
      // Over MCP, all of it.
      const whole = yield* runTool("doc_get", { project: "CEL", slug: "audit" }, {
        "label.list": () => Effect.succeed({ project: names.project, labels: [] }),
        "document.get": () => Effect.succeed(doc),
      })
      expect(whole.text).toBe("# Audit and more")
    }))
})
