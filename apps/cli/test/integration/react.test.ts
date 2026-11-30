// CEL-77 against a real server: agents react with `cello task react`, by comment id or `last` (the newest
// comment another source wrote, CEL-235); `cello task get` shows each comment's id and its reactions, Lucas's from the board too.
import { newCommandId } from "@cello/client/client"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { connect } from "../../../server/test/integration/harness.ts"
import { cello, gitRepo } from "./cli.ts"

const claude = { CLAUDECODE: "1" }

/** Project CEL; an agent in Claude Code created CEL-1 and commented on it. */
const setup = Effect.gen(function* () {
  const dataDir = yield* tempDataDir
  const { port } = yield* startServer(dataDir)
  const repo = gitRepo(dataDir, "cello")
  const human = yield* connect(port)
  const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
  yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL", repoPath: repo })
  const x = cello({ port, env: claude, cwd: repo })
  yield* x("task", "create", "Reactions")
  yield* x("task", "comment", "CEL-1", "Built the picker. Shall I merge it?")
  const detail = JSON.parse((yield* x("task", "get", "CEL-1", "--json")).out)
  return { x, human, port, repo, taskId: detail.task.id as string, commentId: detail.comments[0].id as string }
})

describe("cello task react", () => {
  it.live("Lucas's 👍 from the board shows under the comment in task get, and isn't a change to the task", () =>
    Effect.gen(function* () {
      const { x, human, commentId } = yield* setup
      yield* human["comment.react"]({ commandId: newCommandId(), commentId, emoji: "👍", on: true })
      const shown = (yield* x("task", "get", "CEL-1")).out
      expect(shown).toContain(
        `Comments (1)\n  Claude Code · just now · id ${commentId}\n    Built the picker. Shall I merge it?\n    Reactions: 👍 Lucas`,
      )
      expect(shown).not.toContain("reacted")
    }).pipe(Effect.scoped))

  it.live("an agent reacts to Lucas's newest comment with `last`, again is a no-op, --remove takes it back", () =>
    Effect.gen(function* () {
      const { x, human, taskId } = yield* setup
      yield* human["comment.add"]({ commandId: newCommandId(), taskId, body: "Yes, merge it" })
      yield* x("task", "comment", "CEL-1", "Merging now")
      expect(yield* x("task", "react", "CEL-1", "last", "✅")).toEqual({
        out: `Reacted ✅ to Lucas's comment on CEL-1: "Yes, merge it"`,
        failure: null,
      })
      expect((yield* x("task", "react", "CEL-1", "last", "✅")).out).toBe(`You had already reacted ✅ to Lucas's comment on CEL-1`)
      expect((yield* x("task", "get", "CEL-1")).out).toContain("Yes, merge it\n    Reactions: ✅ Claude Code")
      expect((yield* x("task", "react", "CEL-1", "last", "✅", "--remove")).out).toBe(`Took back your ✅ on Lucas's comment on CEL-1`)
      expect((yield* x("task", "react", "CEL-1", "last", "✅", "--remove")).out).toBe(`No ✅ of yours on Lucas's comment on CEL-1`)
    }).pipe(Effect.scoped))

  it.live("says what to do when the emoji, the comment or `last` doesn't fit", () =>
    Effect.gen(function* () {
      const { x, commentId } = yield* setup
      expect((yield* x("task", "react", "CEL-1", commentId, "ok")).failure).toBe("A reaction must be one emoji, like 👍.")
      expect((yield* x("task", "react", "CEL-1", "01NOPE", "👍")).failure).toBe(
        "No comment 01NOPE on CEL-1. `cello task get CEL-1` shows each comment with its id.",
      )
      yield* x("task", "create", "No comments yet")
      expect((yield* x("task", "react", "CEL-2", "last", "👍")).failure).toBe(
        "CEL-2 has no comments yet. `cello task get CEL-2` shows each comment with its id.",
      )
    }).pipe(Effect.scoped))

  it.live("`last` is the newest comment another source wrote, so a CLI user's comment counts; else the newest one (CEL-235)", () =>
    Effect.gen(function* () {
      const { x, port, repo } = yield* setup
      // A script or terminal: the source "CLI", which isn't the human.
      const terminal = cello({ port, cwd: repo })
      yield* terminal("task", "comment", "CEL-1", "Go ahead")
      yield* x("task", "comment", "CEL-1", "Merging now")
      expect((yield* x("task", "react", "CEL-1", "last", "👍")).out).toBe(`Reacted 👍 to CLI's comment on CEL-1: "Go ahead"`)
      // Only Claude Code's own comments on CEL-2: `last` is its newest.
      yield* x("task", "create", "Alone")
      yield* x("task", "comment", "CEL-2", "First note")
      yield* x("task", "comment", "CEL-2", "Second note")
      expect((yield* x("task", "react", "CEL-2", "last", "👀")).out).toBe(`Reacted 👀 to Claude Code's comment on CEL-2: "Second note"`)
    }).pipe(Effect.scoped))
})
