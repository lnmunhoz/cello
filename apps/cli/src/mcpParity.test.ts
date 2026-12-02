// CEL-239: every board action the CLI has is an MCP tool. Each command maps to the tool that does the same, or
// to the reason it stays CLI-only; a new command fails here until it gets one or the other.
import { fieldsIn, RENAMED_FLAGS, TOOLS } from "@cello/mcp/tools"
import * as Effect from "effect/Effect"
import * as Tool from "effect/ai/Tool"
import { describe, expect, it } from "vitest"
import { commandPages } from "./reference.ts"

const COVERED = new Map<string, string | { readonly cliOnly: string }>([
  ["context", "cello_context"],
  ["init", { cliOnly: "makes the repo a project: a setup step for the human, on this machine" }],
  ["task list", "task_list"],
  ["task get", "task_get"],
  ["task create", "task_create"],
  ["task edit", "task_update"],
  ["task move", "task_update"],
  ["task label", "task_update"],
  ["task comment", "task_comment"],
  ["task react", "task_react"],
  ["label list", "label_list"],
  ["label create", "label_save"],
  ["label update", "label_save"],
  ["label archive", "label_archive"],
  ["milestone list", "milestone_list"],
  ["milestone show", "milestone_list"],
  ["milestone create", "milestone_save"],
  ["milestone edit", "milestone_save"],
  ["milestone close", "milestone_close"],
  ["milestone reopen", "milestone_close"],
  ["doc publish", "doc_publish"],
  ["doc list", "doc_list"],
  ["doc get", "doc_get"],
  ["doc archive", "doc_archive"],
  ["open", { cliOnly: "opens something on the human's screen" }],
  ["search", "cello_search"],
  ["related", "cello_related"],
  ["guide", { cliOnly: "the server's instructions, and the cello://guide resource" }],
  ["mcp", { cliOnly: "the MCP server itself" }],
  ["start", { cliOnly: "runs the server on this machine" }],
  ["service install", { cliOnly: "the machine's background service" }],
  ["service status", { cliOnly: "the machine's background service" }],
  ["service restart", { cliOnly: "the machine's background service" }],
  ["service uninstall", { cliOnly: "the machine's background service" }],
  ["remote set", { cliOnly: "which board this machine's CLI uses" }],
  ["remote clear", { cliOnly: "which board this machine's CLI uses" }],
  ["remote status", { cliOnly: "which board this machine's CLI uses" }],
  ["backup", { cliOnly: "works on the data folder, on the board's machine" }],
  ["backup list", { cliOnly: "works on the data folder, on the board's machine" }],
  ["restore", { cliOnly: "works on the data folder, on the board's machine" }],
  ["builds", { cliOnly: "the server's builds, for whoever runs it" }],
])

/** Tools with no command, and why. */
const TOOL_ONLY = new Map<string, string>([
  ["task_archive", "Cello chat archives tasks (CEL-153); the CLI has no command for it yet"],
])

/** Flags no tool takes, and why. */
const LEFT_OUT = new Map<string, string>([
  ["json", "every tool answers the text and the --json shape both"],
  ["body-file", "reads the text from a file; a tool takes the text itself"],
])

/** A flag one command names as another of its tool's fields, and why; checked before the tool's own fields. */
const RENAMED_HERE = new Map<string, { readonly field: string; readonly why: string }>([
  ["label update --name", { field: "rename", why: "label_save's name picks the label, so the new name is rename" }],
  ["milestone edit --name", { field: "rename", why: "milestone_save's name picks the milestone, so the new name is rename" }],
])

describe("MCP parity", () => {
  it("every CLI command maps to a tool or a reason it stays in the CLI, and every tool to a command", async () => {
    const { pages } = await Effect.runPromise(commandPages)
    const commands = pages.map((p) => p.path.join(" "))
    expect(commands.filter((c) => !COVERED.has(c)), "commands with no tool and no reason: add one to COVERED").toEqual([])
    expect([...COVERED.keys()].filter((c) => !commands.includes(c)), "COVERED names a command that's gone").toEqual([])
    const tools = new Set(TOOLS.map((t) => t.name))
    const named = [...[...COVERED.values()].filter((v): v is string => typeof v === "string"), ...TOOL_ONLY.keys()]
    expect(named.filter((t) => !tools.has(t)), "COVERED names a tool that doesn't exist").toEqual([])
    expect([...tools].filter((t) => !named.includes(t)), "a tool no command matches").toEqual([])
    expect(tools.size).toBe(20)
  })

  it("every flag of a covered command is a field of its tool, under its own name, a rename, or a reason it's left out", async () => {
    const { pages } = await Effect.runPromise(commandPages)
    const used = new Set<string>()
    const missing: string[] = []
    for (const { path, page } of pages) {
      const command = path.join(" ")
      const tool = TOOLS.find((t) => t.name === COVERED.get(command))
      if (tool === undefined) continue
      const fields = fieldsIn(Tool.getJsonSchemaFromSchema(tool.params))
      for (const row of page.flags) {
        const flag = row.name.split(" ")[0]!.replace(/^--/, "")
        const key = `${command} --${flag}`
        const field = RENAMED_HERE.get(key)?.field ?? (fields.includes(flag) ? flag : RENAMED_FLAGS.get(flag)?.field)
        const by = RENAMED_HERE.has(key) ? key : field !== flag && field !== undefined ? flag : LEFT_OUT.has(flag) && field === undefined ? flag : null
        if (by !== null) used.add(by)
        if (field === undefined ? !(LEFT_OUT.has(flag)) : !fields.includes(field)) missing.push(`${key} (${tool.name})`)
      }
    }
    expect(missing, "a flag with no field in its tool: add the field, or a rename or reason here").toEqual([])
    const named = [...LEFT_OUT.keys(), ...RENAMED_FLAGS.keys(), ...RENAMED_HERE.keys()]
    expect(named.filter((n) => !used.has(n)), "a rename or reason no flag needs any more").toEqual([])
  })
})
