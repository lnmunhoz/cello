// Which tool calls Cello chat lets run (CEL-153). canUseTool sees only the calls claude's own permission check
// leaves undecided: a deny rule ends a call first, and an allow rule in settings chat can't switch off (managed
// policy) could skip it. Chat sets no allowedTools and marks its MCP tools `always_ask`, and loads no other tools
// (ChatAgent checks the init message), so in practice each cello call lands here. Reads run without asking; in
// this version nothing else of ours exists. Trust is keyed on the
// server's `source`, never on the name: only an in-process server this process registered says "sdk". No
// `mcpServer` at all means a claude older than the floor.

export const READ_TOOLS = ["task_list", "task_get", "search", "activity_list", "doc_get"] as const

/** The name claude calls a tool of the `cello` server by. */
export const mcpName = (tool: string): string => `mcp__cello__${tool}`

export type Decision = { readonly behavior: "allow" } | { readonly behavior: "deny"; readonly message: string }

export const toolPolicy = (toolName: string, mcpServer: { readonly name: string; readonly source: string } | undefined): Decision => {
  if (mcpServer?.source !== "sdk" || mcpServer.name !== "cello") return { behavior: "deny", message: "Only Cello's board tools are available." }
  if (READ_TOOLS.some((tool) => mcpName(tool) === toolName)) return { behavior: "allow" }
  return { behavior: "deny", message: "That tool isn't available." }
}
