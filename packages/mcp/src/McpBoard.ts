// What the MCP tools (CEL-239) need from the door they're served through: `cello mcp` over stdio provides both,
// the board's /mcp (phase 3) only McpBoard. The tools themselves stay free of Node, so either can serve them.
import type { CliFailure } from "@cello/client/output/errors"
import type { ProjectRef } from "@cello/contract/entities"
import type { Flavor } from "@cello/release/flavor"
import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"

/**
 * Caps on a read's answer. Cello chat's claude has no Read tool, and Claude Code saves an answer too big for the turn
 * to a file only Read opens: past these, text is cut and the answer says `truncated`.
 */
export interface ReadCaps {
  /** task_list's limit when none is given. */
  readonly tasks: number
  /** Characters of a task's description. */
  readonly description: number
  /** Characters of each comment. */
  readonly comment: number
  /** Characters of a page's markdown. */
  readonly doc: number
}

export class McpBoard extends Context.Service<McpBoard, {
  /** The board's address, for page URLs and screenshot links. */
  readonly httpUrl: string
  /** Whose cello:// links to make (release or dev). */
  readonly flavor: Flavor
  /** The project a call without `project` is about: the working folder's over stdio; null when there's none. */
  readonly project: ProjectRef | null
  /** The workspace a call with no project is about (Cello chat's, on All projects); none over MCP. */
  readonly workspaceId?: string
  /** How much a read answers, when the reader has little room (Cello chat); none over MCP. */
  readonly readCaps?: ReadCaps
  /** This client's version: a write to a board older than it is refused (olderBoardText). */
  readonly version: string
  /** The source this caller's writes are credited to (`task_react`'s `last` skips its own comments). */
  readonly source: string | null
  /** A failure in the CLI's words: what to do next. */
  readonly explain: (error: unknown) => string
  /** Sends a file's bytes to the board (POST /uploads) and answers the upload's id. */
  readonly upload: (name: string, bytes: Uint8Array) => Effect.Effect<string, CliFailure>
}>()("cello/McpBoard") {}

/**
 * The approved tool call a write runs for: only Cello chat provides it. Every write takes its command ids from
 * `baseId`, so a replay writes nothing twice, and stops at `signal` (Stop) before its next RPC. Without it
 * (`cello mcp`, /mcp) each RPC gets a fresh id.
 */
export class ToolCall extends Context.Service<ToolCall, {
  readonly baseId: string
  readonly signal: AbortSignal | undefined
}>()("cello/ToolCall") {}

/** Files on the caller's machine, for `path` uploads: only `cello mcp` over stdio provides it. */
export class LocalFiles extends Context.Service<LocalFiles, {
  /** The file's absolute path and bytes; a missing file or one over the size cap fails with its sentence. */
  readonly read: (path: string) => Effect.Effect<{ readonly path: string; readonly bytes: Uint8Array }, CliFailure>
}>()("cello/LocalFiles") {}
