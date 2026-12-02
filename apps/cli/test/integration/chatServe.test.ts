// CEL-153: `cello chat serve` as the desktop app runs it, a real process. Its stdout is the NDJSON channel, so
// nothing else may land there: not a log line, not a failure's cause. Only commands that start no `claude`.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { MAX_LINE } from "../../src/chat/ndjson.ts"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { UNDER_LOAD } from "./underLoad.ts"

const BIN = path.resolve(import.meta.dirname, "../../src/bin.ts")
const GONE = "6f1c0a3e-1b2c-4d5e-8f90-123456789abc"

describe("cello chat serve", () => {
  // UNDER_LOAD: the process is the point; it starts, reads its lines and exits when stdin closes.
  it.live("writes only ChatEvents to stdout, one JSON per line, while failures log to stderr", () =>
    Effect.gen(function* () {
      const dataDir = yield* tempDataDir
      const { port } = yield* startServer(dataDir)
      // An empty home: nothing here reads the user's Claude Code sessions.
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "cello-chat-home-"))
      const proc = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.spawn([process.execPath, BIN, "chat", "serve"], {
            env: { PATH: process.env.PATH ?? "", HOME: home, CELLO_DATA_DIR: dataDir, CELLO_PORT: String(port), CELLO_CHAT_DIR: path.join(home, "chat") },
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
          })
        ),
        (p) => Effect.promise(async () => {
          if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL")
          await p.exited
          fs.rmSync(home, { recursive: true, force: true })
        }),
      )
      const lines = [
        "not json",
        JSON.stringify({ kind: "send", text: "x".repeat(MAX_LINE) }),
        JSON.stringify({ kind: "listThreads" }),
        JSON.stringify({ kind: "renameThread", sessionId: GONE, title: "x" }),
        JSON.stringify({ kind: "deleteThread", sessionId: GONE }),
      ]
      yield* Effect.promise(async () => {
        await proc.stdin.write(lines.map((l) => `${l}\n`).join(""))
        await proc.stdin.end()
      })
      const [stdout, stderr, code] = yield* Effect.promise(() => Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]))
      expect(code).toBe(0)
      const out = stdout.split("\n").filter(Boolean)
      for (const line of out) {
        expect(() => {
          JSON.parse(line)
        }, line).not.toThrow()
      }
      // A gone chat's rename and delete are done, with nothing on the panel; the SDK's errors went to the log.
      expect(out.map((line) => (JSON.parse(line) as { kind: string }).kind)).toEqual(["error", "error", "threads", "threads", "threads"])
      expect(stderr).toContain("Can't rename that chat")
    }).pipe(Effect.scoped), UNDER_LOAD.timeout)
})
