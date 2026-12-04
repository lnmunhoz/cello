// CEL-239: `cello mcp`'s tools against a real temp board, through McpTest's in-memory client: what each tool
// answers (the CLI's text, the --json shape, cello:// links), and how failures come back as error results.
import { newCommandId } from "@cello/client/client"
import { localEndpoint } from "@cello/host/endpoint"
import { parseVersion } from "@cello/release/updates"
import { APP_VERSION } from "@cello/release/version"
import { registrations } from "@cello/mcp/server"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import * as fs from "node:fs"
import * as path from "node:path"
import { connect } from "../../../server/test/integration/harness.ts"
import { mcpBoardLayer } from "../../src/mcp.ts"
import { gitRepo, TEST_HOME } from "./cli.ts"

/** An MCP client on a fresh board with project CEL (linked to a git repo) holding CEL-1 "Sidebar", label ui, milestone M3. */
const setup = (options: { readonly inRepo?: boolean; readonly version?: string } = {}) =>
  Effect.gen(function* () {
    const dataDir = yield* tempDataDir
    const { port } = yield* startServer(dataDir)
    const human = yield* connect(port)
    const repo = gitRepo(dataDir, "cello")
    const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
    const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL", repoPath: repo })
    yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Sidebar" })
    yield* human["label.create"]({ commandId: newCommandId(), projectId: project.id, name: "ui", color: "#3B82F6" })
    yield* human["milestone.create"]({ commandId: newCommandId(), projectId: project.id, name: "M3" })
    const cwd = options.inRepo === false ? dataDir : repo
    const env = { HOME: TEST_HOME, CLAUDECODE: "1" }
    // Built in the test's scope: the board's socket stays open until the test ends.
    const board = yield* Layer.build(mcpBoardLayer(localEndpoint(port), { env, cwd, now: () => Date.now(), build: options.version === undefined ? undefined : { version: options.version, commit: null } }))
    const client = yield* McpTest.makeClient(registrations, { protocols: [McpProtocol.v2025_11_25] }).pipe(Effect.provide(board))
    const call = (name: string, args: Record<string, unknown> = {}) =>
      Effect.map(client.callTool({ name, arguments: args }), (result) => ({
        text: result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"),
        data: result.structuredContent as any,
        isError: result.isError === true,
      }))
    const ok = (name: string, args: Record<string, unknown> = {}) =>
      Effect.tap(call(name, args), (result) => Effect.sync(() => expect(result.isError, result.text).toBe(false)))
    return { client, call, ok, human, repo, dataDir, port, projectId: project.id }
  })

/** The version after this one: a CLI newer than the board. */
const NEXT_PATCH = (({ major, minor, patch }) => `${major}.${minor}.${patch + 1}`)(parseVersion(APP_VERSION)!)

/** A 1×1 PNG. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

describe("cello mcp", () => {
  it.live("lists the 28 tools with read, write and destructive hints", () =>
    Effect.gen(function* () {
      const { client } = yield* setup()
      const { tools } = yield* client.listTools()
      expect(tools.map((t) => t.name).sort()).toHaveLength(28)
      const hints = Object.fromEntries(tools.map((t) => [t.name, [t.annotations?.readOnlyHint, t.annotations?.destructiveHint]]))
      expect(hints["task_get"]).toEqual([true, false])
      expect(hints["task_create"]).toEqual([false, false])
      expect(hints["task_archive"]).toEqual([false, true])
    }).pipe(Effect.scoped))

  it.live("cello_context defaults to the working folder's project", () =>
    Effect.gen(function* () {
      const { call } = yield* setup()
      const result = yield* call("cello_context")
      expect(result.isError).toBe(false)
      expect(result.text).toContain("CEL")
      expect(result.data.project.key).toBe("CEL")
    }).pipe(Effect.scoped))

  it.live("serves the guide as cello://guide", () =>
    Effect.gen(function* () {
      const { client } = yield* setup()
      const { contents } = yield* client.readResource({ uri: "cello://guide" })
      expect((contents[0] as { text: string }).text).toContain("# The cello CLI")
    }).pipe(Effect.scoped))

  it.live("with no project here and none given, the error names the project keys", () =>
    Effect.gen(function* () {
      const { call, ok } = yield* setup({ inRepo: false })
      const result = yield* call("task_list")
      expect(result).toMatchObject({ isError: true, text: "No project here: pass project, one of CEL." })
      expect((yield* ok("task_list", { project: "CEL", column: "Backlog" })).text).toContain("CEL-1")
    }).pipe(Effect.scoped))

  it.live("input that doesn't fit the schema comes back as an error result", () =>
    Effect.gen(function* () {
      const { call } = yield* setup()
      const result = yield* call("task_create", { items: [{ title: "A", priority: "asap" }] })
      expect(result.isError).toBe(true)
      expect(result.text).toContain("task_create's input doesn't fit")
    }).pipe(Effect.scoped))

  it.live("a board older than this CLI answers reads, and refuses every write with a sentence saying to update it", () =>
    Effect.gen(function* () {
      const { call, ok } = yield* setup({ version: NEXT_PATCH })
      expect((yield* ok("task_list", { column: "Backlog" })).text).toContain("CEL-1")
      const refused = `This board runs Cello ${APP_VERSION}; update it to ${NEXT_PATCH} before the MCP tools can change the board.`
      for (const [tool, args] of [["task_create", { items: [{ title: "A" }] }], ["label_save", { name: "bug" }], ["doc_publish", { body: "# A" }]] as const) {
        expect(yield* call(tool, args)).toMatchObject({ isError: true, text: refused })
      }
      expect((yield* ok("task_list", { column: "Backlog" })).data.tasks).toHaveLength(1)
    }).pipe(Effect.scoped))

  it.live("task_create makes each task, with its cello:// link", () =>
    Effect.gen(function* () {
      const { ok } = yield* setup()
      const result = yield* ok("task_create", { items: [{ title: "Toolbar", labels: ["UI"], milestone: "m3", priority: "high" }, { title: "Footer" }] })
      expect(result.text).toContain("CEL-2")
      expect(result.text).toContain("cello://")
      expect(result.data).toMatchObject({ done: [{ key: "CEL-2" }, { key: "CEL-3" }] })
      const listed = yield* ok("task_list", { column: "Backlog", label: "ui" })
      expect(listed.data).toMatchObject({ tasks: [{ key: "CEL-2" }] })
      expect(listed.data.links["CEL-2"]).toMatch(/^cello:\/\//)
    }).pipe(Effect.scoped))

  it.live("a batch that fails partway reports done, failed and not run", () =>
    Effect.gen(function* () {
      const { call } = yield* setup()
      const result = yield* call("task_create", { items: [{ title: "A" }, { title: "  " }, { title: "C" }] })
      expect(result.isError).toBe(true)
      expect(result.data).toMatchObject({ done: [{ key: "CEL-2" }] })
      expect(result.data.failed).toMatchObject({ key: "  " })
      expect(result.data.notRun).toEqual(["C"])
      expect(result.text).toMatch(/Failed: [\s\S]*Not run: C/)
    }).pipe(Effect.scoped))

  it.live("a name that matches nothing is refused with the names to pick from, and nothing is written", () =>
    Effect.gen(function* () {
      const { call, ok } = yield* setup()
      const result = yield* call("task_create", { items: [{ title: "A", labels: ["uii"] }] })
      expect(result.isError).toBe(true)
      expect(result.text).toContain("uii")
      expect(result.text).toContain("ui")
      expect((yield* ok("task_list", { column: "Backlog" })).data.tasks).toHaveLength(1)
    }).pipe(Effect.scoped))

  it.live("task_update with the version task_get showed refuses a change made since", () =>
    Effect.gen(function* () {
      const { call, ok, human } = yield* setup()
      const got = yield* ok("task_get", { key: "CEL-1" })
      expect(got.text).toContain("Sidebar")
      expect(got.data.links["CEL-1"]).toMatch(/^cello:\/\//)
      const version = got.data.task.version
      yield* human["task.update"]({ commandId: newCommandId(), id: got.data.task.id, expectedVersion: version, title: "Sidebar v2" })
      const stale = yield* call("task_update", { items: [{ key: "CEL-1", version, title: "Mine" }] })
      expect(stale.isError).toBe(true)
      expect(stale.text).toBe("Failed: CEL-1 was changed by Lucas since you read it; read it again.")
      const fresh = yield* ok("task_update", { items: [{ key: "cel-1", version: version + 1, column: "Todo", addLabels: ["ui"] }] })
      expect(fresh.data.done[0].key).toBe("CEL-1")
      expect((yield* human["task.get"]({ key: "CEL-1" })).task.title).toBe("Sidebar v2")
      expect((yield* call("task_update", { items: [{ key: "CEL-1" }] })).text).toBe("Each item changes something besides its key.")
    }).pipe(Effect.scoped))

  it.live("task_comment uploads a base64 file and a file by path; task_react answers the human's comment", () =>
    Effect.gen(function* () {
      const { ok, call, human, repo } = yield* setup()
      fs.writeFileSync(path.join(repo, "local.png"), Buffer.from(PNG, "base64"))
      const commented = yield* ok("task_comment", {
        key: "CEL-1",
        body: "Done: ![a](shot.png) ![b](local.png)",
        files: [{ name: "shot.png", data: PNG }, { path: "local.png" }],
      })
      expect(commented.text).toContain("CEL-1")
      const { comments, task } = yield* human["task.get"]({ key: "CEL-1" })
      expect(comments[0]!.attachments).toHaveLength(2)
      yield* human["comment.add"]({ commandId: newCommandId(), taskId: task.id, body: "go ahead" })
      const reacted = yield* ok("task_react", { key: "CEL-1", comment: "last", emoji: "👍" })
      expect(reacted.text).toContain("👍")
      const missing = yield* call("task_comment", { key: "CEL-1", files: [{ path: "nope.png" }] })
      expect(missing).toMatchObject({ isError: true, text: `There's no file at ${path.join(repo, "nope.png")}.` })
      const unsafe = yield* call("task_comment", { key: "CEL-1", files: [{ name: "../x.png", data: PNG }] })
      expect(unsafe).toMatchObject({ isError: true, text: `"../x.png" isn't a file name: give just the name, like shot.png.` })
    }).pipe(Effect.scoped))

  it.live("cello_search, cello_related and task_archive", () =>
    Effect.gen(function* () {
      const { ok } = yield* setup()
      yield* ok("task_create", { items: [{ title: "Sidebar toggle", parent: "CEL-1" }] })
      const found = yield* ok("cello_search", { query: "sidebar" })
      expect(found.text).toContain("CEL-1")
      expect(found.data.links["CEL-1"]).toMatch(/^cello:\/\//)
      const related = yield* ok("cello_related", { key: "CEL-1" })
      expect(related.text).toContain("CEL-2")
      const archived = yield* ok("task_archive", { keys: ["CEL-2"] })
      expect(archived.text).toContain("Archived CEL-2")
    }).pipe(Effect.scoped))

  it.live("labels: list, save (make, then change) and archive", () =>
    Effect.gen(function* () {
      const { ok } = yield* setup()
      expect((yield* ok("label_save", { name: "bug", group: "kind" })).text).toContain("Created label")
      expect((yield* ok("label_save", { name: "BUG", color: "#EF4444" })).text).toContain("bug")
      expect((yield* ok("label_list")).text).toContain("bug")
      expect((yield* ok("label_archive", { name: "bug" })).text).toContain("bug")
    }).pipe(Effect.scoped))

  it.live("hints name the tools and fields, not the CLI's commands and flags", () =>
    Effect.gen(function* () {
      const { call } = yield* setup()
      expect((yield* call("label_save", { name: "bug", color: "blue" })).text).toBe("color must be a colour like #3B82F6.")
      expect((yield* call("label_archive", { name: "nope" })).text).toMatch(/ label_list shows them all\.$/)
      expect((yield* call("task_react", { key: "CEL-1", comment: "01NOPE", emoji: "👍" })).text).toBe(
        "No comment 01NOPE on CEL-1. task_get CEL-1 shows each comment with its id.",
      )
    }).pipe(Effect.scoped))

  it.live("milestones: list, save (make, then change), show and close", () =>
    Effect.gen(function* () {
      const { ok } = yield* setup()
      expect((yield* ok("milestone_save", { name: "M4", goal: "Ship MCP", due: "2027-01-31" })).text).toContain("M4")
      expect((yield* ok("milestone_save", { name: "m4", before: "M3" })).text).toContain("M4")
      expect((yield* ok("milestone_list")).text).toMatch(/M4[\s\S]*M3/)
      expect((yield* ok("milestone_list", { name: "M4" })).text).toContain("Ship MCP")
      expect((yield* ok("milestone_close", { name: "M4" })).text).toContain("M4")
    }).pipe(Effect.scoped))

  it.live("docs: publish with an image, list, get and archive", () =>
    Effect.gen(function* () {
      const { ok } = yield* setup()
      const published = yield* ok("doc_publish", { body: "# Audit\n\nAll good.\n\n![shot](shot.png)", tasks: ["CEL-1"], files: [{ name: "shot.png", data: PNG }] })
      expect(published.data.link).toMatch(/^cello:\/\//)
      const slug = published.data.result.slug
      expect((yield* ok("doc_list")).text).toContain("Audit")
      const got = yield* ok("doc_get", { slug })
      expect(got.text).toContain("All good.")
      expect(got.text).not.toContain("](shot.png)")
      expect((yield* ok("doc_archive", { slug })).text).toContain("cello://")
    }).pipe(Effect.scoped))

  it.live("columns: save (make, then change), and delete: one with tasks needs moveTo (CEL-244)", () =>
    Effect.gen(function* () {
      const { ok, call } = yield* setup()
      expect((yield* ok("column_save", { name: "Review", after: "In Progress" })).text).toBe("Created column Review · Active")
      expect((yield* ok("column_save", { name: "review", hidden: true, rename: "QA" })).text).toBe("Updated column QA · Active · hidden")
      expect((yield* ok("cello_context")).text).toMatch(/hidden: .*QA/)
      expect((yield* call("column_delete", { name: "Backlog" }))).toEqual({
        text: "Backlog has tasks: moveTo names the column they go to. Nothing was changed.",
        data: undefined,
        isError: true,
      })
      expect((yield* ok("column_delete", { name: "Backlog", moveTo: "QA" })).text).toBe("Deleted column Backlog; its tasks are in QA now.")
      expect((yield* call("column_save", { name: "Later", category: "someday" })).isError).toBe(true)
    }).pipe(Effect.scoped))

  it.live("projects and workspaces: project_save makes one without project, changes the one named with it; workspace_save (CEL-244)", () =>
    Effect.gen(function* () {
      const { ok, call } = yield* setup()
      expect((yield* ok("workspace_save", { name: "Side" })).text).toBe("Created workspace Side")
      expect((yield* call("workspace_save", { name: "side" })).text).toBe(`There's already a workspace named "Side".`)
      expect((yield* ok("project_save", { name: "Garden", key: "GDN", workspace: "Side" })).text).toBe("Created project GDN · Garden (tasks GDN-1, GDN-2, …)")
      expect((yield* ok("project_save", { project: "GDN", description: "Veg", name: "Gardening" })).text).toBe("Updated project GDN · Gardening")
      expect((yield* call("project_save", { project: "GDN", key: "GRD" })).text).toBe("key and workspace are a new project's: leave project out to make one.")
      expect((yield* call("project_save", {})).text).toBe("Give name to make a project, or project to change one.")
    }).pipe(Effect.scoped))

  it.live("comments: comment_update and comment_delete, your own only (CEL-244)", () =>
    Effect.gen(function* () {
      const { ok, call, human } = yield* setup()
      yield* ok("task_comment", { key: "CEL-1", body: "Draft" })
      expect((yield* ok("comment_update", { key: "CEL-1", comment: "last", body: "Final" })).text.split("\n")[0]).toBe(`Edited your comment on CEL-1: "Final"`)
      const detail = yield* human["task.get"]({ key: "CEL-1" })
      yield* human["comment.add"]({ commandId: newCommandId(), taskId: detail.task.id, body: "Lucas here" })
      const lucas = (yield* human["task.get"]({ key: "CEL-1" })).comments.at(-1)!.id
      expect((yield* call("comment_delete", { key: "CEL-1", comment: lucas })).text).toBe("That comment is Lucas's: you can edit or delete only your own.")
      expect((yield* ok("comment_delete", { key: "CEL-1", comment: "last" })).text.split("\n")[0]).toBe(`Deleted your comment on CEL-1: "Final"`)
      expect((yield* human["task.get"]({ key: "CEL-1" })).comments.map((c) => c.body)).toEqual(["Lucas here"])
    }).pipe(Effect.scoped))

  it.live("task_unarchive brings back what task_archive took; activity_list and doc_list's versions (CEL-244)", () =>
    Effect.gen(function* () {
      const { ok } = yield* setup()
      yield* ok("task_archive", { keys: ["CEL-1"] })
      const restored = yield* ok("task_unarchive", { keys: ["CEL-1"] })
      expect(restored.text).toContain("Restored CEL-1")
      expect(restored.data.done[0].link).toMatch(/^cello:\/\//)
      const activity = yield* ok("activity_list", { limit: 1 })
      expect(activity.text).toMatch(/CEL-1/)
      expect(activity.text.split("\n").at(-1)).toMatch(/^More: activity_list with before \d+$/)
      expect(activity.data.links["CEL-1"]).toMatch(/^cello:\/\//)
      yield* ok("doc_publish", { body: "# Plan\n\nOne.", slug: "plan" })
      yield* ok("doc_publish", { body: "# Plan v2\n\nTwo.", slug: "plan" })
      const history = yield* ok("doc_list", { slug: "plan" })
      expect(history.text.split("\n").map((l) => l.split("  ")[0])).toEqual(["v2", "v1"])
      expect(history.data.versions).toHaveLength(2)
    }).pipe(Effect.scoped))
})
