// Cello's MCP server (CEL-239): the 20 tools registered on McpServer, the guide as `cello://guide`, and the
// instructions a client shows its model. The door provides McpCallers, the board's services for each call:
// `cello mcp` (stdio) has one caller, the board's /mcp one per MCP client.
import { CelloClient } from "@cello/client/client"
import { isBoardError, UNEXPECTED_FOR_AGENT } from "@cello/client/output/errors"
import { olderBoardText } from "@cello/release/updates"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Scope from "effect/Scope"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpSchema from "effect/ai/McpSchema"
import * as McpServer from "effect/ai/McpServer"
import * as Tool from "effect/ai/Tool"
import { GUIDE } from "./guide.ts"
import { McpBoard } from "./McpBoard.ts"
import { type CelloTool, fieldsIn, RENAMED_FLAGS, type Reply, TOOLS, type ToolNeeds } from "./tools.ts"

export const SERVER_NAME = "cello"

/** The protocol versions both doors speak, newest first. */
export const PROTOCOLS = [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26, McpProtocol.v2024_11_05] as const

/**
 * The board's services for one call, by the MCP client making it (the `clientInfo.name` it gave at initialize):
 * the tools' writes are credited to the source in them. Asked on every call, inside the call's scope.
 */
export class McpCallers extends Context.Service<McpCallers, {
  readonly servicesFor: (clientName: string | undefined) => Effect.Effect<Context.Context<ToolNeeds>, never, Scope.Scope>
}>()("cello/McpCallers") {}

/** One caller whatever the client says: `cello mcp`, credited as its environment names it, like any `cello` command. */
export const oneCaller = Layer.effect(McpCallers)(
  Effect.map(Effect.context<ToolNeeds>(), (services) => ({ servicesFor: () => Effect.succeed(services) })),
)

/** What a client shows its model before any call: the workflow in short; the whole guide is a resource. */
export const INSTRUCTIONS = `Cello is the human's task board. Work starts as a task: find it (task_list, cello_search) or create it with the human's words.
- Start with cello_context: the project, its columns, labels, open milestones and recent activity.
- A call without project uses the project of the folder cello mcp runs in (over the board's /mcp there is none); pass project (a key like CEL) for another.
- Before you plan or build, read the task (task_get) and what is linked to it (cello_related).
- Move a task as work goes (task_update with column), and comment progress (task_comment). The column is the task's only state.
- Pass the version task_get showed to task_update, so a change someone made since is refused instead of overwritten.
- Put reports and plans in Cello as pages (doc_publish), not in chat.
- Every result has cello:// links; put them in your replies so the human can open what you changed.
The full CLI guide, with every rule: the cello://guide resource.`

/** The MCP result for a reply: its text, its --json shape as structured content. */
export const callResult = (reply: Reply) =>
  new McpSchema.CallToolResult({
    content: [{ type: "text", text: reply.text }],
    ...(reply.data === undefined ? {} : { structuredContent: reply.data }),
    isError: reply.isError === true,
  })

const failed = (text: string): Reply => ({ text, isError: true })

const UNKNOWN_FIELD = "unknown field"
const issues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => (issue._tag === "UnexpectedKey" ? UNKNOWN_FIELD : SchemaIssue.defaultLeafHook(issue)),
})

/** Why the input doesn't fit, one sentence per problem: an unknown field by name, with the tool's word when it's a CLI flag's. */
const inputProblems = (issue: SchemaIssue.Issue, fields: ReadonlyArray<string>) =>
  issues(issue).issues.map(({ path = [], message }) => {
    const where = path.slice(0, -1).map((p) => (typeof p === "number" ? `[${p}]` : `.${String(p)}`)).join("").replace(/^\./, "")
    if (message !== UNKNOWN_FIELD) return `${where === "" ? "" : `${where}.`}${String(path.at(-1) ?? "input")}: ${message}.`
    const name = String(path.at(-1))
    const renamed = RENAMED_FLAGS.get(name)
    const hint = renamed !== undefined && fields.includes(renamed.field) ? `; use ${renamed.field}, this tool's name for --${name}` : ""
    return `${where === "" ? "there's no" : `${where} has no`} field "${name}"${hint}.`
  }).join(" ")

/** The sentence for a call whose input doesn't fit its tool. */
export const inputProblem = (tool: CelloTool, error: Schema.SchemaError) =>
  `${tool.name}'s input doesn't fit: ${inputProblems(error.issue, fieldsIn(Tool.getJsonSchemaFromSchema(tool.params)))}`

/**
 * Before a write: null when the board is as new as this client, else why not. A board passed once stays passed for
 * the server's life; a refusal asks again next time, so updating the board needs no restart here.
 * shortcut: a board swapped for an older one mid-session isn't seen, upgrade to re-checking on reconnect if that ever happens.
 */
const versionGuard = Effect.sync(() => {
  let passed = false
  return Effect.gen(function* () {
    if (passed) return null
    const { version } = yield* (yield* CelloClient)["server.build"]({})
    const older = olderBoardText(version, (yield* McpBoard).version, "the MCP tools can change the board")
    passed = older === null
    return older
  })
})

type Guard = Effect.Effect<string | null, unknown, ToolNeeds>

/**
 * One call's answer: decode the input, run it, and answer every failure and defect in the CLI's words as an error.
 * Both doors run it, and Cello chat, which checks the board's version on its card instead of `guard`.
 */
export const callTool = (tool: CelloTool, payload: unknown, guard: Guard = Effect.succeed(null)): Effect.Effect<Reply, never, ToolNeeds> =>
  tool.decode(payload ?? {}).pipe(
    Effect.matchEffect({
      onFailure: (error) => Effect.succeed(failed(inputProblem(tool, error))),
      onSuccess: (run) =>
        Effect.gen(function* () {
          const older = tool.kind === "read" ? null : yield* guard
          return older === null ? yield* run : failed(older)
        }).pipe(
          // A defect too: McpServer would answer it as a JSON-RPC internal error, which tells the model nothing.
          // A defect or an error with no sentence reaches the agent as a plain sentence, its detail in the log only:
          // stderr for `cello mcp`, the server's log for /mcp.
          Effect.catchCause((cause) => {
            if (Cause.hasInterrupts(cause)) return Effect.interrupt
            const error = Cause.squash(cause)
            return Cause.hasDies(cause) || !isBoardError(error)
              ? Effect.as(Effect.logError(`${tool.name} failed`, cause), failed(UNEXPECTED_FOR_AGENT))
              : Effect.map(McpBoard, (board) => failed(board.explain(error)))
          }),
        ),
    }),
  )

/** One tool on the server: the caller's board, then callTool. */
const register = Effect.fnUntraced(function* (tool: CelloTool, guard: Guard) {
  const server = yield* McpServer.McpServer
  const callers = yield* McpCallers
  const inputSchema = yield* Schema.decodeUnknownEffect(McpSchema.ToolJson)(Tool.getJsonSchemaFromSchema(tool.params)).pipe(Effect.orDie)
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: tool.description,
      inputSchema,
      annotations: {
        readOnlyHint: tool.kind === "read",
        destructiveHint: tool.kind === "destructive",
        idempotentHint: false,
        openWorldHint: false,
      },
    }),
    annotations: Context.empty(),
    // The caller per call, from the session's initialize: never from the arguments or the session id.
    handle: (payload) =>
      Effect.gen(function* () {
        const { clientInfo } = yield* McpSchema.McpRequestContext
        return callResult(yield* Effect.provideContext(callTool(tool, payload, guard), yield* callers.servicesFor(clientInfo?.name)))
      }).pipe(Effect.scoped),
  })
})

/** The 20 tools and the guide, for McpServer.layerStdio and layerHttp, and McpTest. Needs McpCallers. */
export const registrations = Layer.mergeAll(
  Layer.effectDiscard(Effect.flatMap(versionGuard, (guard) => Effect.forEach(TOOLS, (tool) => register(tool, guard), { discard: true }))),
  McpServer.resource({
    uri: "cello://guide",
    name: "The cello guide",
    description: "Every rule, workflow and command of the cello CLI, which these tools mirror.",
    mimeType: "text/markdown",
    content: Effect.succeed(GUIDE),
  }),
)
