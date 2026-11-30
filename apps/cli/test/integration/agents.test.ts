// CEL-55 against a real server: subagents share their parent's session, so CELLO_AGENT (or --agent) says
// which one is working: a cello command carrying it is credited to it. Claims stay on the session.
import { newCommandId } from "@cello/client/client"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { connect } from "../../../server/test/integration/harness.ts"
import { cello, gitRepo } from "./cli.ts"

const X = "2fd0505c-417a-4167-acfe-2d66080fcae0"
const BUILDER = "a13bfb89c0de1234f"
const REVIEWER = "b77d0e11aa22bb33c"
const claude = { CLAUDE_CODE_SESSION_ID: X, CLAUDE_PID: String(process.pid) }

/** Project CEL with two tasks; session X claimed both, as an orchestrator does. */
const setup = Effect.gen(function* () {
  const dataDir = yield* tempDataDir
  const { port } = yield* startServer(dataDir)
  const repo = gitRepo(dataDir, "cello")
  const human = yield* connect(port)
  const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
  yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL", repoPath: repo })
  const x = cello({ port, env: claude, cwd: repo })
  yield* x("task", "create", "Agents on cards")
  yield* x("task", "create", "Sidebar list")
  yield* x("task", "claim", "CEL-1")
  yield* x("task", "claim", "CEL-2")
  return {
    human,
    repo,
    x,
    as: (agent: string) => cello({ port, env: { ...claude, CELLO_AGENT: agent }, cwd: repo }),
  }
})

describe("a cello command carrying CELLO_AGENT", () => {
  it.live("is credited to that agent under the session: its comment, the last change, the history; claims stay on the session", () =>
    Effect.gen(function* () {
      const { as, x } = yield* setup
      const builder = as(`cello-builder/${BUILDER}`)
      expect((yield* builder("task", "comment", "CEL-1", "Built; tests pass")).failure).toBeNull()
      yield* builder("task", "stage", "CEL-1", "review")

      const shown = (yield* x("task", "get", "CEL-1")).out
      const by = `cello-builder · ${BUILDER.slice(0, 8)} (under Claude Code session 2fd0505c)`
      expect(shown).toContain("Claimed by: Claude Code session 2fd0505c")
      expect(shown).toContain(`Last changed by ${by}`)
      expect(shown.replace(/ · id \w+\n/g, " · id <id>\n")).toContain(`Comments (1)\n  ${by} · just now · id <id>\n    Built; tests pass`)
      expect(shown).toContain(`${by} set the stage to Agent review`)

      // The session still holds it: the orchestrator's own call (no CELLO_AGENT) sees it as its claim.
      expect((yield* x("task", "list", "--mine")).out).toContain("CEL-1")
      const who = JSON.parse((yield* builder("whoami")).out)
      expect(who.headers).toMatchObject({ "x-cello-agent": BUILDER, "x-cello-agent-type": "cello-builder" })
      expect(who.server.agent).toMatchObject({ agentId: BUILDER, agentType: "cello-builder" })
    }).pipe(Effect.scoped))
})

// CEL-90: Claude Code's allow rule Bash(cello:*) only matches commands that start with `cello`, so a
// subagent names itself with a flag instead of a CELLO_AGENT=… prefix.
describe("cello --agent", () => {
  it.live("does what CELLO_AGENT does: the comment, the stage and whoami are credited to the agent under the session", () =>
    Effect.gen(function* () {
      const { x } = yield* setup
      const flagged = (...args: string[]) => x("--agent", `cello-builder/${BUILDER}`, ...args)
      expect((yield* flagged("task", "comment", "CEL-1", "Built; tests pass")).failure).toBeNull()
      yield* flagged("task", "stage", "CEL-1", "review")

      const shown = (yield* x("task", "get", "CEL-1")).out
      const by = `cello-builder · ${BUILDER.slice(0, 8)} (under Claude Code session 2fd0505c)`
      expect(shown).toContain("Claimed by: Claude Code session 2fd0505c")
      expect(shown).toContain(`Last changed by ${by}`)
      expect(shown.replace(/ · id \w+\n/g, " · id <id>\n")).toContain(`Comments (1)\n  ${by} · just now · id <id>\n    Built; tests pass`)
      expect(shown).toContain(`${by} set the stage to Agent review`)

      const who = JSON.parse((yield* flagged("whoami")).out)
      expect(who.variables).toMatchObject({ CELLO_AGENT: `cello-builder/${BUILDER}` })
      expect(who.headers).toMatchObject({ "x-cello-agent": BUILDER, "x-cello-agent-type": "cello-builder" })
      expect(who.server.agent).toMatchObject({ agentId: BUILDER, agentType: "cello-builder" })
    }).pipe(Effect.scoped))

  it.live("wins over a CELLO_AGENT in the environment, and refuses an empty value", () =>
    Effect.gen(function* () {
      const { as, x } = yield* setup
      const who = JSON.parse((yield* as("stale/x")("--agent", `cello-code-reviewer/${REVIEWER}`, "whoami")).out)
      expect(who.headers).toMatchObject({ "x-cello-agent": REVIEWER, "x-cello-agent-type": "cello-code-reviewer" })
      expect(yield* x("--agent", " ", "whoami")).toEqual({
        out: "",
        failure: "--agent needs the subagent's name, as <type>/<id> (cello-builder/a13bfb89) or just the id.",
      })
    }).pipe(Effect.scoped))
})
