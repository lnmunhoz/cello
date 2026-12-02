// CEL-239: every board action the CLI has is an MCP tool. Each command maps to the tool that does the same, or
// to the reason it stays CLI-only; a new command fails here until it gets one or the other.
import { TOOLS } from "@cello/mcp/tools"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { commandPages } from "./reference.ts"

const COVERED: Readonly<Record<string, string | { readonly cliOnly: string }>> = {
  context: "cello_context",
  init: { cliOnly: "makes the repo a project: a setup step for the human, on this machine" },
  "task list": "task_list",
  "task get": "task_get",
  "task create": "task_create",
  "task edit": "task_update",
  "task move": "task_update",
  "task label": "task_update",
  "task comment": "task_comment",
  "task react": "task_react",
  "label list": "label_list",
  "label create": "label_save",
  "label update": "label_save",
  "label archive": "label_archive",
  "milestone list": "milestone_list",
  "milestone show": "milestone_list",
  "milestone create": "milestone_save",
  "milestone edit": "milestone_save",
  "milestone close": "milestone_close",
  "milestone reopen": "milestone_close",
  "doc publish": "doc_publish",
  "doc list": "doc_list",
  "doc get": "doc_get",
  "doc archive": "doc_archive",
  open: { cliOnly: "opens something on the human's screen" },
  search: "cello_search",
  related: "cello_related",
  guide: { cliOnly: "the server's instructions, and the cello://guide resource" },
  mcp: { cliOnly: "the MCP server itself" },
  start: { cliOnly: "runs the server on this machine" },
  "service install": { cliOnly: "the machine's background service" },
  "service status": { cliOnly: "the machine's background service" },
  "service restart": { cliOnly: "the machine's background service" },
  "service uninstall": { cliOnly: "the machine's background service" },
  "remote set": { cliOnly: "which board this machine's CLI uses" },
  "remote clear": { cliOnly: "which board this machine's CLI uses" },
  "remote status": { cliOnly: "which board this machine's CLI uses" },
  backup: { cliOnly: "works on the data folder, on the board's machine" },
  "backup list": { cliOnly: "works on the data folder, on the board's machine" },
  restore: { cliOnly: "works on the data folder, on the board's machine" },
  builds: { cliOnly: "the server's builds, for whoever runs it" },
}

/** Tools with no command, and why. */
const TOOL_ONLY: Readonly<Record<string, string>> = {
  task_archive: "Cello chat archives tasks (CEL-153); the CLI has no command for it yet",
}

describe("MCP parity", () => {
  it("every CLI command maps to a tool or a reason it stays in the CLI, and every tool to a command", async () => {
    const { pages } = await Effect.runPromise(commandPages)
    const commands = pages.map((p) => p.path.join(" "))
    expect(commands.filter((c) => !(c in COVERED)), "commands with no tool and no reason: add one to COVERED").toEqual([])
    expect(Object.keys(COVERED).filter((c) => !commands.includes(c)), "COVERED names a command that's gone").toEqual([])
    const tools = new Set(TOOLS.map((t) => t.name))
    const named = [...Object.values(COVERED).filter((v): v is string => typeof v === "string"), ...Object.keys(TOOL_ONLY)]
    expect(named.filter((t) => !tools.has(t)), "COVERED names a tool that doesn't exist").toEqual([])
    expect([...tools].filter((t) => !named.includes(t)), "a tool no command matches").toEqual([])
    expect(tools.size).toBe(20)
  })
})
