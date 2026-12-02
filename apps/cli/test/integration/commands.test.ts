// Test 8: every command against a real server, with text and --json output. Each change records where it
// came from: the tool the CLI ran in (CEL-232). One server serves the whole file, each test with its own
// project: a server per test outlasted Vitest's 5 s on a loaded machine (CEL-121).
import * as fs from "node:fs"
import * as path from "node:path"
import { newCommandId } from "@cello/client/client"
import { writePng, writeSparse } from "@cello/server/testing/media"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { beforeAll, describe, expect, it } from "@effect/vitest"
import { APP_VERSION } from "@cello/release/version"
import * as Effect from "effect/Effect"
import { connect } from "../../../server/test/integration/harness.ts"
import { cello, gitRepo } from "./cli.ts"

interface SharedServer {
  readonly port: number
  readonly dataDir: string
  readonly human: Effect.Success<ReturnType<typeof connect>>
}
let server: SharedServer
beforeAll(() =>
  Effect.gen(function* () {
    const dataDir = yield* tempDataDir
    const { port } = yield* startServer(dataDir)
    server = { port, dataDir, human: yield* connect(port) }
  })
)

let projects = 0

/** A project of its own (CELA, CELB, …) linked to a git repo, with a "cli" label, set up by the human; an agent in Claude Code. */
const setup = Effect.gen(function* () {
  const { port, dataDir, human } = server
  const key = `CEL${String.fromCharCode(65 + projects++)}`
  const repo = gitRepo(dataDir, key.toLowerCase())
  const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
  const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key, repoPath: repo })
  yield* human["label.create"]({ commandId: newCommandId(), projectId: project.id, name: "cli", color: "#26B5CE" })
  const claude = { CLAUDE_CODE_SESSION_ID: "2fd0505c-1111", CLAUDE_CODE_ENTRYPOINT: "cli" }
  return {
    port,
    repo,
    key,
    human,
    project,
    claude,
    agent: cello({ port, env: claude, cwd: path.join(repo, "src") }),
    /** The CLI run from a plain terminal. */
    shell: cello({ port, cwd: repo }),
    /** The agent, with `stdin` piped in. */
    piped: (stdin: string) => cello({ port, env: claude, cwd: repo, stdin }),
  }
})

const json = <T = any>(output: { out: string; failure: string | null }): T => {
  expect(output.failure).toBeNull()
  return JSON.parse(output.out) as T
}

describe("cello commands against a real server", () => {
  it.live("create, from arguments and from stdin, in text and --json", () =>
    Effect.gen(function* () {
      const { agent, piped, key } = yield* setup
      expect(yield* agent("task", "create", "Write the CLI", "--label", "cli", "--priority", "high", "--description", "All commands"))
        .toEqual({ out: `Created ${key}-1  Backlog  Write the CLI`, failure: null })
      const second = json(yield* piped("Described\nfrom stdin")("task", "create", "From stdin", "--body-file", "-", "--status", "backlog", "--json"))
      expect(second.result).toMatchObject({ key: `${key}-2`, title: "From stdin", description: "Described\nfrom stdin" })
    }).pipe(Effect.scoped))

  it.live("list: open tasks, by --status, as --json", () =>
    Effect.gen(function* () {
      const { agent, key } = yield* setup
      yield* agent("task", "create", "Write the CLI", "--status", "todo")
      yield* agent("task", "create", "From stdin")
      expect((yield* agent("task", "list")).out).toBe(`${key}-1  Todo  Write the CLI`)
      expect((yield* agent("task", "list", "--status", "Backlog")).out).toBe(`${key}-2  Backlog  From stdin`)
      expect(json<{ tasks: Array<{ key: string }> }>(yield* agent("task", "list", "--json")).tasks.map((t) => t.key)).toEqual([`${key}-1`])
    }).pipe(Effect.scoped))

  it.live("comment, from an argument and from stdin", () =>
    Effect.gen(function* () {
      const { agent, piped, key } = yield* setup
      yield* agent("task", "create", "Write the CLI")
      expect(yield* agent("task", "comment", `${key}-1`, "Halfway there")).toEqual({ out: `Commented on ${key}-1`, failure: null })
      const fromStdin = piped("## Notes\n\nFrom a heredoc")
      expect(json(yield* fromStdin("task", "comment", `${key}-1`, "--body-file", "-", "--json")).result.body).toBe("## Notes\n\nFrom a heredoc")
    }).pipe(Effect.scoped))

  it.live("comment --attach uploads each image to the board and the comment carries it; a missing file fails before anything is sent", () =>
    Effect.gen(function* () {
      const { agent, key, repo } = yield* setup
      yield* agent("task", "create", "Write the CLI")
      const shot = writePng(path.join(repo, "src"), "empty.png")
      expect(yield* agent("task", "comment", `${key}-1`, "The empty state", "--attach", "empty.png")).toEqual({ out: `Commented on ${key}-1 with 1 image`, failure: null })
      const [comment] = json(yield* agent("task", "get", `${key}-1`, "--json")).comments
      expect(comment.attachments).toMatchObject([{ name: "empty.png", kind: "image" }])
      const served = yield* Effect.promise(() => fetch(`http://127.0.0.1:${server.port}/attachments/${comment.attachments[0].id}`).then((r) => r.arrayBuffer()))
      expect(Buffer.from(served).equals(fs.readFileSync(shot))).toBe(true)
      expect((yield* agent("task", "comment", `${key}-1`, "Gone", "--attach", "gone.png")).failure).toBe(`There's no file at ${path.join(repo, "src", "gone.png")}.`)
      expect(json(yield* agent("task", "get", `${key}-1`, "--json")).comments).toHaveLength(1)
      // The key is looked up before any file goes up: a bad key is what's reported.
      const badKey = (yield* agent("task", "comment", `${key}-9`, "Gone", "--attach", "gone.png")).failure
      expect(badKey).toContain(`${key}-9`)
      expect(badKey).not.toContain("There's no file")
    }).pipe(Effect.scoped))

  it.live("comment --attach: a file over 50 MB fails before it's sent; the board's other refusals show its status and reason", () =>
    Effect.gen(function* () {
      const { agent, key, repo } = yield* setup
      yield* agent("task", "create", "Write the CLI")
      const staged = path.join(server.dataDir, "assets", "uploads")
      const waiting = () => (fs.existsSync(staged) ? fs.readdirSync(staged) : [])
      writeSparse(path.join(repo, "src"), "big.png", 60 * 1024 * 1024)
      expect((yield* agent("task", "comment", `${key}-1`, "Big", "--attach", "big.png")).failure).toBe("big.png is 60 MB; the limit is 50 MB.")
      expect(waiting()).toEqual([])
      // The waiting uploads are full: the board answers 413.
      fs.mkdirSync(staged, { recursive: true })
      const full = writeSparse(staged, "01ARZ3NDEKTSV4RRFFQ69G5FAV.mp4", 500 * 1024 * 1024)
      writePng(path.join(repo, "src"), "shot.png")
      const refused = (yield* agent("task", "comment", `${key}-1`, "Shot", "--attach", "shot.png")).failure
      fs.rmSync(full)
      expect(refused).toMatch(/^The board at http:\/\/127\.0\.0\.1:\d+ refused shot\.png \(HTTP 413\): uploads waiting to be used are over 500 MB; /)
      expect(json(yield* agent("task", "get", `${key}-1`, "--json")).comments).toEqual([])
    }).pipe(Effect.scoped))

  it.live("move, in text and --json", () =>
    Effect.gen(function* () {
      const { agent, key } = yield* setup
      yield* agent("task", "create", "Write the CLI")
      expect(yield* agent("task", "move", `${key}-1`, "in progress")).toEqual({ out: `Moved ${key}-1  Backlog → In Progress`, failure: null })
      // In Review and Needs input are plain columns now (CEL-233): anyone moves a task there.
      expect(json(yield* agent("task", "move", `${key}-1`, "Done", "--json")).result.key).toBe(`${key}-1`)
    }).pipe(Effect.scoped))

  it.live("get: the task, its comments and its history, each change with its source; --json too", () =>
    Effect.gen(function* () {
      const { agent, shell, key } = yield* setup
      yield* agent("task", "create", "Write the CLI", "--label", "cli", "--priority", "high", "--description", "All commands")
      yield* agent("task", "comment", `${key}-1`, "Halfway there")
      yield* shell("task", "move", `${key}-1`, "In Progress")
      const detail = (yield* agent("task", "get", `${key}-1`)).out
      expect(detail).toContain(`${key}-1  Write the CLI`)
      expect(detail).toContain("Status: In Progress · Priority: High · Labels: cli")
      expect(detail).toContain("Created by Claude Code · Terminal, just now")
      expect(detail).toContain("All commands")
      expect(detail).toContain("  Claude Code · Terminal · just now")
      expect(detail).toContain("Halfway there")
      expect(detail).toMatch(/CLI moved it from Backlog to In Progress/)
      const full = json<{
        actors: Array<{ id: string; name: string }>
        task: { createdByActorId: string }
        history: Array<{ type: string; source: string | null }>
      }>(yield* agent("task", "get", `${key}-1`, "--json"))
      const actor = (name: string) => full.actors.find((a) => a.name === name)?.id
      expect(full.task.createdByActorId).toBe(actor("Claude Code · Terminal"))
      expect(full.history.map((e) => [e.type, e.source])).toEqual([
        ["task.created", "Claude Code · Terminal"],
        ["task.moved", "CLI"],
      ])
    }).pipe(Effect.scoped))

  it.live("context: project, who you are, columns, labels and recent activity", () =>
    Effect.gen(function* () {
      const { agent, human, repo, key } = yield* setup
      yield* agent("task", "create", "Write the CLI")
      const text = (yield* agent("context")).out
      expect(text).toContain(`Project   ${key} · Cello · ${repo}`)
      expect(text).toContain("You       Claude Code · Terminal")
      expect(text).toContain("Columns   Todo · In Progress · Done (hidden: Backlog, Canceled)")
      expect(text).toContain("Labels    cli")
      expect(text).toContain(`Recent activity\n  just now  ${key}-1  Claude Code · Terminal created the task`)
      expect(json(yield* agent("context", "--json"))).toMatchObject({ project: { key }, actor: { kind: "agent", name: "Claude Code · Terminal" } })
      // A change made on the board has no source, and reads as the human.
      const { tasks } = yield* human["task.list"]({ project: { key }, status: "Backlog" })
      yield* human["task.update"]({ commandId: newCommandId(), id: tasks[0]!.id, expectedVersion: tasks[0]!.version, title: "Write the whole CLI" })
      expect((yield* agent("context")).out).toContain(`just now  ${key}-1  Lucas changed the title`)
    }).pipe(Effect.scoped))

  it.live("custom columns (CEL-234): context lists live columns only; a deleted column's name is unknown to move", () =>
    Effect.gen(function* () {
      const { agent, human, key } = yield* setup
      yield* agent("task", "create", "Write the CLI")
      const { project } = yield* human["task.list"]({ project: { key } })
      // The server is shared by this file's tests, so this one deletes a column of its own.
      const name = `Review ${key}`
      const { result: review } = yield* human["status.create"]({ commandId: newCommandId(), workspaceId: project.workspaceId, name, color: "#A855F7" })
      expect((yield* agent("context")).out).toContain(name)
      yield* human["status.delete"]({ commandId: newCommandId(), id: review.id })
      expect((yield* agent("context")).out).not.toContain(name)
      const moved = (yield* agent("task", "move", `${key}-1`, name)).failure
      expect(moved).toMatch(new RegExp(`^No status named "${name}"\\. Statuses: `))
      expect(moved).not.toContain(`, ${name}`)
    }).pipe(Effect.scoped))

  it.live("guide prints the conventions and the command reference", () =>
    Effect.gen(function* () {
      const { agent } = yield* setup
      const guide = (yield* agent("guide")).out
      expect(guide).toContain("cello context")
      expect(guide).toContain("cello doc publish report.md --task CEL-13")
      // The guide is docs/cli.md, command reference included.
      expect(guide).toContain("### cello task comment")
      expect(guide).not.toContain("### cello task submit")
    }).pipe(Effect.scoped))

  it.live("CEL-37: --version names the build the CLI was made from", () =>
    Effect.gen(function* () {
      const { port, repo } = yield* setup
      expect((yield* cello({ port, cwd: repo, build: { commit: "c602f25" } })("--version")).out).toContain(`${APP_VERSION} (build c602f25)`)
      expect((yield* cello({ port, cwd: repo, build: { commit: null } })("--version")).out).toContain(`${APP_VERSION} (build dev)`)
    }).pipe(Effect.scoped))

  it.live("errors say what to do next: unknown folder, unknown task, unknown status, no server", () =>
    Effect.gen(function* () {
      const { port, agent, key, claude } = yield* setup
      const outside = cello({ port, env: claude, cwd: "/" })
      expect((yield* outside("task", "list")).failure).toBe(
        "This folder isn't in a git repository, so Cello can't tell the project. Pass --project KEY.",
      )
      expect((yield* outside("task", "list", "--project", key)).out).toBe(`No open tasks in ${key}.`)
      expect((yield* agent("task", "get", `${key}-42`)).failure).toBe(`No task ${key}-42. Run \`cello task list\` to see open tasks.`)
      yield* agent("task", "create", "Write the CLI")
      expect((yield* agent("task", "move", `${key}-1`, "Doing")).failure).toBe(
        "No status named \"Doing\". Statuses: Backlog, Todo, In Progress, Done, Canceled.",
      )
      const down = cello({ port: 1, env: claude, cwd: "/" })
      expect((yield* down("task", "get", `${key}-1`)).failure).toBe("Cello isn't running on 127.0.0.1:1. Start it with `cello start`.")
    }).pipe(Effect.scoped))
})
