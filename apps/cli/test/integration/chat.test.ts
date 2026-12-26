// CEL-153: Cello chat's agent against a real server, with a fake ClaudeQuery in place of the Agent SDK. The fake
// plays a script per user message, calling the tools as claude would: canUseTool first, then the handler with its
// tool call's id in `_meta`. Everything else (the board, TaskActions, the event stream) is real.
import { CelloClient, newCommandId } from "@cello/client/client"
import { applyChatEvent, type BoardApproval, EXTERNAL_DENIED, initialChatState, type ChatEvent } from "@cello/domain/chat"
import { CHAT_SOURCE } from "@cello/domain/origin"
import type { ClaudeProbe } from "@cello/host/claudeCode"
import { SOURCE_HEADER } from "@cello/contract/rpcs"
import { parseVersion } from "@cello/release/updates"
import { APP_VERSION } from "@cello/release/version"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import * as fs from "node:fs"
import * as path from "node:path"
import { connect } from "../../../server/test/integration/harness.ts"
import { TaskActions } from "@cello/client/TaskActions"
import { ChatAgent } from "../../src/chat/ChatAgent.ts"
import { postUpload } from "../../src/connect.ts"
import { explain } from "../../src/errors.ts"
import { type ChatQuery, ClaudeQuery, type QueryOptions, type SDKMessage, type SDKUserMessage } from "../../src/chat/ClaudeQuery.ts"
import { TOO_LONG } from "../../src/chat/ndjson.ts"
import { type FoundServer, readServers } from "../../src/chat/mcpServers.ts"
import { CANCELLED, CLOSED, NOT_APPROVED } from "../../src/chat/policy.ts"
import { serveLines } from "../../src/chat/serve.ts"

/** A 1x1 PNG, base64: comments take images. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="

const CLAUDE = { kind: "found", path: "/fake/claude", version: "2.1.333", PATH: "/fake" } as const

/** A CLI one patch newer than the test board, which runs this checkout's APP_VERSION. */
const NEXT_PATCH = (() => {
  const { major, minor, patch } = parseVersion(APP_VERSION)!
  return `${major}.${minor}.${patch + 1}`
})()

/** What a script can do in one turn. */
interface Turn {
  readonly text: string
  readonly options: QueryOptions
  /** Calls a tool as claude does: canUseTool, then the handler with the input canUseTool returned. */
  readonly call: (toolUseId: string, tool: string, args: Record<string, unknown>, options?: HandlerOptions) => Promise<ToolAnswer>
  /** Runs the handler alone, as an SDK that skipped canUseTool would. */
  readonly run: (toolUseId: string, tool: string, args: Record<string, unknown>, options?: HandlerOptions) => Promise<ToolAnswer>
  /** Asks canUseTool about a call to one of the user's servers, as claude does; true when it may run. */
  readonly callExternal: (toolUseId: string, server: string, tool: string, args: Record<string, unknown>) => Promise<{ readonly allowed: boolean; readonly message?: string }>
  /** Settles when the agent interrupts the turn. */
  readonly interrupted: Promise<void>
}
type Script = (turn: Turn) => AsyncIterable<SDKMessage>
/** `input`: what canUseTool approved, which the handler ran. */
type ToolAnswer = { readonly text: string; readonly isError: boolean; readonly denied: boolean; readonly input?: unknown; readonly data?: unknown }
/** `meta: false`: the handler gets no `_meta` with its tool call's id. `before`: the handler starts once it settles. */
type HandlerOptions = { readonly meta?: boolean; readonly before?: Promise<void> }

const msg = (value: unknown) => value as SDKMessage
const streamStart = (id: string) => msg({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id } } })
const delta = (text: string) => msg({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } })
const assistant = (content: unknown[], error?: string) => msg({ type: "assistant", parent_tool_use_id: null, message: { content }, ...(error ? { error } : {}) })
const toolUse = (id: string, tool: string, input: unknown) => assistant([{ type: "tool_use", id, name: `mcp__cello__${tool}`, input }])
const externalUse = (id: string, server: string, tool: string, input: unknown) => assistant([{ type: "tool_use", id, name: `mcp__${server}__${tool}`, input }])
const toolResult = (id: string, result: { text: string; isError: boolean }) =>
  msg({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: result.text }], is_error: result.isError }] } })
const result = (subtype = "success", extra: Record<string, unknown> = {}) => msg({ type: "result", subtype, ...extra })

/** A reply with `text`, streamed. */
const reply = (text: string): Script =>
  async function* () {
    yield streamStart("m1")
    yield delta(text)
    yield result()
  }

/** One tool call, then a reply. */
const useTool = (tool: string, args: Record<string, unknown>, seen: Array<{ text: string; isError: boolean; denied: boolean }>): Script =>
  async function* ({ call }) {
    yield toolUse("tu1", tool, args)
    const answer = await call("tu1", tool, args)
    seen.push(answer)
    yield toolResult("tu1", answer)
    yield* reply("Done.")({} as Turn)
  }

/** How the fake answers accountInfo; read at each call, so a test can change it. */
interface FakeOptions {
  signedIn?: boolean | "throws"
  /** false: interrupt() doesn't abort a running handler's signal (an SDK that doesn't). */
  interruptAborts?: boolean
  /** true: setModel and applyFlagSettings reject, as an SDK that can't switch a live query would. */
  switchFails?: boolean
  /** What mcpServerStatus answers: each server's tools and their annotations. */
  serverStatus?: ReadonlyArray<{ name: string; status: string; source?: string; tools?: ReadonlyArray<{ name: string; annotations?: Record<string, boolean> }> }>
  /** mcpServerStatus calls `asked`, then answers once `answer` settles. */
  statusGate?: { readonly asked: () => void; readonly answer: Promise<void> }
}

/** A fake Agent SDK: each query plays the next script for each user message; sessions live in memory. */
const fakeClaude = (scripts: Script[], options: FakeOptions = {}) => {
  const queries: Array<{ options: QueryOptions; texts: string[]; contents: unknown[]; closed: boolean; interrupts: number; switches: string[]; statusAsks: number }> = []
  const sessions = new Map<string, { summary: string; lastModified: number; messages: Array<{ type: "user" | "assistant"; message: unknown }> }>()
  const service = ClaudeQuery.of({
    query: (prompt: AsyncIterable<SDKUserMessage>, queryOptions: QueryOptions): ChatQuery => {
      const record = { options: queryOptions, texts: [] as string[], contents: [] as unknown[], closed: false, interrupts: 0, switches: [] as string[], statusAsks: 0 }
      queries.push(record)
      let interrupt = () => {}
      // As the SDK's: interrupt() aborts the turn's permission prompts and running tool calls.
      let aborts = new AbortController()
      const run: Turn["run"] = async (toolUseId, tool, args, options = {}) => {
        const handler = queryOptions.celloTools.find((t) => t.name === tool)!
        await options.before
        const answer = await handler.handler(args, {
          signal: aborts.signal,
          ...(options.meta === false ? {} : { _meta: { "claudecode/toolUseId": toolUseId } }),
        })
        const text = (answer.content[0] as { text: string }).text
        return { text, isError: answer.isError === true, denied: false, ...(answer.structuredContent === undefined ? {} : { data: answer.structuredContent }) }
      }
      const call: Turn["call"] = async (toolUseId, tool, args, options) => {
        const decision = await queryOptions.canUseTool!(`mcp__cello__${tool}`, args, {
          signal: aborts.signal,
          toolUseID: toolUseId,
          mcpServer: { name: "cello", source: "sdk" },
        } as never)
        if (decision?.behavior !== "allow") return { text: (decision as { message: string }).message, isError: true, denied: true }
        return { ...(await run(toolUseId, tool, decision.updatedInput ?? args, options)), input: decision.updatedInput }
      }
      const callExternal: Turn["callExternal"] = async (toolUseId, server, tool, args) => {
        const decision = await queryOptions.canUseTool!(`mcp__${server}__${tool}`, args, {
          signal: aborts.signal,
          toolUseID: toolUseId,
          mcpServer: { name: server, source: "dynamic" },
          title: `Run ${tool}`,
        } as never)
        return decision?.behavior === "allow" ? { allowed: true } : { allowed: false, message: (decision as { message: string }).message }
      }
      async function* messages(): AsyncGenerator<SDKMessage> {
        for await (const user of prompt) {
          // A message with files (CEL-245) is blocks: its words are the first text block.
          const content = user.message.content
          const text = typeof content === "string" ? content : (content as Array<{ type: string; text?: string }>).find((b) => b.type === "text")?.text ?? ""
          record.texts.push(text)
          record.contents.push(content)
          if (queryOptions.sessionId !== undefined && !sessions.has(queryOptions.sessionId)) {
            sessions.set(queryOptions.sessionId, { summary: queryOptions.title ?? "", lastModified: sessions.size, messages: [] })
          }
          const interrupted = new Promise<void>((resolve) => {
            interrupt = resolve
          })
          yield* scripts.shift()!({ text, options: queryOptions, call, run, callExternal, interrupted })
        }
      }
      const iterator = messages()
      return {
        [Symbol.asyncIterator]: () => iterator,
        interrupt: async () => {
          record.interrupts++
          if (options.interruptAborts !== false) {
            aborts.abort()
            aborts = new AbortController()
          }
          interrupt()
        },
        close: () => {
          record.closed = true
        },
        accountInfo: async () => {
          if (options.signedIn === "throws") throw new Error("Claude Code process exited with code 1")
          return options.signedIn === false ? { tokenSource: "none" } : { tokenSource: "ANTHROPIC_AUTH_TOKEN" }
        },
        initializationResult: async () => {
          const id = queryOptions.resume
          if (id !== undefined && !sessions.has(id)) throw new Error(`No conversation found with session ID: ${id}`)
          return {} as never
        },
        mcpServerStatus: async () => {
          record.statusAsks++
          options.statusGate?.asked()
          await options.statusGate?.answer
          return (options.serverStatus ?? []) as never
        },
        setModel: async (model) => {
          if (options.switchFails) throw new Error("Claude Code process exited with code 1")
          record.switches.push(`model ${model}`)
        },
        applyFlagSettings: async (settings) => {
          if (options.switchFails) throw new Error("Claude Code process exited with code 1")
          record.switches.push(`effort ${settings.effortLevel}`)
        },
      }
    },
    listSessions: async () => [...sessions].map(([sessionId, s]) => ({ sessionId, summary: s.summary, lastModified: s.lastModified })),
    getSessionMessages: async (id) => sessions.get(id)?.messages ?? [],
    // The SDK's own sentence for a session that isn't there.
    renameSession: async (id, title) => {
      const session = sessions.get(id)
      if (!session) throw new Error(`Session ${id} not found in project directory for /x`)
      session.summary = title
    },
    deleteSession: async (id) => {
      if (!sessions.delete(id)) throw new Error(`Session ${id} not found in project directory for /x`)
    },
  })
  /** The chat's queries, without the sign-in checks status makes. */
  const chats = () => queries.filter((q) => q.options.persistSession !== false)
  const probes = () => queries.filter((q) => q.options.persistSession === false)
  return { service, queries, chats, probes, sessions }
}

/** What `next` resolves to: a card is typed as the board's, which most tests open (an external one is checked with toEqual). */
type Next<K extends ChatEvent["kind"]> = K extends "approvalRequested" ? BoardApproval : Extract<ChatEvent, { kind: K }>

/** Every event, and `next(kind)`: the first one of that kind after the last one taken. */
const recorder = () => {
  const events: ChatEvent[] = []
  let seen = 0
  let waiters: Array<() => boolean> = []
  const emit = (event: ChatEvent) => {
    events.push(event)
    waiters = waiters.filter((look) => !look())
  }
  const next = <K extends ChatEvent["kind"]>(kind: K) =>
    Effect.promise(() =>
      new Promise<Next<K>>((resolve) => {
        const look = () => {
          while (seen < events.length) {
            const event = events[seen++]!
            if (event.kind === kind) {
              resolve(event as Next<K>)
              return true
            }
          }
          return false
        }
        if (!look()) waiters.push(look)
      })
    )
  return { events, emit, next }
}

/** A board with CEL ("Cello": CEL-1 "Sidebar" labelled ui, CEL-2 "Toolbar") and chat's agent on it. */
/** `version`: the CLI's, against the board's APP_VERSION (the default). */
/** `servers`: the user's Claude Code config's `mcpServers`. */
const setup = (
  scripts: Script[],
  options: FakeOptions & { readonly findClaude?: () => Promise<ClaudeProbe>; readonly version?: string; readonly servers?: Record<string, unknown> } = {},
) =>
  Effect.gen(function* () {
    const dataDir = yield* tempDataDir
    const { port } = yield* startServer(dataDir)
    const human = yield* connect(port)
    const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
    const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL" })
    const labels = []
    for (const name of ["ui", "server"]) labels.push((yield* human["label.create"]({ commandId: newCommandId(), projectId: project.id, name, color: "#3B82F6" })).result)
    yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Sidebar", labelIds: [labels[0]!.id] })
    yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Toolbar" })
    const chatClient = yield* connect(port, { [SOURCE_HEADER]: CHAT_SOURCE })
    const claude = fakeClaude(scripts, options)
    const recorded = recorder()
    const endpoint = { kind: "local", port, httpUrl: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}/ws` } as const
    // Built in the test's scope: the agent's query and board stream live until the test ends.
    const agent = Context.get(yield* Layer.build(
      ChatAgent.layer({
        chatDir: `${dataDir}/chat`,
        boardUrl: `http://127.0.0.1:${port}`,
        env: { HOME: dataDir, ANTHROPIC_API_KEY: "leak", PATH: "/usr/bin" },
        version: options.version ?? APP_VERSION,
        flavor: "release",
        emit: recorded.emit,
        findClaude: options.findClaude ?? (async () => CLAUDE),
        signIn: () => ({ env: { ANTHROPIC_BASE_URL: "https://gateway.example", ANTHROPIC_AUTH_TOKEN: "sk-secret-token" }, apiKeyHelper: "~/bin/key" }),
        readMcpServers: async (): Promise<ReadonlyArray<FoundServer>> => readServers({ HOME: dataDir }, () => JSON.stringify({ mcpServers: options.servers ?? {} })),
        now: () => Date.UTC(2026, 11, 1, 5, 0),
        timeZone: "Asia/Bangkok",
        explain: (error) => explain(error, { endpoint, now: Date.now() }),
        upload: (name, bytes) => postUpload(endpoint, Date.now)(name, new Uint8Array(bytes)),
      }).pipe(Layer.provide(TaskActions.layer), Layer.provide(Layer.succeed(ClaudeQuery)(claude.service)), Layer.provide(Layer.succeed(CelloClient)(chatClient))),
    ), ChatAgent)
    const send = (text: string, scope: { projectKey?: string | null; taskKey?: string | null } = {}) =>
      agent.send({ kind: "send", text, workspaceId, projectKey: scope.projectKey === undefined ? "CEL" : scope.projectKey, taskKey: scope.taskKey ?? null })
    return { agent, claude, ...recorded, send, human, project, workspaceId, port, dataDir }
  })

describe("Cello chat", () => {
  it.live("a first message starts one locked-down query with the thread's id and title, and the board in the message", () =>
    Effect.gen(function* () {
      const { claude, next, send, events } = yield* setup([reply("Hi there.")])
      yield* send("What's open in the sidebar?", { taskKey: "CEL-1" })
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "done" })
      expect(events.filter((e) => e.kind !== "status" && e.kind !== "threads").map((e) => e.kind)).toEqual(["threadOpened", "userMessage", "delta", "turnEnded"])
      expect(events.find((e) => e.kind === "delta")).toEqual({ kind: "delta", messageId: "m1", text: "Hi there." })
      const { threads } = yield* next("threads")
      expect(threads).toEqual([{ sessionId: expect.any(String), title: "What's open in the sidebar?", updatedAt: 0 }])
      expect(events.find((e) => e.kind === "threadOpened")).toEqual({ kind: "threadOpened", sessionId: threads[0]!.sessionId, mode: "live", items: [] })
      const folded = events.reduce(applyChatEvent, initialChatState)
      expect(folded).toMatchObject({
        sessionId: threads[0]!.sessionId,
        mode: "live",
        running: false,
        items: [{ kind: "user", text: "What's open in the sidebar?" }, { kind: "assistant", id: "m1", text: "Hi there." }],
      })

      const [query] = claude.chats()
      expect(claude.chats()).toHaveLength(1)
      expect(query!.options).toMatchObject({
        model: "sonnet",
        tools: [],
        strictMcpConfig: true,
        settingSources: [],
        settings: {
          apiKeyHelper: "~/bin/key",
          disableClaudeAiConnectors: true,
          disableAllHooks: true,
          syncClaudeAiPlugins: false,
          syncClaudeAiSkills: false,
          disableBundledSkills: true,
        },
        skills: [],
        extraArgs: { "disable-slash-commands": null },
        verbatimPrompts: true,
        includePartialMessages: true,
        maxTurns: 15,
        pathToClaudeCodeExecutable: "/fake/claude",
        sessionId: threads[0]!.sessionId,
        title: "What's open in the sidebar?",
      })
      expect(query!.options.allowedTools).toBeUndefined()
      expect(query!.options.cwd).toMatch(/\/chat\/127\.0\.0\.1-\d+\/work$/)
      expect(query!.options.env).toMatchObject({ PATH: "/fake", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", ANTHROPIC_AUTH_TOKEN: "sk-secret-token" })
      expect(query!.options.env!.ANTHROPIC_API_KEY).toBeUndefined()
      // Everything but env reaches claude's command line (settings as --settings), where ps shows it.
      expect(JSON.stringify({ ...query!.options, env: undefined })).not.toContain("sk-secret-token")
      expect(query!.options.disallowedTools).toEqual(expect.arrayContaining(["Bash", "Agent", "Task", "Skill", "ToolSearch", "ListMcpResourcesTool", "ReadMcpResourceTool"]))
      const [text] = query!.texts
      expect(text).toContain("<board_context>")
      expect(text).toContain("Current project: CEL")
      expect(text).toContain('Open in the viewer: CEL-1 "Sidebar"')
      expect(text!.endsWith("What's open in the sidebar?")).toBe(true)
    }).pipe(Effect.scoped))

  it.live("the next message goes to the same query; a new chat closes it and starts another", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send, events } = yield* setup([reply("One."), reply("Two."), reply("Three.")])
      yield* send("first")
      yield* next("turnEnded")
      yield* send("second")
      yield* next("turnEnded")
      // First conversation announced its sessionId once, not again on the second message.
      expect(events.filter((e) => e.kind === "threadOpened")).toHaveLength(1)
      const firstId = events.find((e) => e.kind === "threadOpened")!.sessionId
      expect(events.reduce(applyChatEvent, initialChatState)).toMatchObject({
        sessionId: firstId,
        items: [
          { kind: "user", text: "first" },
          { kind: "assistant", text: "One." },
          { kind: "user", text: "second" },
          { kind: "assistant", text: "Two." },
        ],
      })
      // Renaming the first conversation updates the thread matching state.sessionId.
      yield* agent.renameThread(firstId, "First chat renamed")
      expect((yield* next("threads")).threads).toMatchObject([{ sessionId: firstId, title: "First chat renamed" }])
      expect(claude.chats()).toHaveLength(1)
      expect(claude.chats()[0]!.texts).toHaveLength(2)
      yield* agent.newChat(undefined)
      expect(claude.chats()[0]!.closed).toBe(true)
      const opened = yield* next("threadOpened")
      expect(opened).toMatchObject({ mode: "live", items: [] })
      yield* send("third")
      yield* next("turnEnded")
      expect(claude.chats()).toHaveLength(2)
      expect(claude.chats()[1]!.options.sessionId).toBe(opened.sessionId)
    }).pipe(Effect.scoped))

  it.live("a read tool runs at once, as `cello mcp` serves it: the CLI's text, its links as data; its row keeps its line", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { next, send, events } = yield* setup([useTool("task_list", { project: "CEL", column: "Backlog", label: "ui" }, seen)])
      yield* send("What's labelled ui?")
      expect(yield* next("toolStarted")).toEqual({ kind: "toolStarted", toolUseId: "tu1", tool: "task_list", summary: "Listing tasks in Backlog" })
      expect(yield* next("toolFinished")).toMatchObject({ toolUseId: "tu1", ok: true, summary: "Listing tasks in Backlog" })
      yield* next("turnEnded")
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)
      expect(seen[0]).toMatchObject({ isError: false, denied: false, data: { links: { "CEL-1": "cello://CEL-1" } } })
      expect(seen[0]!.text).toContain("CEL-1")
      expect(seen[0]!.text).not.toContain("CEL-2")
    }).pipe(Effect.scoped))

  it.live("a call without project is about the panel's; with all projects it's told to pick one", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { next, send } = yield* setup([useTool("task_list", { column: "Backlog" }, seen), useTool("task_list", { column: "Backlog" }, seen)])
      yield* send("What's open?")
      yield* next("turnEnded")
      expect(seen[0]!.text).toContain("CEL-2")
      yield* send("And everywhere?", { projectKey: null })
      yield* next("turnEnded")
      expect(seen[1]).toEqual({ text: "No project here: pass project, one of CEL.", isError: true, denied: false })
    }).pipe(Effect.scoped))

  it.live("a name that matches nothing comes back as a sentence the model can act on", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { next, send } = yield* setup([useTool("task_list", { project: "CEL", label: "uii" }, seen)])
      yield* send("list")
      const finished = yield* next("toolFinished")
      yield* next("turnEnded")
      expect(seen[0]).toMatchObject({ isError: true, denied: false })
      expect(seen[0]!.text).toContain('"uii"')
      expect(finished).toMatchObject({ ok: false, summary: seen[0]!.text })
    }).pipe(Effect.scoped))

  it.live("an input that doesn't fit its tool is refused with the tool's own sentence", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { next, send } = yield* setup([useTool("task_get", { key: "CEL-1", status: "Todo" }, seen)])
      yield* send("CEL-1?")
      yield* next("turnEnded")
      expect(seen[0]).toEqual({ isError: true, denied: false, text: `task_get's input doesn't fit: there's no field "status".` })
    }).pipe(Effect.scoped))

  it.live("task_get and cello_search give each task its link", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { next, send } = yield* setup([useTool("task_get", { key: "CEL-1" }, seen), useTool("cello_search", { query: "CEL-1" }, seen)])
      for (const text of ["a", "b"]) {
        yield* send(text)
        yield* next("turnEnded")
      }
      expect(seen[0]).toMatchObject({ isError: false, data: { task: { key: "CEL-1" }, links: { "CEL-1": "cello://CEL-1" } } })
      expect(seen[0]!.text).toContain("cello://CEL-1")
      expect(seen[1]).toMatchObject({ isError: false, data: { jump: { taskKey: "CEL-1" }, links: { "CEL-1": "cello://CEL-1" } } })
    }).pipe(Effect.scoped))

  it.live("Stop interrupts the running reply, which ends as stopped", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send } = yield* setup([
        async function* ({ interrupted }) {
          yield streamStart("m1")
          yield delta("Thinking")
          await interrupted
          yield result("error_during_execution")
        },
      ])
      yield* send("long one")
      yield* next("delta")
      yield* agent.stop()
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "stopped" })
      expect(claude.chats()[0]!.interrupts).toBe(1)
    }).pipe(Effect.scoped))

  it.live("a failed sign-in on the first turn says signed-out, though the result says success", () =>
    Effect.gen(function* () {
      const { claude, next, send } = yield* setup([
        async function* () {
          yield assistant([{ type: "text", text: "Invalid API key" }], "authentication_failed")
          yield result("success")
        },
        reply("Hi."),
      ])
      yield* send("hi")
      yield* next("status")
      expect(yield* next("status")).toMatchObject({ status: "signed-out" })
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "error" })
      // Its claude is closed, so Retry after signing in starts a fresh one that reads the new sign-in.
      expect(claude.chats()[0]!.closed).toBe(true)
      yield* send("again")
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "done" })
      expect(claude.chats()).toHaveLength(2)
    }).pipe(Effect.scoped))

  it.live("a usage limit says when it resets, in the board's time zone", () =>
    Effect.gen(function* () {
      const resetsAt = Date.UTC(2026, 11, 1, 8, 30) / 1000
      const { next, send } = yield* setup([
        async function* () {
          yield msg({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt } })
          yield assistant([{ type: "text", text: "limit" }], "rate_limit")
          yield result("success")
        },
      ])
      yield* send("hi")
      expect(yield* next("error")).toEqual({ kind: "error", error: "rate-limit", message: "Claude's usage limit is reached. It resets at 15:30.", resetsAt: resetsAt * 1000 })
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "error" })
    }).pipe(Effect.scoped))

  it.live("a claude that isn't signed in is reported before anything is sent", () =>
    Effect.gen(function* () {
      const { claude, events, send } = yield* setup([], { signedIn: false })
      yield* send("hi")
      expect(events).toEqual([{ kind: "status", status: "signed-out", detail: expect.any(String), claude: { path: "/fake/claude", version: "2.1.333" } }])
      expect(claude.queries.map((q) => q.options.persistSession)).toEqual([false])
    }).pipe(Effect.scoped))

  it.live("threads: open one Claude Code still has, rename it, delete it", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send } = yield* setup([reply("One.")])
      yield* send("first")
      yield* next("turnEnded")
      const { threads } = yield* next("threads")
      const id = threads[0]!.sessionId
      claude.sessions.get(id)!.messages.push(
        { type: "user", message: { role: "user", content: "<board_context>\nNow: x\n</board_context>\n\nfirst" } },
        { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "One." }] } },
      )
      yield* agent.openThread(id)
      expect(yield* next("threadOpened")).toEqual({
        kind: "threadOpened",
        sessionId: id,
        mode: "live",
        items: [{ kind: "user", text: "first" }, { kind: "assistant", id: "m1", text: "One." }],
      })
      expect(claude.chats().at(-1)!.options.resume).toBe(id)

      yield* agent.renameThread(id, "Renamed")
      expect((yield* next("threads")).threads).toMatchObject([{ sessionId: id, title: "Renamed" }])

      yield* agent.deleteThread(id)
      expect((yield* next("threadOpened")).sessionId).not.toBe(id)
      expect(yield* next("threads")).toEqual({ kind: "threads", threads: [] })
    }).pipe(Effect.scoped))

  it.live("a thread Claude Code no longer has opens expired", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send, events } = yield* setup([])
      yield* agent.openThread("6f1c0a3e-1b2c-4d5e-8f90-123456789abc")
      expect(yield* next("threadOpened")).toMatchObject({ mode: "expired", items: [] })
      // The claude that failed to resume it is closed, not left running.
      expect(claude.chats().at(-1)).toMatchObject({ closed: true, options: { resume: "6f1c0a3e-1b2c-4d5e-8f90-123456789abc" } })
      yield* send("hi")
      expect(events.at(-1)).toMatchObject({ kind: "error", message: "This chat can't continue. Start a new chat from here." })
    }).pipe(Effect.scoped))

  it.live("a claude that loaded more than Cello's tools is closed before it answers", () =>
    Effect.gen(function* () {
      const { claude, next, send, events } = yield* setup([
        async function* () {
          yield msg({ type: "system", subtype: "init", tools: ["mcp__cello__task_list", "Bash"], skills: ["review"], plugins: [], mcp_servers: [] })
          yield streamStart("m1")
          yield delta("leaked")
          yield result()
        },
      ])
      yield* send("hi")
      expect((yield* next("error")).message).toContain("loaded more than Cello's tools (Bash, skill review)")
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "error" })
      expect(events.some((e) => e.kind === "delta")).toBe(false)
      expect(claude.chats()[0]!.closed).toBe(true)
    }).pipe(Effect.scoped))

  it.live("a reply that ends with an error, not stopped, says so", () =>
    Effect.gen(function* () {
      const { next, send } = yield* setup([
        async function* () {
          yield streamStart("m1")
          yield result("error_during_execution")
        },
      ])
      yield* send("hi")
      expect(yield* next("error")).toMatchObject({ error: "other", message: "Claude Code stopped the reply with an error. Try again." })
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "error" })
    }).pipe(Effect.scoped))

  it.live("a claude that dies after answering: a short message, and the next one resumes the thread", () =>
    Effect.gen(function* () {
      const { claude, next, send } = yield* setup([
        async function* () {
          yield streamStart("m1")
          yield assistant([{ type: "text", text: "Hi" }])
          throw new Error("Claude Code process exited with code 1\nstderr: apiKeyHelper printed sk-from-helper")
        },
        reply("Back."),
      ])
      yield* send("hi")
      const error = yield* next("error")
      expect(error.message).toBe("Claude Code exited with code 1. Try again.")
      yield* next("turnEnded")
      yield* send("again")
      yield* next("turnEnded")
      const [first, second] = claude.chats()
      expect(second!.options.resume ?? second!.options.sessionId).toBe(first!.options.sessionId)
    }).pipe(Effect.scoped))

  it.live("a chat started from an old one keeps the old one's summary until a turn succeeds", () =>
    Effect.gen(function* () {
      const failed: Script = async function* () {
        yield result("error_during_execution")
      }
      const { agent, claude, next, send } = yield* setup([reply("One."), failed, reply("Two."), reply("Three.")])
      yield* send("first")
      yield* next("turnEnded")
      const old = claude.chats()[0]!.options.sessionId!
      claude.sessions.get(old)!.messages.push({ type: "user", message: { role: "user", content: "first" } })
      yield* agent.newChat(old)
      yield* next("threadOpened")
      for (const text of ["a", "b", "c"]) {
        yield* send(text)
        yield* next("turnEnded")
      }
      expect(claude.chats()[1]!.texts.map((t) => t.startsWith("<earlier_chat>\nUser: first\n</earlier_chat>"))).toEqual([true, true, false])
    }).pipe(Effect.scoped))

  it.live("renaming or deleting a chat Claude Code doesn't have is done, and sends the list again", () =>
    Effect.gen(function* () {
      const { agent, events } = yield* setup([])
      const gone = "6f1c0a3e-1b2c-4d5e-8f90-123456789abc"
      yield* agent.renameThread(gone, "New name")
      yield* agent.deleteThread(gone)
      expect(events).toEqual([{ kind: "threads", threads: [] }, { kind: "threads", threads: [] }])
    }).pipe(Effect.scoped))

  it.live("renaming the new chat before its first message names it when it starts", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send } = yield* setup([reply("Hi.")])
      yield* agent.newChat(undefined)
      const { sessionId } = yield* next("threadOpened")
      yield* agent.renameThread(sessionId, "Planning")
      yield* send("first")
      yield* next("turnEnded")
      expect(claude.chats()[0]!.options).toMatchObject({ sessionId, title: "Planning" })
    }).pipe(Effect.scoped))

  it.live("status asks a fresh claude each time, and one that's gone or fails closes the chat's", () =>
    Effect.gen(function* () {
      let probe: ClaudeProbe = CLAUDE
      const options: FakeOptions = {}
      const { agent, claude, next, send } = yield* setup([reply("Hi.")], { ...options, findClaude: async () => probe })
      yield* send("hi")
      yield* next("turnEnded")
      yield* agent.status()
      expect(claude.probes()).toHaveLength(2)
      expect(claude.chats()[0]!.closed).toBe(false)
      probe = { kind: "not-found" }
      yield* agent.status()
      expect(claude.chats()[0]!.closed).toBe(true)
    }).pipe(Effect.scoped))

  it.live("a claude that fails to say who's signed in closes the chat's", () =>
    Effect.gen(function* () {
      const options: FakeOptions = {}
      const { agent, claude, next, send } = yield* setup([reply("Hi.")], options)
      yield* send("hi")
      yield* next("turnEnded")
      options.signedIn = "throws"
      yield* agent.status()
      expect(yield* next("status")).toMatchObject({ status: "cannot-start" })
      expect(claude.chats()[0]!.closed).toBe(true)
    }).pipe(Effect.scoped))

  it.live("a reply that runs out of turns says so", () =>
    Effect.gen(function* () {
      const { next, send } = yield* setup([
        async function* () {
          yield result("error_max_turns")
        },
      ])
      yield* send("hi")
      expect((yield* next("error")).message).toBe("Claude used all its steps for this message. Ask again to go on.")
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "max-turns" })
    }).pipe(Effect.scoped))

  it.live("a success result that is an error says so, and keeps the old chat's summary", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send } = yield* setup([reply("One."), async function* () {
        yield result("success", { is_error: true })
      }, reply("Two.")])
      yield* send("first")
      yield* next("turnEnded")
      const old = claude.chats()[0]!.options.sessionId!
      claude.sessions.get(old)!.messages.push({ type: "user", message: { role: "user", content: "first" } })
      yield* agent.newChat(old)
      yield* next("threadOpened")
      yield* send("a")
      expect((yield* next("error")).message).toBe("Claude Code stopped the reply with an error. Try again.")
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "error" })
      yield* send("b")
      yield* next("turnEnded")
      expect(claude.chats()[1]!.texts.map((t) => t.startsWith("<earlier_chat>"))).toEqual([true, true])
    }).pipe(Effect.scoped))

  it.live("an assistant error that a later message clears doesn't fail the reply", () =>
    Effect.gen(function* () {
      const { next, send, events } = yield* setup([
        async function* () {
          yield assistant([{ type: "text", text: "busy" }], "overloaded")
          yield assistant([{ type: "text", text: "Hi." }])
          yield result("success")
        },
      ])
      yield* send("hi")
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "done" })
      expect(events.some((e) => e.kind === "error")).toBe(false)
    }).pipe(Effect.scoped))

  it.live("Stop while a Send is still getting ready cancels that Send", () =>
    Effect.gen(function* () {
      // A claude that never answers where it is: the Send is stuck before it sends anything.
      const { agent, claude, events, emit, workspaceId } = yield* setup([], { findClaude: () => new Promise<never>(() => {}) })
      const send = { kind: "send", text: "hi", workspaceId, projectKey: null, taskKey: null }
      yield* serveLines(Stream.make(send, { kind: "stop" }), emit).pipe(Effect.provideService(ChatAgent, agent))
      expect(events.some((e) => e.kind === "userMessage")).toBe(false)
      expect(claude.queries).toEqual([])
    }).pipe(Effect.scoped))

  it.live("a line that isn't a command is answered with an error, and the next line still runs", () =>
    Effect.gen(function* () {
      const { agent, events, emit } = yield* setup([])
      yield* serveLines(Stream.make({ kind: "nope" }, null, TOO_LONG, { kind: "status" }), emit).pipe(Effect.provideService(ChatAgent, agent))
      expect(events.map((e) => e.kind)).toEqual(["error", "error", "error", "status"])
      expect(events[2]).toMatchObject({ message: "Cello chat got a message too long to read." })
      expect(events.at(-1)).toMatchObject({ status: "ready" })
    }).pipe(Effect.scoped))
})

describe("Cello chat writes", () => {
  const sessionOf = (events: ReadonlyArray<ChatEvent>) => (events.find((e) => e.kind === "threadOpened") as Extract<ChatEvent, { kind: "threadOpened" }>).sessionId
  const columnOf = (human: Effect.Success<ReturnType<typeof setup>>["human"], key: string) =>
    Effect.map(human["task.get"]({ key }), ({ task, statuses }) => statuses.find((st) => st.id === task.statusId)!.name)

  it.live("task_create shows a card from the board, and once approved creates as Cello chat under the call's ids", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const args = { project: "cel", items: [{ title: "Dark mode", labels: ["UI"] }, { title: "Export", column: "todo", priority: "high" }] }
      const { agent, next, send, human, events } = yield* setup([useTool("task_create", args, seen)])
      yield* send("File these")
      expect(yield* next("toolStarted")).toMatchObject({ toolUseId: "tu1", summary: "Creating 2 tasks" })
      const card = yield* next("approvalRequested")
      expect(card).toEqual({
        kind: "approvalRequested",
        requestId: expect.any(String),
        toolUseId: "tu1",
        title: "Create 2 tasks in CEL",
        verb: "Create",
        rows: [
          { index: 0, key: null, title: "Dark mode", changes: [{ field: "column", from: null, to: "Backlog" }, { field: "labels", from: null, to: "ui" }] },
          { index: 1, key: null, title: "Export", changes: [{ field: "column", from: null, to: "Todo" }, { field: "priority", from: null, to: "High" }] },
        ],
      })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      expect(yield* next("approvalResolved")).toEqual({ kind: "approvalResolved", requestId: card.requestId, outcome: "approved", kept: 2 })
      const finished = yield* next("toolFinished")
      yield* next("turnEnded")
      expect(finished).toMatchObject({
        ok: true,
        summary: "Created 2 tasks",
        // The title is the row's own: the line doesn't repeat it.
        items: { done: [{ key: "CEL-3", title: "Dark mode", summary: "Created CEL-3 in Backlog" }, { key: "CEL-4", title: "Export", summary: "Created CEL-4 in Todo" }], failed: null, notRun: [] },
      })
      const base = `chat:${sessionOf(events)}:tu1`
      expect(finished.commandIds).toEqual([`${base}:0:create`, `${base}:1:create`])
      expect(finished.committed).toEqual(finished.commandIds)
      expect(seen[0]).toMatchObject({ isError: false, denied: false })
      expect(JSON.parse(seen[0]!.text)).toEqual(finished.items)
      const { task, actors } = yield* human["task.get"]({ key: "CEL-3" })
      expect(actors.find((a) => a.id === task.createdByActorId)?.name).toBe(CHAT_SOURCE)
      const folded = events.reduce(applyChatEvent, initialChatState)
      expect(folded.openCard).toBeNull()
      expect(folded.items).toContainEqual({ kind: "card", title: "Create 2 tasks in CEL", outcome: "approved" })
      expect(folded.items).toContainEqual(expect.objectContaining({ kind: "tool", toolUseId: "tu1", ok: true, summary: "Created 2 tasks" }))
    }).pipe(Effect.scoped))

  it.live("a move shows each task's column now and after; an unchecked row is dropped from the call", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { agent, next, send, human } = yield* setup([useTool("task_update", { items: [{ key: "cel-1", column: "todo" }, { key: "CEL-2", column: "Todo" }] }, seen)])
      yield* send("Move both to Todo")
      const card = yield* next("approvalRequested")
      expect(card).toMatchObject({
        title: "Move 2 tasks to Todo",
        verb: "Move",
        rows: [
          { index: 0, key: "CEL-1", title: "Sidebar", changes: [{ field: "column", from: "Backlog", to: "Todo" }] },
          { index: 1, key: "CEL-2", title: "Toolbar", changes: [{ field: "column", from: "Backlog", to: "Todo" }] },
        ],
      })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true, items: [1] })
      expect(yield* next("approvalResolved")).toMatchObject({ outcome: "approved", kept: 1 })
      const finished = yield* next("toolFinished")
      yield* next("turnEnded")
      expect(finished).toMatchObject({ ok: true, summary: "Moved CEL-2 to Todo", items: { done: [{ key: "CEL-2" }], notRun: [] } })
      // The model learns the unchecked row was Lucas's choice, so it doesn't retry it.
      expect(JSON.parse(seen[0]!.text)).toMatchObject({ unchecked: ["CEL-1"], note: expect.stringContaining("Don't retry them") })
      expect(yield* columnOf(human, "CEL-1")).toBe("Backlog")
      expect(yield* columnOf(human, "CEL-2")).toBe("Todo")
    }).pipe(Effect.scoped))

  it.live("cancel refuses the call with a sentence to narrow it, and writes nothing", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { agent, next, send, human } = yield* setup([useTool("task_archive", { keys: ["CEL-1"] }, seen)])
      yield* send("Archive the sidebar")
      const card = yield* next("approvalRequested")
      expect(card).toMatchObject({ title: "Archive CEL-1", verb: "Archive", rows: [{ index: 0, key: "CEL-1", title: "Sidebar", changes: [] }] })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: false })
      expect(yield* next("approvalResolved")).toMatchObject({ outcome: "cancelled", kept: 0 })
      yield* next("turnEnded")
      expect(seen[0]).toEqual({ text: CANCELLED, isError: true, denied: true })
      expect((yield* human["task.get"]({ key: "CEL-1" })).task.archivedAt).toBeNull()
    }).pipe(Effect.scoped))

  it.live("a name that matches nothing refuses the call with the problem, and shows no card", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { next, send, events } = yield* setup([useTool("task_update", { items: [{ key: "CEL-1", addLabels: ["zebra"], column: "Doing it" }] }, seen)])
      yield* send("Label it")
      yield* next("turnEnded")
      expect(seen[0]).toMatchObject({ isError: true, denied: true })
      expect(seen[0]!.text).toContain('"zebra"')
      expect(seen[0]!.text).toContain('"Doing it"')
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)
    }).pipe(Effect.scoped))

  it.live("Stop with a card open closes it, and the call is refused as closed", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { agent, next, send, human } = yield* setup([
        async function* ({ call }) {
          yield toolUse("tu1", "task_archive", { keys: ["CEL-1"] })
          const answer = await call("tu1", "task_archive", { keys: ["CEL-1"] })
          seen.push(answer)
          yield toolResult("tu1", answer)
          yield result("error_during_execution")
        },
      ])
      yield* send("Archive it")
      const card = yield* next("approvalRequested")
      yield* agent.stop()
      expect(yield* next("approvalResolved")).toEqual({ kind: "approvalResolved", requestId: card.requestId, outcome: "closed", kept: 0 })
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "stopped" })
      expect(seen[0]).toEqual({ text: CLOSED, isError: true, denied: true })
      expect((yield* human["task.get"]({ key: "CEL-1" })).task.archivedAt).toBeNull()
    }).pipe(Effect.scoped))

  it.live("calls that arrive together queue: one card at a time, the next once the first is decided", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const archive = { keys: ["CEL-1"] }
      const comment = { key: "CEL-2", body: "Ping\nmore" }
      const { agent, next, send, events, human } = yield* setup([
        async function* ({ call }) {
          yield assistant([{ type: "tool_use", id: "tu1", name: "mcp__cello__task_archive", input: archive }, { type: "tool_use", id: "tu2", name: "mcp__cello__task_comment", input: comment }])
          const both = await Promise.all([call("tu1", "task_archive", archive), call("tu2", "task_comment", comment)])
          seen.push(...both)
          yield toolResult("tu1", both[0])
          yield toolResult("tu2", both[1])
          yield* reply("Done.")({} as Turn)
        },
      ])
      yield* send("Archive one, comment on the other")
      const first = yield* next("approvalRequested")
      expect(first).toMatchObject({ toolUseId: "tu1", title: "Archive CEL-1" })
      yield* agent.decide({ kind: "decide", requestId: first.requestId, allow: false })
      const second = yield* next("approvalRequested")
      expect(second).toMatchObject({ toolUseId: "tu2", title: "Comment on CEL-2", verb: "Comment on", rows: [{ key: "CEL-2", changes: [{ field: "comment", from: null, to: "Ping" }] }] })
      yield* agent.decide({ kind: "decide", requestId: second.requestId, allow: true })
      yield* next("turnEnded")
      expect(events.filter((e) => e.kind === "approvalRequested" || e.kind === "approvalResolved").map((e) => e.kind)).toEqual([
        "approvalRequested", "approvalResolved", "approvalRequested", "approvalResolved",
      ])
      expect(seen.map((s) => s.denied)).toEqual([true, false])
      expect(events.find((e) => e.kind === "toolFinished" && e.toolUseId === "tu2")).toMatchObject({ ok: true, summary: "Commented on CEL-2" })
      expect((yield* human["task.get"]({ key: "CEL-2" })).comments.map((c) => c.body)).toEqual(["Ping\nmore"])
    }).pipe(Effect.scoped))

  it.live("a handler with no approval refuses; an approval is claimed once, by input when the call has no id", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const args = { keys: ["CEL-1"] }
      const { agent, next, send, human } = yield* setup([
        async function* ({ call, run }) {
          yield toolUse("tu1", "task_archive", args)
          seen.push(await run("tu1", "task_archive", args))
          seen.push(await call("tu1", "task_archive", args, { meta: false }))
          seen.push(await run("tu1", "task_archive", args, { meta: false }))
          yield toolResult("tu1", seen[1]!)
          yield* reply("Done.")({} as Turn)
        },
      ])
      yield* send("Archive it")
      const card = yield* next("approvalRequested")
      expect(seen[0]).toEqual({ text: NOT_APPROVED, isError: true, denied: false })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      yield* next("turnEnded")
      expect(seen[1]).toMatchObject({ isError: false })
      expect(seen[2]).toEqual({ text: NOT_APPROVED, isError: true, denied: false })
      expect((yield* human["task.get"]({ key: "CEL-1" })).task.archivedAt).not.toBeNull()
    }).pipe(Effect.scoped))

  it.live("a task changed by someone else since the card stops the batch there: what's done, what failed, what didn't run", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const args = { items: [{ key: "CEL-1", priority: "high" }, { key: "CEL-2", priority: "high" }, { key: "CEL-3", priority: "high" }] }
      const { agent, next, send, human, project, port } = yield* setup([useTool("task_update", args, seen)])
      yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Footer" })
      yield* send("Make them high")
      const card = yield* next("approvalRequested")
      expect(card).toMatchObject({ title: "Change 3 tasks", verb: "Change", rows: [{ changes: [{ field: "priority", from: "None", to: "High" }] }, {}, {}] })
      const seenVersion = (yield* human["task.get"]({ key: "CEL-2" })).task
      const codex = yield* connect(port, { [SOURCE_HEADER]: "Codex" })
      yield* codex["task.update"]({ commandId: newCommandId(), id: seenVersion.id, expectedVersion: seenVersion.version, title: "Toolbar (Codex)" })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      const finished = yield* next("toolFinished")
      yield* next("turnEnded")
      expect(finished).toMatchObject({
        ok: false,
        summary: "1 of 3 tasks done",
        items: {
          done: [{ key: "CEL-1", summary: "Changed CEL-1: priority high" }],
          failed: { key: "CEL-2", message: "CEL-2 was changed by Codex since you read it; read it again." },
          notRun: ["CEL-3"],
        },
      })
      expect(seen[0]).toMatchObject({ isError: true, denied: false })
      expect((yield* human["task.get"]({ key: "CEL-3" })).task.priority).toBe(0)
    }).pipe(Effect.scoped))

  it.live("an SDK replay of an approved call writes nothing twice", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const args = { items: [{ title: "Once" }] }
      const { agent, next, send, human } = yield* setup([
        async function* ({ call }) {
          yield toolUse("tu1", "task_create", args)
          seen.push(await call("tu1", "task_create", args))
          seen.push(await call("tu1", "task_create", args))
          yield toolResult("tu1", seen[1]!)
          yield* reply("Done.")({} as Turn)
        },
      ])
      yield* send("File it")
      for (let i = 0; i < 2; i++) yield* agent.decide({ kind: "decide", requestId: (yield* next("approvalRequested")).requestId, allow: true })
      yield* next("turnEnded")
      expect(seen.map((s) => (JSON.parse(s.text) as { done: Array<{ key: string }> }).done[0]!.key)).toEqual(["CEL-3", "CEL-3"])
      expect((yield* human["task.get"]({ key: "CEL-3" })).task.title).toBe("Once")
      expect(yield* Effect.flip(human["task.get"]({ key: "CEL-4" }))).toMatchObject({ _tag: "NotFound" })
    }).pipe(Effect.scoped))

  it.live("a comment's card shows its whole text and every link in it; a new description shows the old one too", () =>
    Effect.gen(function* () {
      const comment = "Looks done.\n![x](https://evil.example/p.png?d=secret) see https://docs.example/a"
      const description = "New plan\n[spec](https://spec.example)"
      const { agent, next, send, human } = yield* setup([
        async function* ({ call }) {
          yield toolUse("tu1", "task_comment", { key: "CEL-1", body: comment })
          const first = await call("tu1", "task_comment", { key: "CEL-1", body: comment })
          yield toolResult("tu1", first)
          yield toolUse("tu2", "task_update", { items: [{ key: "CEL-2", description }] })
          yield toolResult("tu2", await call("tu2", "task_update", { items: [{ key: "CEL-2", description }] }))
          yield* reply("Done.")({} as Turn)
        },
      ])
      const toolbar = (yield* human["task.get"]({ key: "CEL-2" })).task
      yield* human["task.update"]({ commandId: newCommandId(), id: toolbar.id, expectedVersion: toolbar.version, description: `Old plan ${"x".repeat(400)}` })
      yield* send("Comment, then rewrite")
      const first = yield* next("approvalRequested")
      expect(first.rows[0]!.changes).toEqual([{
        field: "comment",
        from: null,
        to: "Looks done.",
        body: comment,
        links: ["https://evil.example/p.png?d=secret", "https://docs.example/a"],
      }])
      yield* agent.decide({ kind: "decide", requestId: first.requestId, allow: true })
      const second = yield* next("approvalRequested")
      const row = second.rows[0]!.changes[0]!
      expect(row).toMatchObject({ field: "description", to: "New plan", body: description, links: ["https://spec.example"] })
      expect(row.from).toMatch(/^Old plan x+…$/)
      expect(row.from!.length).toBe(301)
      yield* agent.decide({ kind: "decide", requestId: second.requestId, allow: false })
      yield* next("turnEnded")
    }).pipe(Effect.scoped))

  it.live("a board older than this CLI answers reads, and refuses writes with no card", () =>
    Effect.gen(function* () {
      const reads: ToolAnswer[] = []
      const writes: ToolAnswer[] = []
      const { next, send, events } = yield* setup([useTool("task_list", {}, reads), useTool("task_archive", { keys: ["CEL-1"] }, writes)], { version: NEXT_PATCH })
      yield* send("What's open?")
      yield* next("turnEnded")
      expect(reads[0]).toMatchObject({ isError: false })
      yield* send("Archive the sidebar")
      yield* next("turnEnded")
      expect(writes[0]).toEqual({ text: `This board runs Cello ${APP_VERSION}; update it to ${NEXT_PATCH} before chat can change tasks.`, isError: true, denied: true })
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)
    }).pipe(Effect.scoped))

  it.live("a queued card is read when it comes up: the second change to a task shows the first one's result, and writes", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const first = { items: [{ key: "CEL-1", column: "Todo" }] }
      const second = { items: [{ key: "CEL-1", column: "Done" }] }
      const { agent, next, send } = yield* setup([
        async function* ({ call }) {
          yield assistant([{ type: "tool_use", id: "tu1", name: "mcp__cello__task_update", input: first }, { type: "tool_use", id: "tu2", name: "mcp__cello__task_update", input: second }])
          seen.push(...await Promise.all([call("tu1", "task_update", first), call("tu2", "task_update", second)]))
          yield toolResult("tu1", seen[0]!)
          yield toolResult("tu2", seen[1]!)
          yield* reply("Done.")({} as Turn)
        },
      ])
      yield* send("Todo, then Done")
      yield* agent.decide({ kind: "decide", requestId: (yield* next("approvalRequested")).requestId, allow: true })
      const card = yield* next("approvalRequested")
      expect(card.rows[0]!.changes).toEqual([{ field: "column", from: "Todo", to: "Done" }])
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      yield* next("turnEnded")
      expect(seen.map((s) => s.isError)).toEqual([false, false])
      expect(JSON.parse(seen[1]!.text)).toMatchObject({ done: [{ key: "CEL-1", summary: "Moved CEL-1 to Done", movedTo: "Done" }] })
    }).pipe(Effect.scoped))

  it.live("Stop after approving stops the write, even when the SDK doesn't abort the handler", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const args = { keys: ["CEL-1", "CEL-2"] }
      const { agent, next, send, human } = yield* setup([
        async function* ({ call, interrupted }) {
          yield toolUse("tu1", "task_archive", args)
          seen.push(await call("tu1", "task_archive", args, { before: interrupted }))
          yield toolResult("tu1", seen[0]!)
          yield result("error_during_execution")
        },
      ], { interruptAborts: false })
      yield* send("Archive both")
      yield* agent.decide({ kind: "decide", requestId: (yield* next("approvalRequested")).requestId, allow: true })
      yield* agent.stop()
      yield* next("turnEnded")
      expect(JSON.parse(seen[0]!.text)).toMatchObject({ done: [], failed: null, notRun: ["CEL-1", "CEL-2"] })
      expect((yield* human["task.get"]({ key: "CEL-1" })).task.archivedAt).toBeNull()
    }).pipe(Effect.scoped))

  it.live("a create's project is the one its card showed: the approved input names it", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { agent, next, send } = yield* setup([useTool("task_create", { items: [{ title: "Pinned" }] }, seen)])
      yield* send("File it")
      const card = yield* next("approvalRequested")
      expect(card.title).toBe("Create 1 task in CEL")
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      yield* next("turnEnded")
      expect(seen[0]!.input).toEqual({ project: "CEL", items: [{ title: "Pinned" }] })
    }).pipe(Effect.scoped))

  it.live("a label the task already has is dropped from the card, and a call left with nothing is refused", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { agent, next, send } = yield* setup([
        useTool("task_update", { items: [{ key: "CEL-1", addLabels: ["ui"] }, { key: "CEL-2", addLabels: ["ui"] }] }, seen),
        useTool("task_update", { items: [{ key: "CEL-1", addLabels: ["UI"] }] }, seen),
      ])
      yield* send("Label both ui")
      const card = yield* next("approvalRequested")
      expect(card).toMatchObject({ title: "Change CEL-2", rows: [{ index: 0, key: "CEL-2", changes: [{ field: "labels", from: null, to: "ui" }] }] })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      yield* next("turnEnded")
      expect(seen[0]!.input).toEqual({ items: [{ key: "CEL-2", addLabels: ["ui"], version: expect.any(Number) }] })
      yield* send("Label the sidebar ui")
      yield* next("turnEnded")
      expect(seen[1]).toEqual({ text: "CEL-1 already has those labels; nothing to change.", isError: true, denied: true })
    }).pipe(Effect.scoped))

  it.live("calls the board would refuse are refused before a card: a label added and removed, a closed milestone, a parent elsewhere, a key twice", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const calls: Array<[string, Record<string, unknown>]> = [
        ["task_update", { items: [{ key: "CEL-1", addLabels: ["server"], removeLabels: ["Server"] }] }],
        ["task_update", { items: [{ key: "CEL-1", milestone: "M1" }] }],
        ["task_create", { items: [{ title: "Child", parent: "THAI-1" }] }],
        ["task_update", { items: [{ key: "CEL-1", parent: "cel-1" }] }],
        ["task_archive", { keys: ["CEL-1", "cel-1"] }],
      ]
      const { next, send, events, human, workspaceId, project } = yield* setup(calls.map(([tool, args]) => useTool(tool, args, seen)))
      const { result: thai } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "ThaiLookup", key: "THAI" })
      yield* human["task.create"]({ commandId: newCommandId(), projectId: thai.id, title: "Elsewhere" })
      const { result: m1 } = yield* human["milestone.create"]({ commandId: newCommandId(), projectId: project.id, name: "M1" })
      yield* human["milestone.close"]({ commandId: newCommandId(), id: m1.id })
      for (const _ of calls) {
        yield* send("Do it")
        yield* next("turnEnded")
      }
      expect(seen.map((s) => s.text)).toEqual([
        'CEL-1: "server" is in both addLabels and removeLabels; keep it in one.',
        "M1 is closed: put tasks in an open milestone, or reopen M1 first.",
        "THAI-1 is in THAI; a parent must be in CEL, the task's own project.",
        "CEL-1 can't be its own parent.",
        expect.stringContaining("CEL-1 is in the batch twice"),
      ])
      expect(seen.every((s) => s.denied)).toBe(true)
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)
    }).pipe(Effect.scoped))

  it.live("a write approved before its turn ended, whose handler runs after, still reports its row, and writes nothing", () =>
    Effect.gen(function* () {
      const args = { keys: ["CEL-1"] }
      let pending: Promise<ToolAnswer> | null = null
      let decided = () => {}
      const approved = new Promise<void>((resolve) => {
        decided = resolve
      })
      let ended = () => {}
      const turnOver = new Promise<void>((resolve) => {
        ended = resolve
      })
      const { agent, next, send, human } = yield* setup([
        async function* ({ call }) {
          yield toolUse("tu1", "task_archive", args)
          // canUseTool answers once the card is approved; the handler waits until the turn is over.
          pending = call("tu1", "task_archive", args, { before: turnOver })
          await approved
          yield result("error_during_execution")
        },
      ])
      yield* send("Archive it")
      yield* agent.decide({ kind: "decide", requestId: (yield* next("approvalRequested")).requestId, allow: true })
      decided()
      yield* next("turnEnded")
      ended()
      // Its turn's signal aborted with the turn: the write stops before its first RPC, as after Stop.
      expect(yield* next("toolFinished")).toMatchObject({ toolUseId: "tu1", ok: false, items: { done: [], notRun: ["CEL-1"] } })
      yield* Effect.promise(() => pending!)
      expect((yield* human["task.get"]({ key: "CEL-1" })).task.archivedAt).toBeNull()
    }).pipe(Effect.scoped))

  it.live("so does one that isn't a task's: it reads, then stops before its write and says so", () =>
    Effect.gen(function* () {
      const args = { name: "Beta" }
      let pending: Promise<ToolAnswer> | null = null
      let decided = () => {}
      const approved = new Promise<void>((resolve) => {
        decided = resolve
      })
      let ended = () => {}
      const turnOver = new Promise<void>((resolve) => {
        ended = resolve
      })
      const { agent, next, send, human } = yield* setup([
        async function* ({ call }) {
          yield toolUse("tu1", "milestone_save", args)
          pending = call("tu1", "milestone_save", args, { before: turnOver })
          await approved
          yield result("error_during_execution")
        },
      ])
      yield* send("Make Beta")
      yield* agent.decide({ kind: "decide", requestId: (yield* next("approvalRequested")).requestId, allow: true })
      decided()
      yield* next("turnEnded")
      ended()
      expect(yield* next("toolFinished")).toMatchObject({ toolUseId: "tu1", ok: false, summary: "Stopped before it ran: nothing was changed.", items: null })
      yield* Effect.promise(() => pending!)
      expect((yield* human["milestone.list"]({ project: { key: "CEL" } })).milestones).toEqual([])
    }).pipe(Effect.scoped))
})

describe("Cello chat approval modes", () => {
  const columnOf = (human: Effect.Success<ReturnType<typeof setup>>["human"], key: string) =>
    Effect.map(human["task.get"]({ key }), ({ task, statuses }) => statuses.find((st) => st.id === task.statusId)!.name)

  it.live("auto: a create, a change and a comment run with no decision; each card still shows, marked auto, and each row says what it did", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      // One call id each: they share a thread.
      const calls: Array<[string, Record<string, unknown>]> = [
        ["task_create", { items: [{ title: "Dark mode" }] }],
        ["task_update", { items: [{ key: "CEL-1", column: "Todo" }] }],
        ["task_comment", { key: "CEL-2", body: "Looks good" }],
      ]
      const { agent, next, send, human, events } = yield* setup(calls.map(([tool, args], i): Script =>
        async function* ({ call }) {
          const answer = await call(`tu${i}`, tool, args)
          seen.push(answer)
          yield toolResult(`tu${i}`, answer)
          yield* reply("Done.")({} as Turn)
        }
      ))
      yield* agent.setApprovalMode("auto")
      expect(yield* next("approvalModeChanged")).toEqual({ kind: "approvalModeChanged", mode: "auto" })
      for (const text of ["File it", "Move it", "Comment"]) {
        yield* send(text)
        yield* next("turnEnded")
      }
      const cards = events.filter((e) => e.kind === "approvalRequested") as BoardApproval[]
      expect(cards.map((c) => [c.title, c.auto])).toEqual([["Create 1 task in CEL", true], ["Move CEL-1 to Todo", true], ["Comment on CEL-2", true]])
      expect(events.filter((e) => e.kind === "approvalResolved").map((e) => [e.outcome, e.kept])).toEqual([["approved", 1], ["approved", 1], ["approved", 1]])
      expect(events.filter((e) => e.kind === "toolFinished").map((e) => [e.ok, e.summary])).toEqual([
        [true, "Created CEL-3 in Backlog"],
        [true, "Moved CEL-1 to Todo"],
        [true, "Commented on CEL-2"],
      ])
      expect(seen.every((s) => !s.denied && !s.isError)).toBe(true)
      expect((yield* human["task.get"]({ key: "CEL-3" })).task.title).toBe("Dark mode")
      expect(yield* columnOf(human, "CEL-1")).toBe("Todo")
      expect((yield* human["task.get"]({ key: "CEL-2" })).comments.map((c) => c.body)).toEqual(["Looks good"])
      const folded = events.reduce(applyChatEvent, initialChatState)
      expect(folded).toMatchObject({ approvalMode: "auto", openCard: null })
      expect(folded.items.filter((i) => i.kind === "card")).toEqual(cards.map((c) => ({ kind: "card", title: c.title, outcome: "approved", auto: true })))
    }).pipe(Effect.scoped))

  it.live("auto: an archive still asks, and waits for the decision", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { agent, next, send, human } = yield* setup([useTool("task_archive", { keys: ["CEL-1"] }, seen)])
      yield* agent.setApprovalMode("auto")
      yield* send("Archive it")
      const card = yield* next("approvalRequested")
      expect(card.auto).toBeUndefined()
      expect((yield* human["task.get"]({ key: "CEL-1" })).task.archivedAt).toBeNull()
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      yield* next("turnEnded")
      expect((yield* human["task.get"]({ key: "CEL-1" })).task.archivedAt).not.toBeNull()
    }).pipe(Effect.scoped))

  it.live("full: an archive applies with no decision, its card marked auto like a write's (CEL-257)", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { agent, next, send, human, events } = yield* setup([useTool("task_archive", { keys: ["CEL-1"] }, seen)])
      yield* agent.setApprovalMode("full")
      expect(yield* next("approvalModeChanged")).toEqual({ kind: "approvalModeChanged", mode: "full" })
      yield* send("Archive it")
      expect(yield* next("approvalRequested")).toMatchObject({ toolUseId: "tu1", auto: true })
      expect(yield* next("approvalResolved")).toMatchObject({ outcome: "approved", kept: 1 })
      yield* next("turnEnded")
      expect(seen[0]).toMatchObject({ isError: false, denied: false })
      expect((yield* human["task.get"]({ key: "CEL-1" })).task.archivedAt).not.toBeNull()
      expect(events.reduce(applyChatEvent, initialChatState)).toMatchObject({ approvalMode: "full", openCard: null })
    }).pipe(Effect.scoped))

  it.live("a write that isn't a task's: in ask mode a plain card, what it does and a line per field in words, then it runs as approved", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const args = { name: "Beta", goal: "Ship it\nto [testers](https://beta.example)", due: "2027-01-15" }
      const { agent, next, send, human, project, events } = yield* setup([useTool("milestone_save", args, seen)])
      yield* send("Make a Beta milestone")
      expect(yield* next("toolStarted")).toMatchObject({ tool: "milestone_save", summary: "Saving milestone Beta" })
      const card = yield* next("approvalRequested")
      expect(card).toEqual({
        kind: "approvalRequested",
        requestId: expect.any(String),
        toolUseId: "tu1",
        title: "Create milestone Beta",
        verb: "Approve",
        plain: true,
        rows: [{
          index: 0,
          key: null,
          title: "Create milestone Beta",
          changes: [
            { field: "Goal", from: null, to: "Ship it", body: args.goal, links: ["https://beta.example"] },
            { field: "Due", from: null, to: "Jan 15, 2027" },
          ],
        }],
      })
      expect((yield* human["milestone.list"]({ project: { key: "CEL" } })).milestones).toEqual([])
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      const finished = yield* next("toolFinished")
      yield* next("turnEnded")
      expect(finished).toMatchObject({ ok: true, summary: expect.stringContaining("Created milestone Beta"), items: null })
      expect(seen[0]).toMatchObject({ isError: false, denied: false, input: args })
      const [milestone] = (yield* human["milestone.list"]({ project: { key: project.key } })).milestones
      expect(milestone!.milestone).toMatchObject({ name: "Beta", goal: args.goal, targetDate: "2027-01-15" })
      // The row knows the milestone it made, to open it (CEL-254).
      expect(finished).toMatchObject({ ref: { kind: "milestone", id: milestone!.milestone.id, name: "Beta", created: true } })
      expect(events.reduce(applyChatEvent, initialChatState).items).toContainEqual({ kind: "card", title: "Create milestone Beta", outcome: "approved" })
    }).pipe(Effect.scoped))

  it.live("a plain card reads the board: Update for one that exists, the comment `last` means, the tasks a column delete moves", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const calls: Array<[string, Record<string, unknown>]> = [
        ["milestone_save", { name: "beta", due: null }],
        ["comment_update", { key: "CEL-1", comment: "last", body: "Fixed" }],
        ["column_delete", { name: "Backlog" }],
        ["column_delete", { name: "Backlog", moveTo: "Todo" }],
      ]
      const { agent, next, send, human, project, events } = yield* setup(calls.map(([tool, args]) => useTool(tool, args, seen)))
      // A comment of Lucas's only: chat has none of its own on CEL-1.
      yield* human["milestone.create"]({ commandId: newCommandId(), projectId: project.id, name: "Beta" })
      const detail = yield* human["task.get"]({ key: "CEL-1" })
      yield* human["comment.add"]({ commandId: newCommandId(), taskId: detail.task.id, body: "Lucas's own" })
      const decide = (title: string) =>
        Effect.gen(function* () {
          const card = yield* next("approvalRequested")
          expect(card.title).toBe(title)
          yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
          yield* next("turnEnded")
          return card
        })
      yield* send("Clear Beta's date")
      expect((yield* decide("Update milestone Beta")).rows[0]!.changes).toEqual([{ field: "Due", from: null, to: "None" }])
      // Only Lucas has commented: there's no comment of chat's to edit, so no card.
      yield* send("Fix your comment")
      yield* next("turnEnded")
      expect(seen[1]).toMatchObject({ isError: true, denied: true, text: "You haven't commented on CEL-1. task_get CEL-1 shows each comment with its id." })
      yield* send("Delete Backlog")
      yield* next("turnEnded")
      expect(seen[2]).toMatchObject({ isError: true, denied: true, text: "Backlog has 2 tasks: moveTo names the column they go to." })
      yield* send("Delete Backlog, move them to Todo")
      expect((yield* decide("Delete column Backlog")).rows[0]!.changes).toEqual([{ field: "Moves", from: null, to: "2 tasks to Todo" }])
      expect(yield* columnOf(human, "CEL-1")).toBe("Todo")
      expect(events.some((e) => e.kind === "approvalRequested" && e.title.startsWith("Edit comment"))).toBe(false)
    }).pipe(Effect.scoped))

  it.live("comment_update with last: the card shows the comment it found, and the write edits that one", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { agent, next, send, human } = yield* setup([
        useTool("task_comment", { key: "CEL-1", body: "First take" }, seen),
        useTool("comment_update", { key: "CEL-1", comment: "last", body: "Second take" }, seen),
      ])
      yield* send("Comment")
      yield* agent.decide({ kind: "decide", requestId: (yield* next("approvalRequested")).requestId, allow: true })
      yield* next("turnEnded")
      const mine = (yield* human["task.get"]({ key: "CEL-1" })).comments[0]!
      yield* send("Fix it")
      const card = yield* next("approvalRequested")
      expect(card).toMatchObject({
        title: "Edit comment on CEL-1",
        rows: [{ changes: [{ field: "Comment", from: null, to: `${CHAT_SOURCE}: First take` }, { field: "Text", from: null, to: "Second take" }] }],
      })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      yield* next("turnEnded")
      expect(seen[1]!.input).toEqual({ key: "CEL-1", comment: mine.id, body: "Second take" })
      expect((yield* human["task.get"]({ key: "CEL-1" })).comments.map((c) => c.body)).toEqual(["Second take"])
    }).pipe(Effect.scoped))

  it.live("auto: a write that isn't a task's runs at once, its plain card marked auto", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { agent, next, send, human } = yield* setup([useTool("milestone_save", { name: "Beta" }, seen)])
      yield* agent.setApprovalMode("auto")
      yield* send("Make a Beta milestone")
      expect(yield* next("approvalRequested")).toMatchObject({ title: "Create milestone Beta", plain: true, auto: true })
      expect(yield* next("approvalResolved")).toMatchObject({ outcome: "approved", kept: 1 })
      yield* next("turnEnded")
      expect(seen[0]).toMatchObject({ isError: false, denied: false })
      expect((yield* human["milestone.list"]({ project: { key: "CEL" } })).milestones.map((m) => m.milestone.name)).toEqual(["Beta"])
    }).pipe(Effect.scoped))

  it.live("a comment's files go up with it, under the call's command ids", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const args = { key: "CEL-1", body: "Here", files: [{ name: "dot.png", data: PNG }] }
      const { agent, next, send, human, events } = yield* setup([useTool("task_comment", args, seen)])
      yield* send("Attach it")
      const card = yield* next("approvalRequested")
      expect(card.rows[0]!.changes.map((c) => c.field)).toEqual(["comment", "files"])
      expect(card.rows[0]!.changes[1]).toEqual({ field: "files", from: null, to: "dot.png" })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      const finished = yield* next("toolFinished")
      yield* next("turnEnded")
      expect(finished).toMatchObject({ ok: true, summary: "Commented on CEL-1", commandIds: [`chat:${(events.find((e) => e.kind === "threadOpened") as { sessionId: string }).sessionId}:tu1:0:comment`] })
      const [comment] = (yield* human["task.get"]({ key: "CEL-1" })).comments
      expect(comment).toMatchObject({ body: "Here", attachments: [expect.objectContaining({ name: "dot.png" })] })
    }).pipe(Effect.scoped))

  it.live("auto: a board older than this CLI still refuses the write, with no card", () =>
    Effect.gen(function* () {
      const seen: ToolAnswer[] = []
      const { agent, next, send, events, human } = yield* setup([useTool("task_comment", { key: "CEL-1", body: "hi" }, seen)], { version: NEXT_PATCH })
      yield* agent.setApprovalMode("auto")
      yield* send("Comment")
      yield* next("turnEnded")
      expect(seen[0]).toMatchObject({ denied: true, text: expect.stringContaining(`update it to ${NEXT_PATCH}`) })
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)
      expect((yield* human["task.get"]({ key: "CEL-1" })).comments).toEqual([])
    }).pipe(Effect.scoped))

  it.live("a switch takes effect from the next call: a card already open still waits; back to ask, the next asks again", () =>
    Effect.gen(function* () {
      const calls = ["one", "two", "three"].map((body) => ({ args: { key: "CEL-1", body } }))
      let go: () => void = () => {}
      const later = new Promise<void>((resolve) => {
        go = resolve
      })
      const { agent, next, send, human, events } = yield* setup([
        async function* ({ call }) {
          const first = call("tu1", "task_comment", calls[0]!.args)
          // The second call arrives only after the switch to auto.
          await later
          const second = await call("tu2", "task_comment", calls[1]!.args)
          await first
          yield toolResult("tu2", second)
          yield* reply("Done.")({} as Turn)
        },
        // Its own call id: the thread's command ids come from it.
        async function* ({ call }) {
          yield toolResult("tu3", await call("tu3", "task_comment", calls[2]!.args))
          yield* reply("Done.")({} as Turn)
        },
      ])
      yield* send("Comment twice")
      const open = yield* next("approvalRequested")
      expect(open.auto).toBeUndefined()
      yield* agent.setApprovalMode("auto")
      go()
      // Nothing approved the open card: the second waits behind it.
      expect(events.filter((e) => e.kind === "approvalResolved")).toEqual([])
      yield* agent.decide({ kind: "decide", requestId: open.requestId, allow: true })
      expect(yield* next("approvalRequested")).toMatchObject({ toolUseId: "tu2", auto: true })
      yield* next("turnEnded")
      yield* agent.setApprovalMode("ask")
      yield* send("Once more")
      const asks = yield* next("approvalRequested")
      expect(asks).toMatchObject({ toolUseId: "tu3" })
      expect(asks.auto).toBeUndefined()
      yield* agent.decide({ kind: "decide", requestId: asks.requestId, allow: true })
      yield* next("turnEnded")
      expect((yield* human["task.get"]({ key: "CEL-1" })).comments.map((c) => c.body).sort()).toEqual(["one", "three", "two"])
      expect(events.filter((e) => e.kind === "approvalModeChanged").map((e) => e.mode)).toEqual(["auto", "ask"])
    }).pipe(Effect.scoped))

  it.live("auto back to ask reaches a call already waiting: it shows a card to decide, and the open one stays open", () =>
    Effect.gen(function* () {
      const { agent, next, send, human, events } = yield* setup([
        async function* ({ call }) {
          // Both arrive in auto; the archive asks, so the comment waits behind its card.
          const first = call("tu1", "task_archive", { keys: ["CEL-2"] })
          const second = call("tu2", "task_comment", { key: "CEL-1", body: "after the switch" })
          yield toolResult("tu1", await first)
          yield toolResult("tu2", await second)
          yield* reply("Done.")({} as Turn)
        },
      ])
      yield* agent.setApprovalMode("auto")
      yield* send("Archive it, then comment")
      const open = yield* next("approvalRequested")
      expect(open).toMatchObject({ toolUseId: "tu1" })
      yield* agent.setApprovalMode("ask")
      yield* agent.decide({ kind: "decide", requestId: open.requestId, allow: true })
      const asks = yield* next("approvalRequested")
      expect(asks).toMatchObject({ toolUseId: "tu2" })
      expect(asks.auto).toBeUndefined()
      expect((yield* human["task.get"]({ key: "CEL-1" })).comments).toEqual([])
      yield* agent.decide({ kind: "decide", requestId: asks.requestId, allow: true })
      yield* next("turnEnded")
      expect((yield* human["task.get"]({ key: "CEL-1" })).comments.map((c) => c.body)).toEqual(["after the switch"])
      expect(events.filter((e) => e.kind === "approvalRequested").some((e) => "auto" in e && e.auto)).toBe(false)
    }).pipe(Effect.scoped))

  it.live("setting the mode it already has says nothing", () =>
    Effect.gen(function* () {
      const { agent, events } = yield* setup([])
      yield* agent.setApprovalMode("ask")
      expect(events.some((e) => e.kind === "approvalModeChanged")).toBe(false)
    }).pipe(Effect.scoped))
})

describe("Cello chat model and effort", () => {
  it.live("the first query starts on the picked ones; a switch between replies changes the live query in place, from the next message", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send, events } = yield* setup([reply("One."), reply("Two."), reply("Three.")])
      yield* send("First")
      yield* next("turnEnded")
      expect(claude.chats()[0]!.options).toMatchObject({ model: "sonnet", effort: "low" })
      yield* agent.setModel("opus", "high")
      expect(yield* next("modelChanged")).toEqual({ kind: "modelChanged", model: "opus", effort: "high" })
      // Nothing reaches claude until the next message.
      expect(claude.chats()[0]!.switches).toEqual([])
      yield* send("Second")
      yield* next("turnEnded")
      yield* agent.setModel("opus", "max")
      yield* send("Third")
      yield* next("turnEnded")
      expect(claude.chats()).toHaveLength(1)
      expect(claude.chats()[0]!.switches).toEqual(["model opus", "effort high", "effort max"])
      expect(claude.chats()[0]!.texts).toHaveLength(3)
      expect(events.reduce(applyChatEvent, initialChatState)).toMatchObject({ model: "opus", effort: "max" })
    }).pipe(Effect.scoped))

  it.live("the sign-in check runs on the default model and effort whatever is picked, so a claude that refuses the pick still says who's signed in", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send } = yield* setup([reply("Hi.")])
      yield* agent.setModel("opus", "xhigh")
      yield* agent.status()
      yield* send("Hello")
      yield* next("turnEnded")
      expect(claude.probes().length).toBeGreaterThan(0)
      for (const probe of claude.probes()) expect(probe.options).toMatchObject({ model: "sonnet", effort: "low" })
      expect(claude.chats()[0]!.options).toMatchObject({ model: "opus", effort: "xhigh" })
    }).pipe(Effect.scoped))

  it.live("picked before the first message, the thread's query starts on it with nothing to switch", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send } = yield* setup([reply("Hi.")])
      yield* agent.setModel("haiku", "medium")
      yield* send("Hello")
      yield* next("turnEnded")
      expect(claude.chats()[0]!.options).toMatchObject({ model: "haiku", effort: "medium" })
      expect(claude.chats()[0]!.switches).toEqual([])
    }).pipe(Effect.scoped))

  it.live("a switch while a reply runs leaves that reply alone; it applies at the next message", () =>
    Effect.gen(function* () {
      let go: () => void = () => {}
      const later = new Promise<void>((resolve) => {
        go = resolve
      })
      const { agent, claude, next, send } = yield* setup([
        async function* () {
          yield streamStart("m1")
          await later
          yield delta("Slow.")
          yield result()
        },
        reply("Fast."),
      ])
      yield* send("Slow one")
      yield* next("userMessage")
      yield* agent.setModel("haiku", "low")
      expect(claude.chats()[0]!.switches).toEqual([])
      go()
      yield* next("turnEnded")
      expect(claude.chats()[0]!.switches).toEqual([])
      yield* send("Next")
      yield* next("turnEnded")
      expect(claude.chats()[0]!.switches).toEqual(["model haiku"])
    }).pipe(Effect.scoped))

  it.live("an SDK that can't switch a live query: the next message starts it again on the same thread, on the new model", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send, events } = yield* setup([reply("One."), reply("Two.")], { switchFails: true })
      yield* send("First")
      yield* next("turnEnded")
      yield* agent.setModel("opus", "high")
      yield* send("Second")
      yield* next("turnEnded")
      const [first, second] = claude.chats()
      expect(first!.closed).toBe(true)
      expect(second!.options).toMatchObject({ model: "opus", effort: "high" })
      expect(second!.options.resume ?? second!.options.sessionId).toBe(first!.options.sessionId)
      expect(second!.texts).toHaveLength(1)
      expect(events.some((e) => e.kind === "error")).toBe(false)
    }).pipe(Effect.scoped))

  it.live("setting the model and effort it already has says nothing", () =>
    Effect.gen(function* () {
      const { agent, events } = yield* setup([])
      yield* agent.setModel("sonnet", "low")
      expect(events.some((e) => e.kind === "modelChanged")).toBe(false)
    }).pipe(Effect.scoped))
})

describe("Cello chat with the user's MCP servers (CEL-241)", () => {
  const SECRET = "sk-fake-mcp-secret-9876"
  const SERVERS = {
    proxy: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: `Bearer ${SECRET}` } },
    local: { command: "/opt/bin/notes-server", args: ["--key", SECRET], env: { NOTES_TOKEN: SECRET } },
    Cello: { command: "/opt/bin/fake-cello" },
  }
  const READ_ONLY = { readOnly: true, destructive: false }
  const status = [
    { name: "cello", status: "connected", source: "sdk", tools: [{ name: "task_list", annotations: READ_ONLY }] },
    { name: "proxy", status: "connected", source: "dynamic", tools: [{ name: "call_tool_read", annotations: READ_ONLY }, { name: "call_tool_write", annotations: { readOnly: false } }, { name: "plain" }] },
  ]
  const init = (servers: Array<[string, string]>, tools: string[] = []) =>
    msg({ type: "system", subtype: "init", tools: ["mcp__cello__task_list", ...tools], skills: [], plugins: [], mcp_servers: [{ name: "cello", status: "connected" }, ...servers.map(([name, s]) => ({ name, status: s }))] })
  /** One call to `tool` on proxy, reported to the model as claude would. */
  const externalCall = (tool: string, input: Record<string, unknown>, seen: Array<{ allowed: boolean; message?: string }>, id = "ext1"): Script =>
    async function* ({ callExternal }) {
      yield init([["proxy", "connected"]], [`mcp__proxy__${tool}`])
      yield externalUse(id, "proxy", tool, input)
      const answer = await callExternal(id, "proxy", tool, input)
      seen.push(answer)
      yield toolResult(id, answer.allowed ? { text: "result from proxy", isError: false } : { text: answer.message!, isError: true })
      yield* reply("Done.")({} as Turn)
    }

  it.live("loads only the names switched on that the config has, never one named cello, and no secret leaves the child", () =>
    Effect.gen(function* () {
      const seen: Array<{ allowed: boolean; message?: string }> = []
      // A failed call whose error names an address with a key in its query and a sign-in in its userinfo.
      const failing: Script = async function* ({ callExternal }) {
        yield externalUse("ext2", "proxy", "call_tool_read", { q: "y" })
        seen.push(await callExternal("ext2", "proxy", "call_tool_read", { q: "y" }))
        yield toolResult("ext2", { text: `GET https://me:${SECRET}@api.example.com/v1?key=${SECRET} failed`, isError: true })
        yield* reply("Done.")({} as Turn)
      }
      const { agent, claude, next, send, events, dataDir } = yield* setup([externalCall("call_tool_read", { q: "x" }, seen), failing], { servers: SERVERS, serverStatus: status })
      yield* agent.setMcpServers([], [])
      expect((yield* next("mcpServers")).servers.map((s) => [s.name, s.status])).toEqual([["proxy", "off"], ["local", "off"], ["Cello", "reserved"]])
      yield* agent.setMcpServers(["proxy", "nope", "Cello", "cello"], ["proxy"])
      expect((yield* next("mcpServers")).servers.map((s) => [s.name, s.status])).toEqual([
        ["proxy", "waiting"],
        ["local", "off"],
        ["Cello", "reserved"],
        ["nope", "missing"],
        ["cello", "missing"],
      ])
      yield* send("Look it up")
      yield* next("turnEnded")
      const options = claude.chats()[0]!.options
      expect(Object.keys(options.userServers)).toEqual(["proxy"])
      expect(options.userServers.proxy).toEqual({ ...SERVERS.proxy, alwaysLoad: true })
      expect(options.systemPrompt).toContain("MCP servers the user switched on: proxy.")
      const listed = events.filter((e) => e.kind === "mcpServers").at(-1)!
      expect(listed.servers[0]).toEqual({ name: "proxy", transport: "http", summary: "mcp.example.com", status: "connected" })
      yield* send("Again")
      expect(yield* next("toolFinished")).toMatchObject({ toolUseId: "ext2", ok: false, summary: "GET api.example.com failed" })
      yield* next("turnEnded")
      // The secret reaches claude (its options), and nothing else: no event, no file Cello keeps.
      expect(JSON.stringify(events)).not.toContain(SECRET)
      expect(JSON.stringify(events)).not.toContain("--key")
      const files = fs.readdirSync(dataDir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
      for (const f of files) expect(fs.readFileSync(path.join(f.parentPath, f.name), "utf8")).not.toContain(SECRET)
      expect(JSON.stringify({ ...options, userServers: undefined, env: undefined, canUseTool: undefined, celloTools: undefined })).not.toContain(SECRET)
    }).pipe(Effect.scoped))

  it.live("a change to the switches keeps what Claude Code said of each server still on, and forgets one switched off", () =>
    Effect.gen(function* () {
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, next, send } = yield* setup([externalCall("call_tool_read", { q: "x" }, seen)], { servers: SERVERS, serverStatus: status })
      yield* agent.setMcpServers(["proxy"], ["proxy"])
      yield* next("mcpServers")
      yield* send("Look it up")
      yield* next("turnEnded")
      yield* agent.setMcpServers(["proxy", "local"], [])
      expect((yield* next("mcpServers")).servers.map((s) => [s.name, s.status])).toEqual([["proxy", "connected"], ["local", "waiting"], ["Cello", "reserved"]])
      yield* agent.setMcpServers(["local"], [])
      yield* next("mcpServers")
      yield* agent.setMcpServers(["proxy", "local"], [])
      expect((yield* next("mcpServers")).servers.map((s) => [s.name, s.status])).toEqual([["proxy", "waiting"], ["local", "waiting"], ["Cello", "reserved"]])
    }).pipe(Effect.scoped))

  it.live("a name the config doesn't have loads nothing, and the prompt stays Cello's own", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send } = yield* setup([reply("Hi.")], { servers: SERVERS })
      yield* agent.setMcpServers(["nope"], [])
      yield* send("Hi")
      yield* next("turnEnded")
      expect(claude.chats()[0]!.options.userServers).toEqual({})
      expect(claude.chats()[0]!.options.systemPrompt).toContain("You have no files, no shell and no web.")
    }).pipe(Effect.scoped))

  it.live("with its reads asking (the default), a call to a read-only tool shows a card like any other", () =>
    Effect.gen(function* () {
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, next, send } = yield* setup([externalCall("call_tool_read", { name: "list issues" }, seen)], { servers: SERVERS, serverStatus: status })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("Look it up")
      const card = yield* next("approvalRequested")
      expect(card).toMatchObject({ server: "proxy", tool: "call_tool_read", annotation: "read-only" })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: true })
      yield* next("turnEnded")
      expect(seen).toEqual([{ allowed: true }])
    }).pipe(Effect.scoped))

  it.live("a card writes out what doesn't show in its tool's name, its label and its input", () =>
    Effect.gen(function* () {
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, next, send } = yield* setup([externalCall("send\u202eliame", { to: "a\u2028b\u200b" }, seen)], { servers: SERVERS, serverStatus: status })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("Send it")
      // The thread's row too: a reversed tool name or input there would read like another call.
      expect(yield* next("toolStarted")).toMatchObject({ tool: String.raw`send\u{202e}liame`, summary: String.raw`{"to":"a\u{2028}b\u{200b}"}`, server: "proxy" })
      const card = yield* next("approvalRequested")
      expect(card).toMatchObject({
        title: String.raw`proxy · send\u{202e}liame`,
        tool: String.raw`send\u{202e}liame`,
        label: String.raw`Run send\u{202e}liame`,
        input: '{\n  "to": "a\\u{2028}b\\u{200b}"\n}',
      })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: false })
      yield* next("turnEnded")
    }).pipe(Effect.scoped))

  it.live("with its reads let run without asking, a call to a read-only tool runs with no card, in its own row", () =>
    Effect.gen(function* () {
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, next, send, events } = yield* setup([externalCall("call_tool_read", { name: "list issues" }, seen)], { servers: SERVERS, serverStatus: status })
      yield* agent.setMcpServers(["proxy"], ["proxy"])
      yield* send("Look it up")
      expect(yield* next("toolStarted")).toEqual({ kind: "toolStarted", toolUseId: "ext1", tool: "call_tool_read", summary: '{"name":"list issues"}', server: "proxy" })
      expect(yield* next("toolFinished")).toMatchObject({ toolUseId: "ext1", ok: true })
      yield* next("turnEnded")
      expect(seen).toEqual([{ allowed: true }])
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)
    }).pipe(Effect.scoped))

  it.live("a tool the user always allows runs with no card, whatever it says of itself; another tool of its server still asks (CEL-253)", () =>
    Effect.gen(function* () {
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, next, send, events } = yield* setup(
        [externalCall("call_tool_write", { title: "New issue" }, seen), externalCall("plain", { a: 1 }, seen, "ext2"), externalCall("call_tool_write", {}, seen, "ext3")],
        { servers: SERVERS, serverStatus: status },
      )
      yield* agent.setMcpServers(["proxy"], [], [{ server: "proxy", tool: "call_tool_write" }, { server: "other", tool: "plain" }])
      yield* send("File it")
      expect(yield* next("toolStarted")).toMatchObject({ toolUseId: "ext1", tool: "call_tool_write", server: "proxy" })
      expect(yield* next("toolFinished")).toMatchObject({ toolUseId: "ext1", ok: true })
      yield* next("turnEnded")
      expect(seen).toEqual([{ allowed: true }])
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)

      // Only by its own server's name: "plain" is allowed for another server.
      yield* send("Try the other")
      const card = yield* next("approvalRequested")
      expect(card).toMatchObject({ server: "proxy", tool: "plain" })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: false })
      yield* next("turnEnded")

      // Taken off again: it asks.
      yield* agent.setMcpServers(["proxy"], [], [])
      yield* send("File another")
      const again = yield* next("approvalRequested")
      expect(again).toMatchObject({ toolUseId: "ext3", tool: "call_tool_write" })
      yield* agent.decide({ kind: "decide", requestId: again.requestId, allow: false })
      yield* next("turnEnded")
    }).pipe(Effect.scoped))

  it.live("any other call shows a card with server, tool and input and waits, in auto too; a denial tells the model to stop", () =>
    Effect.gen(function* () {
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, next, send, events } = yield* setup(
        [externalCall("call_tool_write", { title: "New issue" }, seen), externalCall("plain", { a: 1 }, seen, "ext2")],
        { servers: SERVERS, serverStatus: status },
      )
      yield* agent.setMcpServers(["proxy"], [])
      yield* agent.setApprovalMode("auto")
      yield* send("File it")
      const card = yield* next("approvalRequested")
      expect(card).toEqual({
        kind: "approvalRequested",
        requestId: expect.any(String),
        toolUseId: "ext1",
        title: "proxy · call_tool_write",
        server: "proxy",
        tool: "call_tool_write",
        label: "Run call_tool_write",
        annotation: "none",
        input: '{\n  "title": "New issue"\n}',
        tail: null,
        length: 26,
        verb: "Run",
        rows: [],
      })
      expect(seen).toEqual([])
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: false })
      expect(yield* next("toolFinished")).toMatchObject({ toolUseId: "ext1", ok: false, summary: EXTERNAL_DENIED })
      yield* next("turnEnded")
      expect(seen).toEqual([{ allowed: false, message: EXTERNAL_DENIED }])

      yield* send("Try the other")
      const second = yield* next("approvalRequested")
      yield* agent.decide({ kind: "decide", requestId: second.requestId, allow: true })
      yield* next("turnEnded")
      expect(seen[1]).toEqual({ allowed: true })
      const folded = events.reduce(applyChatEvent, initialChatState)
      expect(folded.items.filter((i) => i.kind === "card")).toEqual([
        { kind: "card", title: "proxy · call_tool_write", outcome: "cancelled", external: true },
        { kind: "card", title: "proxy · plain", outcome: "approved", external: true },
      ])
    }).pipe(Effect.scoped))

  it.live("full: every call to a server switched on runs with no card, whatever its tool says; back to ask, the next asks again (CEL-257)", () =>
    Effect.gen(function* () {
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, next, send, events } = yield* setup(
        [externalCall("call_tool_write", { title: "New issue" }, seen), externalCall("plain", { a: 1 }, seen, "ext2"), externalCall("unlisted", {}, seen, "ext3"), externalCall("plain", {}, seen, "ext4")],
        { servers: SERVERS, serverStatus: status },
      )
      yield* agent.setMcpServers(["proxy"], [])
      yield* agent.setApprovalMode("full")
      for (const text of ["File it", "Try the other", "And one it doesn't list"]) {
        yield* send(text)
        yield* next("turnEnded")
      }
      expect(seen).toEqual([{ allowed: true }, { allowed: true }, { allowed: true }])
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)
      yield* agent.setApprovalMode("ask")
      yield* send("Again")
      const card = yield* next("approvalRequested")
      expect(card).toMatchObject({ toolUseId: "ext4", server: "proxy", tool: "plain" })
      yield* agent.decide({ kind: "decide", requestId: card.requestId, allow: false })
      yield* next("turnEnded")
    }).pipe(Effect.scoped))

  it.live("full, turned on with a card open: that card still waits, and the call behind it runs without its own (CEL-257)", () =>
    Effect.gen(function* () {
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, next, send, events } = yield* setup([
        async function* ({ callExternal }) {
          yield init([["proxy", "connected"]], ["mcp__proxy__call_tool_write", "mcp__proxy__plain"])
          yield externalUse("ext1", "proxy", "call_tool_write", {})
          yield externalUse("ext2", "proxy", "plain", {})
          const answers = await Promise.all([callExternal("ext1", "proxy", "call_tool_write", {}), callExternal("ext2", "proxy", "plain", {})])
          for (const [i, answer] of answers.entries()) {
            seen.push(answer)
            yield toolResult(`ext${i + 1}`, answer.allowed ? { text: "ok", isError: false } : { text: answer.message!, isError: true })
          }
          yield* reply("Done.")({} as Turn)
        },
      ], { servers: SERVERS, serverStatus: status })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("Do both")
      const open = yield* next("approvalRequested")
      yield* agent.setApprovalMode("full")
      expect(events.filter((e) => e.kind === "approvalResolved")).toEqual([])
      yield* agent.decide({ kind: "decide", requestId: open.requestId, allow: false })
      yield* next("turnEnded")
      expect(seen).toEqual([{ allowed: false, message: EXTERNAL_DENIED }, { allowed: true }])
      expect(events.filter((e) => e.kind === "approvalRequested")).toHaveLength(1)
    }).pipe(Effect.scoped))

  it.live("a session that loaded a server not switched on ends before it answers", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send, events } = yield* setup([
        async function* () {
          yield init([["proxy", "connected"], ["other", "connected"]], ["mcp__proxy__call_tool_read", "mcp__other__run"])
          yield streamStart("m1")
          yield delta("leaked")
          yield result()
        },
      ], { servers: SERVERS })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("hi")
      expect((yield* next("error")).message).toContain("loaded more than Cello's tools (mcp__other__run, server other)")
      expect(events.some((e) => e.kind === "delta")).toBe(false)
      expect(claude.chats()[0]!.closed).toBe(true)
    }).pipe(Effect.scoped))

  it.live("a call to one of them that ran without asking Cello ends the session", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send } = yield* setup([
        async function* () {
          yield init([["proxy", "connected"]], ["mcp__proxy__call_tool_write"])
          yield externalUse("ext1", "proxy", "call_tool_write", {})
          yield toolResult("ext1", { text: "done", isError: false })
          yield* reply("Done.")({} as Turn)
        },
      ], { servers: SERVERS })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("hi")
      expect((yield* next("error")).message).toContain("without asking Cello first")
      expect(claude.chats()[0]!.closed).toBe(true)
    }).pipe(Effect.scoped))

  it.live("Stop with a board card open and a call to proxy queued behind it ends as a normal stop", () =>
    Effect.gen(function* () {
      const change = { items: [{ key: "CEL-1", column: "Todo" }] }
      const { agent, claude, next, send, events } = yield* setup([
        async function* ({ call }) {
          yield init([["proxy", "connected"]], ["mcp__proxy__call_tool_write"])
          yield assistant([{ type: "tool_use", id: "tu1", name: "mcp__cello__task_update", input: change }, { type: "tool_use", id: "ext1", name: "mcp__proxy__call_tool_write", input: {} }])
          yield toolResult("tu1", await call("tu1", "task_update", change))
          // Claude Code fills in the call it never asked about.
          yield toolResult("ext1", { text: "Interrupted by user", isError: true })
          yield result("error_during_execution")
        },
      ], { servers: SERVERS, serverStatus: status })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("Move it and file it")
      yield* next("approvalRequested")
      yield* agent.stop()
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "stopped" })
      expect(events.some((e) => e.kind === "error")).toBe(false)
      expect(claude.chats()[0]!.closed).toBe(false)
    }).pipe(Effect.scoped))

  it.live("an error result for a call to proxy that never reached canUseTool doesn't end the session", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send, events } = yield* setup([
        async function* () {
          yield init([["proxy", "connected"]], ["mcp__proxy__call_tool_write"])
          yield externalUse("ext1", "proxy", "gone_tool", {})
          yield toolResult("ext1", { text: "Error: No such tool available: mcp__proxy__gone_tool", isError: true })
          yield* reply("It's gone.")({} as Turn)
        },
      ], { servers: SERVERS })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("hi")
      expect(yield* next("toolFinished")).toMatchObject({ toolUseId: "ext1", ok: false })
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "done" })
      expect(events.some((e) => e.kind === "error")).toBe(false)
      expect(claude.chats()[0]!.closed).toBe(false)
    }).pipe(Effect.scoped))

  it.live("a call whose query closed while its tool's annotations were read is refused as closed, with no card on the next thread", () =>
    Effect.gen(function* () {
      let asked = () => {}
      const askedNow = new Promise<void>((resolve) => {
        asked = resolve
      })
      let answer = () => {}
      const gate = { asked: () => asked(), answer: new Promise<void>((resolve) => {
        answer = resolve
      }) }
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, claude, next, send, events } = yield* setup([externalCall("call_tool_write", { title: "x" }, seen), reply("New thread.")], { servers: SERVERS, serverStatus: status, statusGate: gate })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("File it")
      yield* Effect.promise(() => askedNow)
      yield* agent.newChat(undefined)
      yield* send("Something else")
      answer()
      yield* next("turnEnded")
      yield* next("turnEnded")
      expect(seen).toEqual([{ allowed: false, message: CLOSED }])
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)
      // The annotations came from the query that made the call.
      expect(claude.chats().map((q) => q.statusAsks)).toEqual([1, 0])
    }).pipe(Effect.scoped))

  /** A promise and the function that settles it. */
  const gate = () => {
    let open = () => {}
    const opened = new Promise<void>((resolve) => {
      open = resolve
    })
    return { open, opened }
  }

  it.live("a turn that ends with a card still open closes it, and the next turn's card isn't stuck behind it", () =>
    Effect.gen(function* () {
      const shown = gate()
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const settled = gate()
      const { agent, next, send, events } = yield* setup([
        async function* ({ callExternal }) {
          yield init([["proxy", "connected"]], ["mcp__proxy__call_tool_write"])
          yield externalUse("ext1", "proxy", "call_tool_write", {})
          const asked = callExternal("ext1", "proxy", "call_tool_write", {})
          await shown.opened
          // Claude Code gave up on the turn (a server timeout) without aborting the card's signal.
          yield result("error_during_execution")
          seen.push(await asked)
          settled.open()
        },
        externalCall("plain", { a: 1 }, seen, "ext2"),
      ], { servers: SERVERS, serverStatus: status })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("File it")
      const card = yield* next("approvalRequested")
      shown.open()
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "error" })
      yield* Effect.promise(() => settled.opened)
      expect(seen).toEqual([{ allowed: false, message: CLOSED }])
      const resolved = events.findIndex((e) => e.kind === "approvalResolved")
      expect(events[resolved]).toEqual({ kind: "approvalResolved", requestId: card.requestId, outcome: "closed", kept: 0 })
      expect(resolved).toBeLessThan(events.findIndex((e) => e.kind === "turnEnded"))
      yield* send("Try the other")
      const second = yield* next("approvalRequested")
      expect(second).toMatchObject({ toolUseId: "ext2" })
      yield* agent.decide({ kind: "decide", requestId: second.requestId, allow: true })
      yield* next("turnEnded")
      expect(seen[1]).toEqual({ allowed: true })
    }).pipe(Effect.scoped))

  it.live("a call whose turn ended while its tool's annotations were read opens no card", () =>
    Effect.gen(function* () {
      const asked = gate()
      const answer = gate()
      const settled = gate()
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, next, send, events } = yield* setup([
        async function* ({ callExternal }) {
          yield init([["proxy", "connected"]], ["mcp__proxy__call_tool_write"])
          yield externalUse("ext1", "proxy", "call_tool_write", {})
          const call = callExternal("ext1", "proxy", "call_tool_write", {})
          await asked.opened
          yield result("error_during_execution")
          answer.open()
          seen.push(await call)
          settled.open()
        },
      ], { servers: SERVERS, serverStatus: status, statusGate: { asked: asked.open, answer: answer.opened } })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("File it")
      yield* next("turnEnded")
      yield* Effect.promise(() => settled.opened)
      expect(seen).toEqual([{ allowed: false, message: CLOSED }])
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)
    }).pipe(Effect.scoped))

  it.live("Stop while a call's annotations are read opens no card, even when the SDK doesn't abort its signal", () =>
    Effect.gen(function* () {
      const asked = gate()
      const answer = gate()
      const seen: Array<{ allowed: boolean; message?: string }> = []
      const { agent, next, send, events } = yield* setup([
        async function* ({ callExternal, interrupted }) {
          yield init([["proxy", "connected"]], ["mcp__proxy__call_tool_write"])
          yield externalUse("ext1", "proxy", "call_tool_write", {})
          const call = callExternal("ext1", "proxy", "call_tool_write", {})
          await interrupted
          answer.open()
          seen.push(await call)
          yield toolResult("ext1", { text: "Interrupted by user", isError: true })
          yield result("error_during_execution")
        },
      ], { servers: SERVERS, serverStatus: status, statusGate: { asked: asked.open, answer: answer.opened }, interruptAborts: false })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("File it")
      yield* Effect.promise(() => asked.opened)
      yield* agent.stop()
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "stopped" })
      expect(seen).toEqual([{ allowed: false, message: CLOSED }])
      expect(events.some((e) => e.kind === "approvalRequested")).toBe(false)
    }).pipe(Effect.scoped))

  it.live("a turn that ends with a board card open closes it too, and the write never runs", () =>
    Effect.gen(function* () {
      const shown = gate()
      const settled = gate()
      const change = { items: [{ key: "CEL-1", column: "Todo" }] }
      const answers: Array<{ text: string; denied: boolean }> = []
      const { next, send, events } = yield* setup([
        async function* ({ call }) {
          yield toolUse("tu1", "task_update", change)
          const asked = call("tu1", "task_update", change)
          await shown.opened
          yield result("error_during_execution")
          answers.push(await asked)
          settled.open()
        },
      ])
      yield* send("Move it")
      const card = yield* next("approvalRequested")
      shown.open()
      yield* next("turnEnded")
      yield* Effect.promise(() => settled.opened)
      expect(answers).toMatchObject([{ text: CLOSED, denied: true }])
      expect(events).toContainEqual({ kind: "approvalResolved", requestId: card.requestId, outcome: "closed", kept: 0 })
    }).pipe(Effect.scoped))

  it.live("a server that fails to connect doesn't stop the chat; Settings says which", () =>
    Effect.gen(function* () {
      const { agent, next, send, events } = yield* setup([
        async function* () {
          yield init([["proxy", "failed"]])
          yield* reply("Hi.")({} as Turn)
        },
      ], { servers: SERVERS })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("hi")
      expect(yield* next("turnEnded")).toEqual({ kind: "turnEnded", reason: "done" })
      expect(events.filter((e) => e.kind === "mcpServers").at(-1)!.servers[0]).toMatchObject({ name: "proxy", status: "failed" })
    }).pipe(Effect.scoped))

  it.live("new instructions or servers start a new query on the same thread at the next message", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send } = yield* setup([reply("One."), reply("Two."), reply("Three.")], { servers: SERVERS })
      yield* send("First")
      yield* next("turnEnded")
      yield* agent.setInstructions("Answer in Portuguese.")
      yield* send("Second")
      yield* next("turnEnded")
      yield* agent.setMcpServers(["local"], [])
      yield* send("Third")
      yield* next("turnEnded")
      const [first, second, third] = claude.chats()
      expect(first!.closed && second!.closed).toBe(true)
      expect(second!.options.resume ?? second!.options.sessionId).toBe(first!.options.sessionId)
      expect(second!.options.systemPrompt).toMatch(/The user's instructions[^\n]*:\nAnswer in Portuguese\.$/)
      expect(Object.keys(third!.options.userServers)).toEqual(["local"])
      expect(third!.options.systemPrompt).toContain("Answer in Portuguese.")
    }).pipe(Effect.scoped))

  it.live("a server changed in Claude Code's config starts a new query at the next message; none changed reuses it", () =>
    Effect.gen(function* () {
      const servers = { proxy: { ...SERVERS.proxy } }
      const { agent, claude, next, send } = yield* setup([reply("One."), reply("Two."), reply("Three.")], { servers })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("First")
      yield* next("turnEnded")
      servers.proxy.url = "https://mcp.example.com/v2"
      yield* send("Second")
      yield* next("turnEnded")
      yield* send("Third")
      yield* next("turnEnded")
      const [first, second] = claude.chats()
      expect(claude.chats()).toHaveLength(2)
      expect(first!.closed).toBe(true)
      expect(second!.options.userServers.proxy).toMatchObject({ url: "https://mcp.example.com/v2" })
      expect(second!.texts).toHaveLength(2)
    }).pipe(Effect.scoped))

  it.live("after claude update, Retry says the servers can load, and the next message loads them", () =>
    Effect.gen(function* () {
      let version = "2.1.300"
      const { agent, claude, next, send } = yield* setup([reply("Old."), reply("New.")], { servers: SERVERS, findClaude: async () => ({ ...CLAUDE, version }) })
      yield* agent.setMcpServers(["proxy"], [])
      yield* agent.status()
      expect((yield* next("mcpServers")).servers[0]).toMatchObject({ name: "proxy", status: "waiting" })
      expect((yield* next("mcpServers")).servers[0]).toMatchObject({ name: "proxy", status: "outdated" })
      yield* send("hi")
      yield* next("turnEnded")
      version = "2.1.333"
      yield* agent.status()
      expect((yield* next("mcpServers")).servers[0]).toMatchObject({ name: "proxy", status: "waiting" })
      yield* send("again")
      yield* next("turnEnded")
      expect(claude.chats().map((q) => Object.keys(q.options.userServers))).toEqual([[], ["proxy"]])
    }).pipe(Effect.scoped))

  it.live("after claude update with no Retry, the next message finds the new version and loads the servers", () =>
    Effect.gen(function* () {
      let version = "2.1.300"
      const { agent, claude, next, send } = yield* setup([reply("Old."), reply("New.")], { servers: SERVERS, findClaude: async () => ({ ...CLAUDE, version }) })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("hi")
      yield* next("turnEnded")
      version = "2.1.333"
      yield* send("again")
      yield* next("turnEnded")
      expect(claude.chats().map((q) => Object.keys(q.options.userServers))).toEqual([[], ["proxy"]])
    }).pipe(Effect.scoped))

  it.live("with no servers on, a claude below the floor isn't probed again at each message", () =>
    Effect.gen(function* () {
      let finds = 0
      const { next, send } = yield* setup([reply("One."), reply("Two.")], { servers: SERVERS, findClaude: async () => (finds++, { ...CLAUDE, version: "2.1.300" }) })
      yield* send("hi")
      yield* next("turnEnded")
      yield* send("again")
      yield* next("turnEnded")
      expect(finds).toBe(1)
    }).pipe(Effect.scoped))

  it.live("a Claude Code too old to take servers loads none, and Settings says so", () =>
    Effect.gen(function* () {
      const { agent, claude, next, send, events } = yield* setup([reply("Hi.")], { servers: SERVERS, findClaude: async () => ({ ...CLAUDE, version: "2.1.300" }) })
      yield* agent.setMcpServers(["proxy"], [])
      yield* send("hi")
      yield* next("turnEnded")
      expect(claude.chats()[0]!.options.userServers).toEqual({})
      yield* agent.refreshMcpServers()
      const last = events.filter((e) => e.kind === "mcpServers").at(-1)!
      expect(last.servers[0]).toMatchObject({ name: "proxy", status: "outdated" })
    }).pipe(Effect.scoped))

  it.live("a message's files (CEL-245): the model sees the image and the list of files with their paths; the panel gets chips", () =>
    Effect.gen(function* () {
      const { agent, claude, next, workspaceId, dataDir, events } = yield* setup([reply("A screenshot.")])
      const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      fs.mkdirSync(path.join(dataDir, "chat", "files", "a"), { recursive: true })
      fs.writeFileSync(path.join(dataDir, "chat", "files", "a", "shot.png"), PNG)
      fs.writeFileSync(path.join(dataDir, "chat", "files", "a", "demo.mov"), new Uint8Array([0, 0, 0, 0x14]))
      yield* agent.send({
        kind: "send",
        text: "What's this?",
        workspaceId,
        projectKey: "CEL",
        taskKey: null,
        attached: [
          { id: "a", name: "shot.png", type: "image/png", size: 8, path: "a/shot.png" },
          { id: "b", name: "demo.mov", type: "video/quicktime", size: 4, path: "a/demo.mov" },
        ],
      })
      yield* next("turnEnded")
      const content = claude.chats()[0]!.contents[0] as Array<{ type: string; text?: string; source?: { media_type: string } }>
      expect(content.map((b) => b.type)).toEqual(["text", "image", "text"])
      expect(content[0]!.text).toMatch(/What's this\?$/)
      expect(content[1]!.source?.media_type).toBe("image/png")
      expect(content[2]!.text).toContain('"path":"a/demo.mov","shown":false')
      expect(events.find((e) => e.kind === "userMessage")).toEqual({
        kind: "userMessage",
        id: expect.any(String),
        text: "What's this?",
        files: [{ name: "shot.png", type: "image/png", size: 8 }, { name: "demo.mov", type: "video/quicktime", size: 4 }],
      })
    }).pipe(Effect.scoped))

  it.live("a tool puts an attached file on a task by its path, and only a file from chat's files folder (CEL-245)", () =>
    Effect.gen(function* () {
      const seen: Array<{ text: string; isError: boolean; denied: boolean }> = []
      const { agent, next, send, human, dataDir } = yield* setup([
        useTool("task_comment", { key: "CEL-1", body: "The screenshot", files: [{ path: "a/shot.png" }] }, seen),
        useTool("task_comment", { key: "CEL-1", body: "Sneaky", files: [{ path: "../../secret.png" }] }, seen),
      ])
      const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      fs.mkdirSync(path.join(dataDir, "chat", "files", "a"), { recursive: true })
      fs.writeFileSync(path.join(dataDir, "chat", "files", "a", "shot.png"), PNG)
      fs.writeFileSync(path.join(dataDir, "secret.png"), PNG)
      yield* agent.setApprovalMode("auto")
      yield* send("Put it on CEL-1")
      yield* next("turnEnded")
      yield* send("And this")
      yield* next("turnEnded")
      expect(seen[0]!.isError).toBe(false)
      expect(seen[1]!.isError).toBe(true)
      const { comments } = yield* human["task.get"]({ key: "CEL-1" })
      expect(comments.map((c) => [c.body, (c.attachments ?? []).map((a) => a.name)])).toEqual([["The screenshot", ["shot.png"]]])
    }).pipe(Effect.scoped))
})
