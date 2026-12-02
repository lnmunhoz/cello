// Cello's MCP server (CEL-239): the 20 tools registered on McpServer, the guide as `cello://guide`, and the
// instructions a client shows its model. The door provides the board: `cello mcp` (stdio) now, the board's /mcp later.
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as McpSchema from "effect/ai/McpSchema"
import * as McpServer from "effect/ai/McpServer"
import * as Tool from "effect/ai/Tool"
import { GUIDE } from "./guide.ts"
import { McpBoard } from "./McpBoard.ts"
import { type CelloTool, type Reply, TOOLS, type ToolNeeds } from "./tools.ts"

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

/** One tool on the server: decode the input, run it, and answer every failure in the CLI's words as an error result. */
const register = Effect.fnUntraced(function* (tool: CelloTool) {
  const server = yield* McpServer.McpServer
  // The board the door provides, kept for each call (a call's own context has only the request).
  const services = yield* Effect.context<ToolNeeds>()
  const decode = Schema.decodeUnknownEffect(tool.params)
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
    services: services as Context.Context<never>,
    handle: (payload) =>
      decode(payload ?? {}, { onExcessProperty: "ignore", errors: "all" }).pipe(
        Effect.matchEffect({
          onFailure: (error) => Effect.succeed(failed(`${tool.name}'s input doesn't fit: ${error.message}`)),
          onSuccess: (input) =>
            tool.run(input).pipe(
              Effect.map(callResult),
              Effect.catch((error) => Effect.map(McpBoard, (board) => failed(board.explain(error)))),
            ),
        }),
        Effect.provideContext(services),
      ),
  })
})

/** The 20 tools and the guide, for McpServer.layerStdio (or layerHttp) and McpTest. Needs the board's services. */
export const registrations = Layer.mergeAll(
  Layer.effectDiscard(Effect.forEach(TOOLS, register, { discard: true })),
  McpServer.resource({
    uri: "cello://guide",
    name: "The cello guide",
    description: "Every rule, workflow and command of the cello CLI, which these tools mirror.",
    mimeType: "text/markdown",
    content: Effect.succeed(GUIDE),
  }),
)
