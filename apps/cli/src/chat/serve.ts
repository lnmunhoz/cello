// `cello chat serve` (CEL-153): the desktop app's chat child. It reads ChatCommands as NDJSON on stdin and
// writes ChatEvents to stdout, one per line, until stdin closes. main.ts runs it before the command tree, so
// `cello --help` never lists it, and loads this file (and the Agent SDK) only then.
import { SOURCE_HEADER } from "@cello/contract/rpcs"
import { type ChatCommand, type ChatEvent, parseChatCommand } from "@cello/domain/chat"
import { CHAT_SOURCE } from "@cello/domain/origin"
import { findClaude, signInSettings } from "@cello/host/claudeCode"
import { APP_VERSION } from "@cello/release/version"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import { TaskActions } from "@cello/client/TaskActions"
import { connectTo, endpointOf, postUpload } from "../connect.ts"
import { CliEnv, flavorOf, stderrLogger } from "../env.ts"
import { CliFailure, explain } from "../errors.ts"
import { ChatAgent } from "./ChatAgent.ts"
import { ClaudeQuery } from "./ClaudeQuery.ts"
import { serverReader } from "./mcpServers.ts"
import { jsonLines, ndjsonLine, TOO_LONG } from "./ndjson.ts"

/** One command to the agent method that answers it. */
export const dispatch = (agent: ChatAgent["Service"], command: ChatCommand): Effect.Effect<void> => {
  switch (command.kind) {
    case "status":
      return agent.status()
    case "send":
      return agent.send(command)
    case "stop":
      return agent.stop()
    case "newChat":
      return agent.newChat(command.seed)
    case "listThreads":
      return agent.listThreads()
    case "openThread":
      return agent.openThread(command.sessionId)
    case "renameThread":
      return agent.renameThread(command.sessionId, command.title)
    case "deleteThread":
      return agent.deleteThread(command.sessionId)
    case "decide":
      return agent.decide(command)
    case "setApprovalMode":
      return agent.setApprovalMode(command.mode)
    case "setModel":
      return agent.setModel(command.model, command.effort)
    case "setInstructions":
      return agent.setInstructions(command.text)
    case "setMcpServers":
      return agent.setMcpServers(command.names, command.reads, command.tools ?? [])
    case "refreshMcpServers":
      return agent.refreshMcpServers()
    // setEnabled, switchMcpServer and allowMcpTool are ChatHost's own.
    case "setEnabled":
    case "switchMcpServer":
    case "allowMcpTool":
      return Effect.void
  }
}

const otherError = (message: string): ChatEvent => ({ kind: "error", error: "other", message, resetsAt: null })

/**
 * Answers each line in turn. Send returns once its message is handed to claude, not when the reply ends, so Stop
 * still reaches a running reply. Until then (finding claude, the board, starting the query) it runs beside the
 * loop: Stop and New chat cancel it, and any other command waits for it, so two quick Sends don't race. A line
 * that isn't a command, or a command that dies, is reported as an error event (the cause goes to the log) and
 * the loop goes on.
 */
export const serveLines = <E, R>(lines: Stream.Stream<unknown, E, R>, emit: (event: ChatEvent) => void) =>
  Effect.gen(function* () {
    const agent = yield* ChatAgent
    let sending: Fiber.Fiber<void> | null = null
    const run = (command: ChatCommand) =>
      dispatch(agent, command).pipe(
        Effect.catchCause((cause) => Effect.andThen(Effect.logError("Chat command failed", cause), Effect.sync(() => emit(otherError("Cello chat failed. Try again."))))),
      )
    yield* Stream.runForEach(lines, (line) =>
      Effect.gen(function* () {
        if (line === TOO_LONG) return emit(otherError("Cello chat got a message too long to read."))
        const command = parseChatCommand(line)
        if (command === null) return emit(otherError("Cello chat got a message it can't read."))
        if (sending !== null) yield* command.kind === "stop" || command.kind === "newChat" ? Fiber.interrupt(sending) : Fiber.await(sending)
        sending = null
        if (command.kind === "send") sending = yield* Effect.forkChild(run(command))
        else yield* run(command)
      }))
    if (sending !== null) yield* Fiber.await(sending)
  })

export const serve = Effect.gen(function* () {
  const { env, now, build, exit } = yield* CliEnv
  const chatDir = env.CELLO_CHAT_DIR
  if (!chatDir) return yield* new CliFailure({ message: "cello chat serve needs CELLO_CHAT_DIR, the folder chat keeps its threads in." })
  const endpoint = yield* endpointOf
  const emit = (event: ChatEvent) => void process.stdout.write(ndjsonLine(event))
  const agent = ChatAgent.layer({
    chatDir,
    boardUrl: endpoint.httpUrl,
    env,
    version: build?.version ?? APP_VERSION,
    flavor: flavorOf(build),
    emit,
    findClaude: () => findClaude(env),
    signIn: () => signInSettings(env),
    readMcpServers: serverReader(env),
    now,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    explain: (error) => explain(error, { endpoint, now: now() }),
    // A copy: fetch takes only bytes over a plain ArrayBuffer.
    upload: (name, bytes) => postUpload(endpoint, now)(name, new Uint8Array(bytes)),
  }).pipe(Layer.provide(TaskActions.layer), Layer.provide(ClaudeQuery.layer))
  const stdin = Stream.fromReadableStream({ evaluate: () => Bun.stdin.stream(), onError: (error) => error })
  // Any board answers reads; ChatAgent checks the board's version before each write's card.
  const lines = serveLines(jsonLines(stdin), emit).pipe(Effect.provide(agent), Effect.scoped)
  yield* connectTo(endpoint, { [SOURCE_HEADER]: CHAT_SOURCE }, () => lines, { checkVersion: false })
  // stdin closed: the desktop app quit or restarted chat. The board's socket would keep the process up.
  exit?.(0)
}).pipe(Effect.provide(stderrLogger))
