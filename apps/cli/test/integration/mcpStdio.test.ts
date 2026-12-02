// CEL-239: `cello mcp` as an agent runs it, a real process: JSON-RPC on stdin and stdout, logs only on stderr,
// and it exits when the client closes stdin.
import * as path from "node:path"
import { newCommandId } from "@cello/client/client"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { connect } from "../../../server/test/integration/harness.ts"
import { gitRepo, TEST_HOME } from "./cli.ts"
import { UNDER_LOAD } from "./underLoad.ts"

const BIN = path.resolve(import.meta.dirname, "../../src/bin.ts")

/** The parts of a JSON-RPC answer the test reads. */
interface Answer {
  readonly id?: number
  readonly result: { readonly serverInfo?: { readonly name: string }; readonly isError?: boolean; readonly content?: ReadonlyArray<{ readonly text: string }> }
}

describe("cello mcp over stdio", () => {
  // UNDER_LOAD: the process is the point; it starts, answers three messages and exits when stdin closes. About 0.6 s idle.
  it.live("answers initialize and a tool call as the folder's project, and exits when stdin closes", () =>
    Effect.gen(function* () {
      const dataDir = yield* tempDataDir
      const { port } = yield* startServer(dataDir)
      const human = yield* connect(port)
      const repo = gitRepo(dataDir, "cello")
      const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
      yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL", repoPath: repo })
      const proc = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.spawn([process.execPath, BIN, "mcp"], {
            cwd: repo,
            env: { PATH: process.env.PATH ?? "", HOME: TEST_HOME, CELLO_PORT: String(port), CODEX_THREAD_ID: "t1" },
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
          })
        ),
        (p) => Effect.promise(async () => {
          if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL")
          await p.exited
        }),
      )
      const messages = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "task_create", arguments: { items: [{ title: "From MCP" }] } } },
      ]
      void proc.stdin.write(messages.map((m) => `${JSON.stringify(m)}\n`).join(""))
      // Reads stdout until the call's answer arrives, then closes stdin, as a client that's done does.
      const reader = proc.stdout.getReader()
      const decoder = new TextDecoder()
      let stdout = ""
      yield* Effect.promise(async () => {
        while (!stdout.split("\n").some((l) => l.includes('"id":2'))) {
          const { value, done } = await reader.read()
          if (done) break
          stdout += decoder.decode(value)
        }
        void proc.stdin.end()
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          stdout += decoder.decode(value)
        }
      })
      const code = yield* Effect.promise(() => proc.exited)
      const out = stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Answer)
      expect(out.find((m) => m.id === 1)?.result.serverInfo?.name).toBe("cello")
      const call = out.find((m) => m.id === 2)?.result
      expect(call?.isError).toBe(false)
      expect(call?.content?.[0]?.text).toContain("Created CEL-1")
      const { task, history } = yield* human["task.get"]({ key: "CEL-1" })
      expect(task.title).toBe("From MCP")
      expect(JSON.stringify(history)).toContain("Codex")
      expect(code).toBe(0)
    }).pipe(Effect.scoped), UNDER_LOAD.timeout)
})
