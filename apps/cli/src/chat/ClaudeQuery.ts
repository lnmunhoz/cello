// The Claude Agent SDK, behind one service (CEL-153). This is the only file that imports it, and only by a
// dynamic import when the live layer is built, so nothing but `cello chat serve` loads it; tests give the agent a
// fake instead. The SDK ships weekly: keep every SDK type the rest of chat uses re-exported from here.
import type { Options, Query, SDKMessage, SDKSessionInfo, SDKUserMessage, SessionMessage } from "@anthropic-ai/claude-agent-sdk"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { ServerConfig } from "./mcpServers.ts"
import type { ChatTool } from "./tools.ts"

export type { CanUseTool, Options, SDKMessage, SDKSessionInfo, SDKUserMessage, SessionMessage } from "@anthropic-ai/claude-agent-sdk"

/**
 * `query()`'s options, with the in-process tools and the user's servers in place of `mcpServers`: the live layer
 * serves the tools as `cello`, after the user's servers, so none of theirs can take that name.
 */
export type QueryOptions = Omit<Options, "mcpServers"> & {
  readonly celloTools: ReadonlyArray<ChatTool>
  readonly userServers: Readonly<Record<string, ServerConfig>>
}

/**
 * A running query: its messages, and the controls chat uses. `setModel` and `applyFlagSettings` (its `effortLevel`)
 * change the model and effort of a live query from its next message.
 */
export type ChatQuery = AsyncIterable<SDKMessage> &
  Pick<Query, "interrupt" | "close" | "accountInfo" | "initializationResult" | "mcpServerStatus" | "setModel" | "applyFlagSettings">

export class ClaudeQuery extends Context.Service<ClaudeQuery, {
  readonly query: (prompt: AsyncIterable<SDKUserMessage>, options: QueryOptions) => ChatQuery
  readonly listSessions: (dir: string) => Promise<ReadonlyArray<Pick<SDKSessionInfo, "sessionId" | "summary" | "lastModified">>>
  readonly getSessionMessages: (sessionId: string, dir: string) => Promise<ReadonlyArray<Pick<SessionMessage, "type" | "message">>>
  readonly renameSession: (sessionId: string, title: string, dir: string) => Promise<void>
  /** A session that is gone may throw "not found" (sdk.d.ts). */
  readonly deleteSession: (sessionId: string, dir: string) => Promise<void>
}>()("cello/ClaudeQuery") {
  static readonly layer: Layer.Layer<ClaudeQuery> = Layer.effect(
    ClaudeQuery,
    Effect.map(Effect.promise(() => import("@anthropic-ai/claude-agent-sdk")), (sdk) =>
      ClaudeQuery.of({
        query: (prompt, { celloTools, userServers, ...options }) =>
          sdk.query({
            prompt,
            options: {
              ...options,
              // mcpServersDelivery stays at its default, `initialize`: their env and headers go over stdin, not argv.
              mcpServers: {
                ...userServers,
                cello: {
                  ...sdk.createSdkMcpServer({
                    name: "cello",
                    alwaysLoad: true,
                    // shortcut: a 2-minute cap per tool call (the SDK's default has none); lower it if a stuck call
                    // should free the turn sooner.
                    timeout: 120_000,
                    tools: celloTools.map((t) => sdk.tool(t.name, t.description, t.shape, t.handler)),
                  }),
                  // Every call asks canUseTool, even one an allow rule in managed settings covers.
                  tools: celloTools.map((t) => ({ name: t.name, permission_policy: "always_ask" as const })),
                },
              },
            },
          }),
        listSessions: (dir) => sdk.listSessions({ dir, includeWorktrees: false }),
        getSessionMessages: (sessionId, dir) => sdk.getSessionMessages(sessionId, { dir }),
        renameSession: (sessionId, title, dir) => sdk.renameSession(sessionId, title, { dir }),
        deleteSession: (sessionId, dir) => sdk.deleteSession(sessionId, { dir }),
      })),
  )
}
