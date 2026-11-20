// `cello related` against a real server (CEL-215): an agent sees what is linked to a task (its subtasks, the
// tasks and comments that name it, its pages, questions and packets), what's two steps away with --depth 2,
// the same as JSON for scripts, and links that follow an edit. A task that isn't there and a depth that
// isn't 1 or 2 say what to do.
import * as fs from "node:fs"
import * as path from "node:path"
import { newCommandId } from "@cello/client/client"
import { TaskGraph } from "@cello/contract/links"
import { writeText } from "@cello/server/testing/media"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { connect } from "../../../server/test/integration/harness.ts"
import { cello, gitRepo } from "./cli.ts"

const claude = { CLAUDE_CODE_SESSION_ID: "2fd0505c-417a-4167-acfe-2d66080fcae0", CLAUDE_PID: String(process.pid) }

const setup = Effect.gen(function* () {
  const dataDir = yield* tempDataDir
  const { port } = yield* startServer(dataDir)
  const repo = gitRepo(dataDir, "cello")
  const human = yield* connect(port)
  const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
  yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL", repoPath: repo })
  return { agent: cello({ port, env: claude, cwd: repo }), repo }
})

/** CEL-1 with a subtask, a task and a comment naming it, a page also linked to CEL-4, and a packet with a PR link. */
const board = Effect.gen(function* () {
  const { agent, repo } = yield* setup
  yield* agent("task", "create", "Root")
  yield* agent("task", "create", "Child", "--parent", "CEL-1")
  yield* agent("task", "create", "Names the root", "--description", "Needs CEL-1.")
  yield* agent("task", "create", "Four")
  yield* agent("task", "comment", "CEL-3", "Also CEL-1.")
  fs.writeFileSync(path.join(repo, "plan.md"), "# Plan\n\nStart with CEL-1.\n")
  yield* agent("doc", "publish", "plan.md", "--task", "CEL-1", "--task", "CEL-4")
  yield* agent("task", "claim", "CEL-1")
  writeText(repo, "vitest.log", "Tests  12 passed (12)")
  const submitted = yield* agent(
    "task", "submit", "CEL-1", "--summary", "Links done", "--step", "Run it", "--attach", "vitest.log",
    "--link", "https://github.com/lnmunhoz/cello/pull/9",
  )
  expect(submitted.failure).toBeNull()
  return { agent }
})

describe("cello related", () => {
  it.live("prints what is linked to a task under headings, and two steps away with --depth 2", () =>
    Effect.gen(function* () {
      const { agent } = yield* board
      const one = yield* agent("related", "CEL-1")
      expect(one.failure).toBeNull()
      expect(one.out.split("\n")).toEqual([
        "CEL-1  In Review  Root",
        "Subtasks (1)",
        "  CEL-2  Todo  Child",
        "Mentioned by (1)",
        "  CEL-3  Todo  Names the root  in the description and a comment",
        "Pages (1)",
        "  plan  page  Plan  linked",
        "Review packets (1)",
        "  open  Links done  just now",
        "        https://github.com/lnmunhoz/cello/pull/9",
      ])

      const two = yield* agent("related", "CEL-1", "--depth", "2")
      expect(two.out.split("\n").slice(-2)).toEqual(["Two steps away (1)", "  CEL-4  Todo  Four  through plan"])
      expect(two.out.split("\n").slice(0, -2)).toEqual(one.out.split("\n"))

      // From the other end: CEL-2 sees its parent; a task nothing links to says so.
      expect((yield* agent("related", "CEL-2")).out.split("\n")).toEqual(["CEL-2  Todo  Child", "Parent", "  CEL-1  In Review  Root"])
      yield* agent("task", "create", "Alone")
      expect((yield* agent("related", "CEL-5")).out).toBe("CEL-5  Todo  Alone\n\nNothing links to CEL-5 yet.")
    }).pipe(Effect.scoped))

  it.live("--json is the graph the board draws: nodes and edges that decode as a TaskGraph", () =>
    Effect.gen(function* () {
      const { agent } = yield* board
      const printed = yield* agent("related", "CEL-1", "--json")
      expect(printed.failure).toBeNull()
      const graph = Schema.decodeUnknownSync(TaskGraph)(JSON.parse(printed.out))
      expect(graph).toMatchObject({ depth: 1, truncated: false })
      expect(graph.nodes[0]).toMatchObject({ id: graph.root, type: "task", key: "CEL-1", depth: 0 })
      expect(graph.nodes.map((n) => n.type)).toEqual(["task", "task", "task", "document", "packet", "url"])
      expect(graph.edges.map((e) => e.kind)).toEqual(["link", "mention", "packet", "page", "subtask"])
      expect(JSON.parse((yield* agent("related", "CEL-1", "--depth", "2", "--json")).out).nodes).toHaveLength(7)
    }).pipe(Effect.scoped))

  it.live("links follow an edit: take the key out of a description and the task is no longer mentioned by it", () =>
    Effect.gen(function* () {
      const { agent } = yield* board
      expect((yield* agent("related", "CEL-1")).out).toContain("CEL-3  Todo  Names the root  in the description and a comment")
      yield* agent("task", "edit", "CEL-3", "--description", "No longer about it.")
      expect((yield* agent("related", "CEL-1")).out).toContain("CEL-3  Todo  Names the root  in a comment")
      yield* agent("task", "comment", "CEL-3", "Never mind.")
      yield* agent("task", "edit", "CEL-3", "--title", "Renamed")
      expect((yield* agent("related", "CEL-1")).out).toContain("  CEL-3  Todo  Renamed  in a comment")
    }).pipe(Effect.scoped))

  it.live("a task that isn't there and a depth that isn't 1 or 2 say what to do", () =>
    Effect.gen(function* () {
      const { agent } = yield* setup
      yield* agent("task", "create", "Root")
      expect((yield* agent("related", "CEL-99")).failure).toBe("No task CEL-99. Run `cello task list` to see open tasks.")
      expect((yield* agent("related", "CEL-1", "--depth", "3")).failure).toBe("Depth is 1 or 2 steps out, not 3.")
      expect((yield* agent("related", "CEL-1", "--depth", "0")).failure).toBe("Depth is 1 or 2 steps out, not 0.")
    }).pipe(Effect.scoped))
})
