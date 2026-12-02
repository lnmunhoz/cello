// Cello's MCP server (CEL-239): the 20 tools registered on McpServer, the guide as `cello://guide`, and the
// instructions a client shows its model. The door provides the board: `cello mcp` (stdio) now, the board's /mcp later.
import { CelloClient } from "@cello/client/client"
import { olderBoardText } from "@cello/release/updates"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as SchemaIssue from "effect/SchemaIssue"
import * as McpSchema from "effect/ai/McpSchema"
import * as McpServer from "effect/ai/McpServer"
import * as Tool from "effect/ai/Tool"
import { GUIDE } from "./guide.ts"
import { McpBoard } from "./McpBoard.ts"
import { type CelloTool, fieldsIn, RENAMED_FLAGS, type Reply, TOOLS, type ToolNeeds } from "./tools.ts"

export const SERVER_NAME = "cello"

/** What a client shows its model before any call: the workflow in short; the whole guide is a resource. */
export const INSTRUCTIONS = `Cello is the human's task board. Work starts as a task: find it (task_list, cello_search) or create it with the human's words.
- Start with cello_context: the project, its columns, labels, open milestones and recent activity.
- A call without project uses the project of the folder this server runs in; pass project (a key like CEL) for another.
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
    structuredContent: reply.data,
    isError: reply.isError === true,
  })

const failed = (text: string) => new McpSchema.CallToolResult({ content: [{ type: "text", text }], isError: true })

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
    const renamed = RENAMED_FLAGS[name]
    const hint = renamed !== undefined && fields.includes(renamed.field) ? `; use ${renamed.field}, this tool's name for --${name}` : ""
    return `${where === "" ? "there's no" : `${where} has no`} field "${name}"${hint}.`
  }).join(" ")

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

type Guard = Effect.Success<typeof versionGuard>

/** One tool on the server: decode the input, run it, and answer every failure and defect in the CLI's words as an error result. */
const register = Effect.fnUntraced(function* (tool: CelloTool, guard: Guard) {
  const server = yield* McpServer.McpServer
  // The board the door provides, kept for each call (a call's own context has only the request).
  const services = yield* Effect.context<ToolNeeds>()
  const decode = Schema.decodeUnknownEffect(tool.params)
  const jsonSchema = Tool.getJsonSchemaFromSchema(tool.params)
  const fields = fieldsIn(jsonSchema)
  const inputSchema = yield* Schema.decodeUnknownEffect(McpSchema.ToolJson)(jsonSchema).pipe(Effect.orDie)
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
    services: services as Context.Context<never>,
    handle: (payload) =>
      decode(payload ?? {}, { onExcessProperty: "error", errors: "all" }).pipe(
        Effect.matchEffect({
          onFailure: (error) => Effect.succeed(failed(`${tool.name}'s input doesn't fit: ${inputProblems(error.issue, fields)}`)),
          onSuccess: (input) =>
            Effect.gen(function* () {
              const older = tool.kind === "read" ? null : yield* guard
              return older === null ? callResult(yield* tool.run(input)) : failed(older)
            }).pipe(
              // A defect too: McpServer would answer it as a JSON-RPC internal error, which tells the model nothing.
              Effect.catchCause((cause) =>
                Cause.hasInterrupts(cause)
                  ? Effect.interrupt
                  : Effect.andThen(
                    Cause.hasDies(cause) ? Effect.logError(`${tool.name} died`, cause) : Effect.void,
                    Effect.map(McpBoard, (board) => failed(board.explain(Cause.squash(cause)))),
                  )
              ),
            ),
        }),
        Effect.provideContext(services),
      ),
  })
})

/** The 20 tools and the guide, for McpServer.layerStdio (or layerHttp) and McpTest. Needs the board's services. */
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
