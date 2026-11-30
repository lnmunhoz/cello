// CEL-15 against a real server: a human comment (or a Send back note) on a task claimed by session X
// reaches X once, through `cello inbox`, never twice; `cello context` shows new ones without taking them.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { newCommandId } from "@cello/client/client"
import { writePng, writeText } from "@cello/server/testing/media"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { connect } from "../../../server/test/integration/harness.ts"
import { cello, gitRepo } from "./cli.ts"

const X = "2fd0505c-417a-4167-acfe-2d66080fcae0"
const Y = "9f2c1a7b-other-session"
const claude = (session: string) => ({ CLAUDE_CODE_SESSION_ID: session, CLAUDE_PID: String(process.pid) })

/**
 * Project CEL linked to a git repo; session X created CEL-1 and claimed it. CEL merges before review
 * (Approve moves a task to Done): approving to merge is approve.test.ts's (CEL-143).
 */
const setup = Effect.gen(function* () {
  const dataDir = yield* tempDataDir
  const { port } = yield* startServer(dataDir)
  const repo = gitRepo(dataDir, "cello")
  const human = yield* connect(port)
  const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
  yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL", repoPath: repo, mergeAfterApproval: false })
  const x = cello({ port, env: claude(X), cwd: repo })
  yield* x("task", "create", "Comments reach agents")
  yield* x("task", "claim", "CEL-1")
  return {
    port,
    repo,
    dataDir,
    human,
    x,
    y: cello({ port, env: claude(Y), cwd: repo }),
    me: cello({ port, env: { CELLO_SESSION: "me" }, cwd: repo }),
  }
})

const NEW_COMMENT = [
  "New Cello comment on a task you claimed:",
  "",
  "CEL-1  Comments reach agents",
  "  Lucas commented, just now",
  "    Please also cover the empty state: https://example.com/spec",
  "",
  "Act on it now, then answer on the card: `cello task comment CEL-1 \"…\"` (or `--body-file -` for markdown), so Lucas sees your reply there.",
].join("\n")

describe("cello inbox", () => {
  it.live("a human comment on a task claimed by session X shows up once in `cello inbox --new` for X, and not a second time", () =>
    Effect.gen(function* () {
      const { x, y, me } = yield* setup
      expect(yield* me("task", "comment", "CEL-1", "Please also cover the empty state: https://example.com/spec"))
        .toEqual({ out: "Commented on CEL-1", failure: null })

      expect(yield* y("inbox", "--new")).toEqual({ out: "", failure: null })
      expect(yield* x("inbox", "--new")).toEqual({ out: NEW_COMMENT, failure: null })
      expect(yield* x("inbox", "--new")).toEqual({ out: "", failure: null })

      // Without --new: nothing new, and what came earlier.
      expect(yield* x("inbox")).toEqual({
        out: [
          "No new comments for Claude Code session 2fd0505c.",
          "",
          "Earlier",
          "  CEL-1  Comments reach agents",
          "    Lucas commented, just now",
          "      Please also cover the empty state: https://example.com/spec",
        ].join("\n"),
        failure: null,
      })
      // The agent's own comments don't come back to it.
      yield* x("task", "comment", "CEL-1", "On it")
      expect(yield* x("inbox", "--new")).toEqual({ out: "", failure: null })
    }).pipe(Effect.scoped))

  it.live("--json prints what it handed over (now read) and what came earlier", () =>
    Effect.gen(function* () {
      const { x, me } = yield* setup
      yield* me("task", "comment", "CEL-1", "One")
      const first = yield* x("inbox", "--json")
      expect(first.failure).toBeNull()
      const inbox = JSON.parse(first.out)
      expect(inbox.session.externalId).toBe(X)
      expect(inbox.items.map((i: { kind: string; taskKey: string; comment: { body: string } }) => [i.kind, i.taskKey, i.comment.body]))
        .toEqual([["comment", "CEL-1", "One"]])
      expect(inbox.items[0].readAt).toEqual(expect.any(Number))
      expect(inbox.earlier).toEqual([])
      const second = JSON.parse((yield* x("inbox", "--json")).out)
      expect(second.items).toEqual([])
      expect(second.earlier.map((i: { comment: { body: string } }) => i.comment.body)).toEqual(["One"])
      expect(JSON.parse((yield* x("inbox", "--new", "--json")).out)).toMatchObject({ items: [], earlier: [] })
    }).pipe(Effect.scoped))

  it.live("a Send back note lands the same way, marked as sent back", () =>
    Effect.gen(function* () {
      const { x, repo, human } = yield* setup
      writeText(repo, "vitest.log", "Tests  12 passed (12)")
      expect((yield* x("task", "submit", "CEL-1", "--summary", "Done", "--step", "Run it", "--attach", "vitest.log")).failure).toBeNull()
      yield* human["review.sendBack"]({ commandId: newCommandId(), key: "CEL-1", note: "The video is missing." })

      const delivered = yield* x("inbox", "--new")
      expect(delivered.out).toContain("CEL-1  Comments reach agents\n  Lucas sent it back, just now\n    The video is missing.")
      expect(delivered.out).toContain("For a task Lucas sent back, fix what the note asks, then hand it in again with `cello task submit CEL-1`.")
      expect(yield* x("inbox", "--new")).toEqual({ out: "", failure: null })
    }).pipe(Effect.scoped))

  it.live("`cello context` shows the new comments but leaves them new, for `cello inbox` to hand over once", () =>
    Effect.gen(function* () {
      const { x, me } = yield* setup
      yield* me("task", "comment", "CEL-1", "Check the docs too")
      const shown = [
        "New comments for you (1)",
        "  CEL-1  Comments reach agents",
        "    Lucas commented, just now",
        "      Check the docs too",
        "  Answer on the card: `cello task comment CEL-1 \"…\"`. They stay new until `cello inbox` hands them over.",
      ].join("\n")
      expect((yield* x("context")).out).toContain(shown)
      // A subagent running `cello context` as the same session takes nothing.
      expect((yield* x("context")).out).toContain(shown)
      expect((yield* x("inbox", "--new")).out).toContain("Check the docs too")
      expect((yield* x("context")).out).not.toContain("New comments for you")
    }).pipe(Effect.scoped))

  it.live("Lucas moving X's claimed task back to Todo reaches X once: `cello context` lists it, `cello inbox --new` hands it over (CEL-46)", () =>
    Effect.gen(function* () {
      const { x, y, me } = yield* setup
      expect((yield* me("task", "move", "CEL-1", "Todo")).out).toBe("Moved CEL-1  In Progress → Todo")

      expect((yield* x("context")).out).toContain([
        "New for you (1)",
        "  CEL-1  Comments reach agents",
        "    Lucas ended your claim, just now",
        "      Lucas moved CEL-1 to Todo: your claim ended. Stop working on it.",
        "  They stay new until `cello inbox` hands them over.",
        "  Claim ended: stop working on CEL-1; see where it stands with `cello task get CEL-1`.",
      ].join("\n"))
      expect(yield* y("inbox", "--new")).toEqual({ out: "", failure: null })
      expect(yield* x("inbox", "--new")).toEqual({
        out: [
          "Lucas ended your claim on a task in Cello:",
          "",
          "CEL-1  Comments reach agents",
          "  Lucas ended your claim, just now",
          "    Lucas moved CEL-1 to Todo: your claim ended. Stop working on it.",
          "",
          "Stop working on CEL-1: your claim on it ended. See where it stands with `cello task get CEL-1`. If you think the work should go on, say so on the card (`cello task comment CEL-1 \"…\"`) and leave the decision to Lucas.",
        ].join("\n"),
        failure: null,
      })
      // Once: nothing new after that, and the context no longer lists it.
      expect(yield* x("inbox", "--new")).toEqual({ out: "", failure: null })
      expect((yield* x("context")).out).not.toContain("New for you")
      // X's own moves after claiming it again tell it nothing.
      yield* x("task", "claim", "CEL-1")
      yield* x("task", "move", "CEL-1", "Todo")
      expect(yield* x("inbox", "--new")).toEqual({ out: "", failure: null })
    }).pipe(Effect.scoped))

  it.live("Lucas commenting on X's Done task reopens it for X: claimed again, the comment in its inbox saying so, the reopen in the history (CEL-110)", () =>
    Effect.gen(function* () {
      const { x, y, me, repo, human } = yield* setup
      writeText(repo, "vitest.log", "Tests  12 passed (12)")
      expect((yield* x("task", "submit", "CEL-1", "--summary", "Done", "--step", "Run it", "--attach", "vitest.log")).failure).toBeNull()
      yield* human["review.approve"]({ commandId: newCommandId(), key: "CEL-1" })
      expect((yield* me("task", "get", "CEL-1")).out).toContain("Status: Done")

      expect((yield* me("task", "comment", "CEL-1", "Let's add the instructional video to the repo readme")).out).toBe("Commented on CEL-1")

      const task = (yield* me("task", "get", "CEL-1")).out
      expect(task).toContain("Status: In Progress")
      expect(task).toContain("Claimed by: Claude Code session 2fd0505c")
      expect(task).toContain("Lucas moved it from Done to In Progress")
      expect(task).toContain("Lucas's comment reopened it for Claude Code session 2fd0505c")
      expect((yield* x("context")).out).toContain("  Reopened: the comment gave CEL-1 back to you; it's claimed by you again.")
      expect(yield* y("inbox", "--new")).toEqual({ out: "", failure: null })
      expect(yield* x("inbox", "--new")).toEqual({
        out: [
          "New Cello comment on a task you worked on before, now yours again:",
          "",
          "CEL-1  Comments reach agents",
          "  Lucas commented while it was Done, reopening it, just now",
          "    Let's add the instructional video to the repo readme",
          "",
          "Act on it now, then answer on the card: `cello task comment CEL-1 \"…\"` (or `--body-file -` for markdown), so Lucas sees your reply there.",
          "CEL-1 was Done: Lucas's comment reopened it and gave it back to you. It's in In Progress and claimed by this session again; when the work is done, hand it in with `cello task submit CEL-1`.",
        ].join("\n"),
        failure: null,
      })
      // X holds it again: its own commands treat it as its task.
      expect((yield* x("task", "stage", "CEL-1", "building")).failure).toBeNull()
    }).pipe(Effect.scoped))

  it.live("the human has no inbox", () =>
    Effect.gen(function* () {
      const { me } = yield* setup
      expect(yield* me("inbox", "--new")).toEqual({ out: "", failure: null })
      expect((yield* me("inbox")).out).toBe(
        "The human has no inbox: comments reach the agent session that claimed the task. Run this from an agent session (CLAUDE_CODE_SESSION_ID or CELLO_SESSION set).",
      )
    }).pipe(Effect.scoped))
})

// CEL-73: screenshots in comments. Lucas's pasted ones (uploaded, then named on send) reach the agent as
// temp files in `cello inbox`; an agent attaches its own with --attach; `task get` lists them.
describe("screenshots in comments", () => {
  /** Lucas pastes a screenshot into CEL-1's comment box and sends it with `body`. */
  const pasteAndSend = (port: number, human: Effect.Success<ReturnType<typeof connect>>, taskId: string, body: string, bytes: Uint8Array) =>
    Effect.gen(function* () {
      const uploaded = yield* Effect.promise(async () => {
        const response = await fetch(`http://127.0.0.1:${port}/tasks/${taskId}/uploads?name=image.png`, { method: "POST", body: new Blob([bytes as Uint8Array<ArrayBuffer>]) })
        return (await response.json()) as { id: string }
      })
      return yield* human["comment.add"]({ commandId: newCommandId(), taskId, body, attachmentIds: [uploaded.id] })
    })

  it.live("Lucas's screenshot reaches the agent as a file, in `cello inbox`", () =>
    Effect.gen(function* () {
      const { port, human, x, dataDir } = yield* setup
      const taskId = (yield* human["task.get"]({ key: "CEL-1" })).task.id
      const png = new Uint8Array(fs.readFileSync(writePng(dataDir)))
      const { result } = yield* pasteAndSend(port, human, taskId, "Like this", png)
      const out = (yield* x("inbox", "--new")).out
      const saved = path.join(os.tmpdir(), "cello-comments", result.id, "1.png")
      expect(out).toContain(`    Like this\n    Screenshot: ${saved}\n`)
      expect(out).toContain("Act on it now (its screenshots are files you can open), then answer on the card")
      expect(new Uint8Array(fs.readFileSync(saved))).toEqual(png)
    }).pipe(Effect.scoped))

  it.live("an agent attaches images with --attach; `task get` lists them as files; anything but an image is refused", () =>
    Effect.gen(function* () {
      const { x, repo } = yield* setup
      writePng(repo, "empty-state.png")
      writeText(repo, "notes.txt", "hi")
      expect(yield* x("task", "comment", "CEL-1", "The empty state, built", "--attach", "empty-state.png")).toEqual({ out: "Commented on CEL-1 with 1 image", failure: null })
      expect(yield* x("task", "comment", "CEL-1", "--attach", "empty-state.png", "--attach", "empty-state.png")).toEqual({ out: "Commented on CEL-1 with 2 images", failure: null })
      expect((yield* x("task", "comment", "CEL-1", "Notes", "--attach", "notes.txt")).failure).toBe("Notes.txt isn't an image (PNG, JPEG, GIF, WebP or AVIF).")

      const detail = JSON.parse((yield* x("task", "get", "CEL-1", "--json")).out) as { comments: Array<{ id: string; body: string; attachments: Array<{ name: string }> }> }
      expect(detail.comments.map((c) => [c.body, c.attachments.map((a) => a.name)])).toEqual([
        ["The empty state, built", ["empty-state.png"]],
        ["", ["empty-state.png", "empty-state.png"]],
      ])
      const [first, second] = detail.comments
      const text = (yield* x("task", "get", "CEL-1")).out
      const file = (id: string, n: number) => path.join(os.tmpdir(), "cello-comments", id, `${n}.png`)
      expect(text).toContain(`    The empty state, built\n    Screenshot: ${file(first!.id, 1)}\n`)
      expect(text).toContain(`    Screenshot: ${file(second!.id, 1)}\n    Screenshot: ${file(second!.id, 2)}`)
      expect(fs.existsSync(file(second!.id, 2))).toBe(true)
    }).pipe(Effect.scoped))
})

describe("receipts: Lucas sees how his comment was taken (CEL-76)", () => {
  it.live("`cello inbox` takes it as cello inbox; the comment carries which session took it", () =>
    Effect.gen(function* () {
      const { me, x, human } = yield* setup
      yield* me("task", "comment", "CEL-1", "Taken by cello inbox")
      yield* x("inbox", "--new")
      const taskId = (yield* human["task.get"]({ key: "CEL-1" })).task.id
      const list = yield* human["comment.list"]({ taskId })
      expect(list.map((c) => [c.body, c.delivery?.via, c.delivery?.readAt === null])).toEqual([["Taken by cello inbox", "inbox", false]])
      expect(list[0]?.delivery?.sessionId).toBeTruthy()
    }).pipe(Effect.scoped))
})
