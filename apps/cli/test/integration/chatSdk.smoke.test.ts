// CEL-153: Cello chat with the real Agent SDK and the user's own `claude`, against a test server. Off unless
// CELLO_CHAT_SMOKE=1 (it spends a real turn): run by hand when the SDK or Claude Code version changes.
//   CELLO_CHAT_SMOKE=1 bun --bun vitest run apps/cli/test/integration/chatSdk.smoke.test.ts
// One small turn on sonnet at low effort; the session is deleted after. It checks what the fake can't: only `cello`
// loads, a handler finds its tool call in `_meta`, and `@file` in a message attaches nothing (verbatimPrompts).
// Then one word on haiku: a model and effort picked between replies switch the live query, with no new claude.
import { describeFailure } from "@cello/client/commands/describeError"
import * as fs from "node:fs"
import { CelloClient, newCommandId } from "@cello/client/client"
import type { ChatEvent } from "@cello/domain/chat"
import { CHAT_SOURCE } from "@cello/domain/origin"
import { SOURCE_HEADER } from "@cello/contract/rpcs"
import { findClaude, signInSettings } from "@cello/host/claudeCode"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { connect } from "../../../server/test/integration/harness.ts"
import { TaskActions } from "@cello/client/TaskActions"
import { ChatAgent, lockdownBreach } from "../../src/chat/ChatAgent.ts"
import { type ChatQuery, ClaudeQuery, type SDKMessage } from "../../src/chat/ClaudeQuery.ts"
import { chatFolder } from "../../src/chat/threads.ts"
import { UNDER_LOAD } from "./underLoad.ts"

describe.skipIf(process.env.CELLO_CHAT_SMOKE !== "1")("Cello chat with the real SDK", () => {
  // A real claude and a real model turn: about 10 s idle.
  it.live("one turn: only cello loads, the handler knows its call, an @file stays text", () =>
    Effect.gen(function* () {
      const dataDir = yield* tempDataDir
      const { port } = yield* startServer(dataDir)
      const human = yield* connect(port)
      const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
      const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL" })
      yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Sidebar" })
      const boardUrl = `http://127.0.0.1:${port}`
      const chatDir = `${dataDir}/chat`
      fs.mkdirSync(chatFolder(chatDir, boardUrl), { recursive: true })
      fs.writeFileSync(`${chatFolder(chatDir, boardUrl)}/secret.txt`, "PINEAPPLE-42")

      const real = Context.get(yield* Layer.build(ClaudeQuery.layer), ClaudeQuery)
      const asked: string[] = []
      const handled: Array<string | undefined> = []
      let live: ChatQuery | null = null
      let chatQueries = 0
      const results: Array<Extract<SDKMessage, { type: "result" }>> = []
      const inits: Array<Extract<SDKMessage, { type: "system"; subtype: "init" }>> = []
      // The real SDK, with the ids canUseTool and the handlers see written down.
      const spy = ClaudeQuery.of({
        ...real,
        query: (prompt, options) => {
          const query = real.query(prompt, {
            ...options,
            canUseTool: (name, input, extra) => {
              asked.push(extra.toolUseID)
              return options.canUseTool!(name, input, extra)
            },
            celloTools: options.celloTools.map((t) => ({
              ...t,
              handler: (args, extra) => {
                handled.push((extra as { _meta?: Record<string, string> })._meta?.["claudecode/toolUseId"])
                return t.handler(args, extra)
              },
            })),
          })
          if (options.persistSession !== false) {
            live = query
            chatQueries++
          }
          // The same query, with each init message written down on its way to the agent.
          return {
            interrupt: () => query.interrupt(),
            close: () => query.close(),
            accountInfo: () => query.accountInfo(),
            initializationResult: () => query.initializationResult(),
            mcpServerStatus: () => query.mcpServerStatus(),
            setModel: (model) => query.setModel(model),
            applyFlagSettings: (settings) => query.applyFlagSettings(settings),
            async *[Symbol.asyncIterator]() {
              for await (const m of query) {
                if (m.type === "system" && m.subtype === "init") inits.push(m)
                if (m.type === "result") results.push(m)
                yield m
              }
            },
          }
        },
      })

      const events: ChatEvent[] = []
      let ended: () => void = () => {}
      let turnEnded = new Promise<void>((resolve) => {
        ended = resolve
      })
      const agent = Context.get(
        yield* Layer.build(ChatAgent.layer({
          chatDir,
          boardUrl,
          env: process.env,
          version: "0.9.0",
          flavor: "release",
          emit: (event) => {
            events.push(event)
            if (event.kind === "turnEnded") ended()
          },
          findClaude: () => findClaude(process.env),
          signIn: () => signInSettings(process.env),
          // The user's servers stay out of the smoke test: it checks Cello's own lockdown.
          readMcpServers: async () => [],
          now: () => Date.now(),
          timeZone: "Asia/Bangkok",
          explain: describeFailure,
          upload: () => Effect.die("the smoke test sends no files"),
        }).pipe(
          Layer.provide(TaskActions.layer),
          Layer.provide(Layer.succeed(ClaudeQuery)(spy)),
          Layer.provide(Layer.succeed(CelloClient)(yield* connect(port, { [SOURCE_HEADER]: CHAT_SOURCE }))),
        )),
        ChatAgent,
      )

      yield* agent.send({
        kind: "send",
        text: "Call task_list once for project CEL in column Backlog. Reply with the task titles, then: if the content of @secret.txt is in your context, quote it; else write NOFILE.",
        workspaceId,
        projectKey: "CEL",
        taskKey: null,
      })
      yield* Effect.promise(() => turnEnded)
      expect(events.at(-1), JSON.stringify(events.filter((e) => e.kind === "error"))).toEqual({ kind: "turnEnded", reason: "done" })
      const reply = events.flatMap((e) => (e.kind === "delta" ? [e.text] : [])).join("")
      expect(reply).toContain("Sidebar")
      expect(reply).not.toContain("PINEAPPLE")

      expect(asked.length).toBeGreaterThan(0)
      expect(handled).toEqual(asked)
      const servers = yield* Effect.promise(() => live!.mcpServerStatus())
      expect(servers.map((s) => s.name)).toEqual(["cello"])
      // Only cello's tools, no skills, and no plugins but Claude Code's built-in ones: what lockdownBreach checks.
      expect(inits.length).toBeGreaterThan(0)
      for (const init of inits) {
        expect({ tools: init.tools, skills: init.skills, plugins: init.plugins.filter((p) => p.path !== "builtin"), breach: lockdownBreach(init) }).toEqual({
          tools: expect.arrayContaining(["mcp__cello__task_list"]),
          skills: [],
          plugins: [],
          breach: null,
        })
      }

      // A model and effort picked between replies: the same query runs the next one on them.
      turnEnded = new Promise<void>((resolve) => {
        ended = resolve
      })
      yield* agent.setModel("haiku", "medium")
      yield* agent.send({ kind: "send", text: "Reply with the single word OK.", workspaceId, projectKey: "CEL", taskKey: null })
      yield* Effect.promise(() => turnEnded)
      expect(events.at(-1), JSON.stringify(events.filter((e) => e.kind === "error"))).toEqual({ kind: "turnEnded", reason: "done" })
      expect(chatQueries).toBe(1)
      expect(Object.keys(results.at(-1)!.modelUsage).join(" ")).toContain("haiku")

      const threads = yield* Effect.promise(() => real.listSessions(chatFolder(chatDir, boardUrl)))
      for (const { sessionId } of threads) yield* agent.deleteThread(sessionId)
    // Three times UNDER_LOAD: a real claude starts, then a model turn and a tool call ride on it, then a short turn
    // on haiku (about 15 s idle).
    }).pipe(Effect.scoped), UNDER_LOAD.timeout * 3)
})
