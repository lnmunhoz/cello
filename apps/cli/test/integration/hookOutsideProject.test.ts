// CEL-214: the hooks are installed once, for every project, in ~/.claude/settings.json, so they run in
// every repo Claude Code opens, Cello's or not. Outside a Cello project each one must print nothing,
// exit 0 and leave no trace on the board: no session, no actor, no subagent row. Inside one they work as
// before. Against a real server and temp repos, with a temp HOME and a temp TMPDIR (the project cache);
// nothing reads the real ~/.claude or ~/.cello.
//
// One server serves the whole file, and the hook runs in this process (CEL-121: a process per run
// outlasts Vitest's 5 s on a loaded machine). The "no trace" check reads the server's database, read only.
import { randomUUID } from "node:crypto"
import { Database } from "bun:sqlite"
import * as fs from "node:fs"
import * as path from "node:path"
import { newCommandId } from "@cello/client/client"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { beforeAll, describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { connect } from "../../../server/test/integration/harness.ts"
import { ARTIFACT_DENY_REASON, projectCache, projectCacheDir } from "../../src/claudeHook.ts"
import { gitRepo, hookInProcess, TEST_HOME } from "./cli.ts"

const SILENT = { exitCode: 0, stdout: "", stderr: "" }

/** A port nothing listens on. */
const deadPort = () => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port
  probe.stop(true)
  return String(port)
}

/** Project APP linked to the git repo "app"; "plain" is a git repo that is no project; "nogit" is no repo at all. */
let world: { readonly port: number; readonly dataDir: string; readonly repo: string; readonly plain: string; readonly nogit: string }
beforeAll(() =>
  Effect.gen(function* () {
    const dataDir = yield* tempDataDir
    const { port } = yield* startServer(dataDir)
    const repo = gitRepo(dataDir, "app")
    const plain = gitRepo(dataDir, "plain")
    const nogit = path.join(dataDir, "nogit")
    fs.mkdirSync(nogit)
    const human = yield* connect(port)
    const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
    yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "App", key: "APP", repoPath: repo })
    world = { port, dataDir, repo, plain, nogit: fs.realpathSync(nogit) }
  })
)

/** What the board holds about agents: sessions, the actors they are, and their subagents. A hook outside a project adds none. */
const traces = () => {
  const db = new Database(path.join(world.dataDir, "cello.db"), { readonly: true })
  try {
    const count = (sql: string) => (db.query(sql).get() as { n: number }).n
    return {
      sessions: count("SELECT COUNT(*) AS n FROM agent_sessions"),
      actors: count("SELECT COUNT(*) AS n FROM actors WHERE kind = 'agent'"),
      subagents: count("SELECT COUNT(*) AS n FROM session_agents"),
    }
  } finally {
    db.close()
  }
}

/** A test's own session and TMPDIR (so nothing is remembered from another test), as Claude Code's hooks run: CLAUDE_CODE_SESSION_ID is set. */
const setup = Effect.sync(() => {
  const { port, dataDir } = world
  const tmp = fs.mkdtempSync(path.join(dataDir, "tmp-"))
  const session = randomUUID()
  const env = { CELLO_PORT: String(port), HOME: TEST_HOME, TMPDIR: tmp, CLAUDE_CODE_SESSION_ID: session, CLAUDE_PID: String(process.pid), CELLO_HOOK_DEADLINE_MS: "60000" }
  return {
    tmp,
    session,
    env,
    /** The hook for `event` as Claude Code runs it in `cwd`, against the server (or the dead `port`). */
    hook: (event: string, cwd: string, stdin: string, onPort: string = String(port), as: string = session) =>
      hookInProcess(event, { port: Number(onPort), env: { ...env, CELLO_PORT: onPort, CLAUDE_CODE_SESSION_ID: as }, cwd: dataDir }, stdin),
  }
})

const base = (session: string, cwd: string, event: string) => ({
  session_id: session,
  transcript_path: "/tmp/t.jsonl",
  cwd,
  permission_mode: "default",
  hook_event_name: event,
})

/** Every hook event Claude Code sends, each with the input that would make the hook do its work in a project. */
const EVENTS = (session: string, cwd: string): ReadonlyArray<{ readonly name: string; readonly event: string; readonly input: unknown }> => [
  { name: "Stop", event: "stop", input: base(session, cwd, "Stop") },
  {
    name: "PostToolUse on the Agent tool",
    event: "post-tool-use",
    input: {
      ...base(session, cwd, "PostToolUse"),
      tool_name: "Agent",
      tool_input: { subagent_type: "cello-builder", description: "Build CEL-1", prompt: "Build it" },
      tool_response: { agentId: "a13bfb89" },
      tool_use_id: "toolu_01",
    },
  },
  {
    name: "PostToolUse on background work",
    event: "post-tool-use",
    input: {
      ...base(session, cwd, "PostToolUse"),
      tool_name: "Bash",
      tool_input: { command: "bun run test", run_in_background: true },
      tool_response: { backgroundTaskId: "bg1" },
      tool_use_id: "toolu_02",
    },
  },
  {
    name: "PreToolUse on an Artifact publish",
    event: "pre-tool-use",
    input: { ...base(session, cwd, "PreToolUse"), tool_name: "Artifact", tool_input: { file_path: "/tmp/report.html" }, tool_use_id: "toolu_03" },
  },
  {
    name: "PreToolUse on AskUserQuestion in a subagent",
    event: "pre-tool-use",
    input: {
      ...base(session, cwd, "PreToolUse"),
      tool_name: "AskUserQuestion",
      tool_input: { questions: [{ question: "Merge?", header: "Merge", multiSelect: false, options: [{ label: "Yes" }, { label: "No" }] }] },
      tool_use_id: "toolu_04",
      agent_id: "a13bfb89",
      agent_type: "cello-builder",
    },
  },
  {
    name: "PreToolUse on an Edit",
    event: "pre-tool-use",
    input: { ...base(session, cwd, "PreToolUse"), tool_name: "Edit", tool_input: { file_path: path.join(cwd, "a.ts") }, tool_use_id: "toolu_05" },
  },
  {
    name: "PreToolUse on a test command",
    event: "pre-tool-use",
    input: { ...base(session, cwd, "PreToolUse"), tool_name: "Bash", tool_input: { command: "bun run test" }, tool_use_id: "toolu_06" },
  },
  {
    name: "PostToolUseFailure on a test command",
    event: "post-tool-use-failure",
    input: { ...base(session, cwd, "PostToolUseFailure"), tool_name: "Bash", tool_input: { command: "bun run test" }, tool_use_id: "toolu_06" },
  },
  {
    name: "SubagentStart",
    event: "subagent-start",
    input: { ...base(session, cwd, "SubagentStart"), agent_id: "a13bfb89", agent_type: "cello-builder" },
  },
  {
    name: "SubagentStop",
    event: "subagent-stop",
    input: { ...base(session, cwd, "SubagentStop"), agent_id: "a13bfb89", agent_type: "cello-builder", last_assistant_message: "Done." },
  },
]

describe("cello hook claude, outside a Cello project", () => {
  for (const where of ["plain", "nogit"] as const) {
    it.live(`every hook prints nothing and leaves no session on the board, in ${where === "plain" ? "a git repo that isn't a project" : "a folder outside git"}`, () =>
      Effect.gen(function* () {
        const { session, hook } = yield* setup
        const cwd = world[where]
        const before = traces()
        for (const { name, event, input } of EVENTS(session, cwd)) {
          expect(yield* hook(event, cwd, JSON.stringify(input)), name).toEqual(SILENT)
        }
        expect(traces()).toEqual(before)
      }).pipe(Effect.scoped))
  }

  it.live("with the server down, in a repo nobody knows, every hook is silent as well", () =>
    Effect.gen(function* () {
      const { session, hook } = yield* setup
      const { repo } = world
      const port = deadPort()
      for (const { name, event, input } of EVENTS(session, repo)) {
        expect(yield* hook(event, repo, JSON.stringify(input), port), name).toEqual(SILENT)
      }
    }).pipe(Effect.scoped))

  it.live("asks the board once for a repo that isn't a project, and remembers it for a minute", () =>
    Effect.gen(function* () {
      const { session, hook, tmp, env } = yield* setup
      const { plain, port } = world
      const cache = projectCache(projectCacheDir(env), { port: String(port), repoPath: fs.realpathSync(plain) })
      expect(cache.read(Date.now())).toBeNull()
      expect(yield* hook("pre-tool-use", plain, JSON.stringify(EVENTS(session, plain)[3]!.input))).toEqual(SILENT)
      expect(cache.read(Date.now())).toEqual({ project: null })
      expect(fs.existsSync(path.join(tmp, "cello-projects"))).toBe(true)
    }).pipe(Effect.scoped))

  it.live("a failed lookup is not remembered: the next hook asks again", () =>
    Effect.gen(function* () {
      const { session, hook, env } = yield* setup
      const { repo } = world
      const port = deadPort()
      const cache = projectCache(projectCacheDir(env), { port, repoPath: fs.realpathSync(repo) })
      yield* hook("stop", repo, JSON.stringify(EVENTS(session, repo)[0]!.input), port)
      expect(cache.read(Date.now())).toBeNull()
    }).pipe(Effect.scoped))
})

describe("cello hook claude, in a Cello project", () => {
  it.live("works as before: SubagentStart prints its context, an Artifact publish is denied, a Stop checks the session in", () =>
    Effect.gen(function* () {
      const { session, hook, env } = yield* setup
      const { repo, port } = world
      const events = EVENTS(session, repo)
      const start = yield* hook("subagent-start", repo, JSON.stringify(events[8]!.input))
      expect(start.exitCode).toBe(0)
      expect(JSON.parse(start.stdout).hookSpecificOutput.hookEventName).toBe("SubagentStart")

      const denied = yield* hook("pre-tool-use", repo, JSON.stringify(events[3]!.input))
      expect(JSON.parse(denied.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: ARTIFACT_DENY_REASON })

      // The board now knows the project, and the hook remembers it for the hour.
      expect(projectCache(projectCacheDir(env), { port: String(port), repoPath: fs.realpathSync(repo) }).read(Date.now())).toEqual({ project: "APP" })

      // The control for "no trace": here a hook of a session the board hasn't seen leaves it on the board.
      const before = traces()
      const stranger = randomUUID()
      expect(yield* hook("stop", repo, JSON.stringify(EVENTS(stranger, repo)[0]!.input), undefined, stranger)).toEqual(SILENT)
      expect(traces().sessions).toBe(before.sessions + 1)
    }).pipe(Effect.scoped))

  it.live("a repo that became a project a minute ago is a project to the hooks; before that, the board's 'no' was remembered", () =>
    Effect.gen(function* () {
      const { session, hook, env } = yield* setup
      const { repo, port } = world
      const cache = projectCache(projectCacheDir(env), { port: String(port), repoPath: fs.realpathSync(repo) })
      // `cello init` ran after the last "not a project": the memory is a minute old, so the hook asks again.
      cache.remember(Date.now() - 61_000, null)
      const denied = yield* hook("pre-tool-use", repo, JSON.stringify(EVENTS(session, repo)[3]!.input))
      expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision).toBe("deny")
      expect(cache.read(Date.now())).toEqual({ project: "APP" })
    }).pipe(Effect.scoped))

  it.live("with the server down and an hour-old 'it's a project' remembered, the artifact guard still denies", () =>
    Effect.gen(function* () {
      const { session, hook, env } = yield* setup
      const { repo } = world
      const port = deadPort()
      projectCache(projectCacheDir(env), { port, repoPath: fs.realpathSync(repo) }).remember(Date.now() - 3_000_000, "APP")
      const denied = yield* hook("pre-tool-use", repo, JSON.stringify(EVENTS(session, repo)[3]!.input), port)
      expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision).toBe("deny")
    }).pipe(Effect.scoped))

  it.live("with the server down and nothing remembered, even the artifact guard says nothing (fail open, like the other guards)", () =>
    Effect.gen(function* () {
      const { session, hook } = yield* setup
      const { repo } = world
      expect(yield* hook("pre-tool-use", repo, JSON.stringify(EVENTS(session, repo)[3]!.input), deadPort())).toEqual(SILENT)
    }).pipe(Effect.scoped))
})
