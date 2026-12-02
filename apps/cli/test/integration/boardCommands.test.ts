// CEL-244: what only the app could do before, as `cello` commands against a real server: columns, projects, a
// workspace, editing and deleting a comment, archiving and restoring tasks, a project's activity and a page's
// versions. Each shares its step with an MCP tool (packages/client/src/boardActions.ts).
import { newCommandId } from "@cello/client/client"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { connect } from "../../../server/test/integration/harness.ts"
import { cello, gitRepo } from "./cli.ts"

const claude = { CLAUDECODE: "1" }

/** Project CEL linked to a git repo, with CEL-1 "Sidebar" in Todo; `x` runs as Claude Code in the repo. */
const setup = Effect.gen(function* () {
  const dataDir = yield* tempDataDir
  const { port } = yield* startServer(dataDir)
  const repo = gitRepo(dataDir, "cello")
  const human = yield* connect(port)
  const snapshot = yield* human["snapshot.get"]({})
  const workspaceId = snapshot.workspaces[0]!.id
  const todo = snapshot.statuses.find((s) => s.name === "Todo")!
  const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL", repoPath: repo })
  yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Sidebar", statusId: todo.id })
  return { human, port, repo, x: cello({ port, env: claude, cwd: repo }), workspaceId }
})

const columnNames = (out: string) => out.split("\n").map((l) => l.split("  ")[0])

describe("cello column", () => {
  it.live("list, create in place, edit, and delete: one with tasks needs --move-to", () =>
    Effect.gen(function* () {
      const { x } = yield* setup
      expect(columnNames((yield* x("column", "list")).out)).toEqual(["Backlog", "Todo", "In Progress", "Done", "Canceled"])

      expect(yield* x("column", "create", "Review", "--after", "In Progress")).toEqual({ out: "Created column Review · Active", failure: null })
      expect(yield* x("column", "create", "Icebox", "--category", "backlog", "--hidden", "--before", "Backlog"))
        .toEqual({ out: "Created column Icebox · Backlog · hidden", failure: null })
      expect(columnNames((yield* x("column", "list")).out)).toEqual(["Icebox", "Backlog", "Todo", "In Progress", "Review", "Done", "Canceled"])
      expect((yield* x("column", "list")).out.split("\n")[0]).toMatch(/^Icebox +Backlog +hidden$/)
      expect((yield* x("column", "create", "review")).failure).toMatch(/review/i)
      expect((yield* x("column", "create", "Later", "--category", "someday")).failure)
        .toBe(`No kind "someday". Use backlog, unstarted, started, completed or canceled.`)

      expect(yield* x("column", "edit", "icebox", "--name", "Freezer", "--no-hidden")).toEqual({ out: "Updated column Freezer · Backlog", failure: null })
      expect(yield* x("column", "edit", "Freezer", "--no-hidden")).toEqual({ out: "Column Freezer is already like that.", failure: null })
      expect((yield* x("column", "edit", "Freezer")).failure).toBe(
        "Say what to change: --name, --color \"#3B82F6\", --category, --hidden or --no-hidden, --before or --after another column.",
      )
      expect((yield* x("column", "edit", "Nope", "--hidden")).failure).toMatch(/^No column named "Nope"\. Columns: /)
      // Placed by names the board would refuse by id.
      expect((yield* x("column", "edit", "Freezer", "--before", "freezer")).failure).toBe("Freezer can't go before or after itself.")
      expect((yield* x("column", "edit", "Freezer", "--after", "Done", "--before", "Todo")).failure).toBe(
        "Done must come before Todo: after names the column to its left, before the one to its right.",
      )

      expect((yield* x("column", "delete", "Todo")).failure).toBe("Todo has tasks: --move-to names the column they go to. Nothing was changed.")
      expect(yield* x("column", "delete", "Todo", "--move-to", "Review")).toEqual({ out: "Deleted column Todo; its tasks are in Review now.", failure: null })
      expect(JSON.parse((yield* x("task", "get", "CEL-1", "--json")).out).task.statusId).toBeDefined()
      expect((yield* x("task", "get", "CEL-1")).out).toContain("Status: Review")
      expect(yield* x("column", "delete", "Freezer")).toEqual({ out: "Deleted column Freezer", failure: null })
    }).pipe(Effect.scoped))
})

describe("cello project and cello workspace", () => {
  it.live("project create and edit; workspace create, and a name taken is refused", () =>
    Effect.gen(function* () {
      const { x, human } = yield* setup
      expect(yield* x("project", "create", "Thai Lookup", "--key", "THAI", "--description", "The dictionary"))
        .toEqual({ out: "Created project THAI · Thai Lookup (tasks THAI-1, THAI-2, …)", failure: null })
      expect((yield* x("project", "create", "Other", "--key", "THAI")).failure).toMatch(/THAI/)
      expect(yield* x("project", "edit", "--project", "THAI", "--name", "ThaiLookup", "--color", "#10B981"))
        .toEqual({ out: "Updated project THAI · ThaiLookup", failure: null })
      expect(yield* x("project", "edit", "--project", "THAI", "--name", "ThaiLookup")).toEqual({ out: "Project THAI is already like that.", failure: null })
      expect((yield* x("project", "edit", "--project", "THAI")).failure).toBe("Say what to change: --name, --color \"#3B82F6\", --description, or several.")
      const thai = (yield* human["snapshot.get"]({})).projects.find((p) => p.key === "THAI")!
      expect(thai).toMatchObject({ name: "ThaiLookup", color: "#10B981", description: "The dictionary", repoPath: null })

      expect(yield* x("workspace", "create", "Side projects")).toEqual({ out: "Created workspace Side projects", failure: null })
      expect((yield* x("workspace", "create", "side projects")).failure).toBe(`There's already a workspace named "Side projects".`)
      expect(yield* x("project", "create", "Garden", "--workspace", "side projects")).toMatchObject({ failure: null })
      const { workspaces, projects } = yield* human["snapshot.get"]({})
      const side = workspaces.find((w) => w.name === "Side projects")!
      expect((yield* human["snapshot.get"]({ scope: { workspaceId: side.id } })).projects.map((p) => p.name)).toEqual(["Garden"])
      expect(projects.map((p) => p.key)).not.toContain("GARDEN")
    }).pipe(Effect.scoped))
})

describe("cello comment", () => {
  it.live("edit and delete your own comment, by id or last; another's is refused", () =>
    Effect.gen(function* () {
      const { x, human } = yield* setup
      yield* x("task", "comment", "CEL-1", "First try")
      yield* x("task", "comment", "CEL-1", "Second try")
      const detail = JSON.parse((yield* x("task", "get", "CEL-1", "--json")).out)
      yield* human["comment.add"]({ commandId: newCommandId(), taskId: detail.task.id, body: "Lucas here" })
      const [first] = detail.comments as Array<{ id: string }>

      expect(yield* x("comment", "edit", "CEL-1", first!.id, "First, fixed")).toEqual({ out: `Edited your comment on CEL-1: "First, fixed"`, failure: null })
      expect(yield* x("comment", "edit", "CEL-1", first!.id, "First, fixed")).toEqual({ out: "Your comment on CEL-1 already says that.", failure: null })
      expect(yield* x("comment", "edit", "CEL-1", "last", "Second, fixed")).toEqual({ out: `Edited your comment on CEL-1: "Second, fixed"`, failure: null })
      const lucas = (JSON.parse((yield* x("task", "get", "CEL-1", "--json")).out).comments as Array<{ id: string }>).at(-1)!.id
      expect((yield* x("comment", "edit", "CEL-1", lucas, "Mine now")).failure).toBe("That comment is Lucas's: you can edit or delete only your own.")
      expect((yield* x("comment", "delete", "CEL-1", "nope")).failure).toBe("No comment nope on CEL-1. `cello task get CEL-1` shows each comment with its id.")

      expect(yield* x("comment", "delete", "CEL-1", "last")).toEqual({ out: `Deleted your comment on CEL-1: "Second, fixed"`, failure: null })
      const left = (JSON.parse((yield* x("task", "get", "CEL-1", "--json")).out).comments as Array<{ body: string }>).map((c) => c.body)
      expect(left).toEqual(["First, fixed", "Lucas here"])
    }).pipe(Effect.scoped))
})

describe("cello task archive and unarchive", () => {
  it.live("archive tasks, then bring them back", () =>
    Effect.gen(function* () {
      const { x } = yield* setup
      yield* x("task", "create", "Search")
      expect(yield* x("task", "archive", "CEL-1", "cel-2")).toEqual({ out: "Archived CEL-1  Sidebar\nArchived CEL-2  Search", failure: null })
      expect((yield* x("task", "list", "--status", "Todo")).out).not.toContain("CEL-1")
      expect(yield* x("task", "unarchive", "CEL-1")).toEqual({ out: "Restored CEL-1  Sidebar", failure: null })
      expect((yield* x("task", "list", "--status", "Todo")).out).toContain("CEL-1")
      expect((yield* x("task", "archive", "CEL-9")).failure).toMatch(/CEL-9/)
    }).pipe(Effect.scoped))
})

describe("cello activity", () => {
  it.live("the project's changes, newest first, a page at a time", () =>
    Effect.gen(function* () {
      const { x } = yield* setup
      yield* x("task", "create", "Search")
      yield* x("task", "move", "CEL-2", "Done")
      const out = (yield* x("activity")).out.split("\n")
      expect(out[0]).toMatch(/^just now +Claude Code +CEL-2 +/)
      expect(out.some((l) => /CEL-1/.test(l))).toBe(true)
      const page = (yield* x("activity", "--limit", "1")).out.split("\n")
      expect(page[0]).toMatch(/CEL-2/)
      expect(page.at(-1)).toMatch(/^More: cello activity --before \d+$/)
      const before = page.at(-1)!.split(" ").at(-1)!
      expect((yield* x("activity", "--limit", "1", "--before", before)).out).not.toBe((yield* x("activity", "--limit", "1")).out)
      expect(JSON.parse((yield* x("activity", "--json")).out).events.length).toBeGreaterThan(0)
    }).pipe(Effect.scoped))
})

describe("cello doc history", () => {
  it.live("a page's versions, newest first", () =>
    Effect.gen(function* () {
      const { port, repo } = yield* setup
      const x = cello({ port, env: claude, cwd: repo, stdin: "# Plan\n\nFirst." })
      yield* x("doc", "publish", "-", "--slug", "plan")
      const y = cello({ port, env: claude, cwd: repo, stdin: "# Plan v2\n\nSecond." })
      yield* y("doc", "publish", "-", "--slug", "plan")
      const out = (yield* x("doc", "history", "plan")).out.split("\n")
      expect(out).toHaveLength(2)
      expect(out[0]).toMatch(/^v2 +just now +Claude Code +Plan v2$/)
      expect(out[1]).toMatch(/^v1 +just now +Claude Code +Plan$/)
      expect((yield* x("doc", "history", "nope")).failure).toMatch(/nope/)
    }).pipe(Effect.scoped))
})
