import { describe, expect, it } from "vitest"
import { CHAT_FEATURES, MCP_FEATURE, reaches, TOOLS_FEATURE } from "./chatFeatures.ts"

describe("which chat events a board page gets (CEL-241)", () => {
  it("a page that says it knows MCP gets every event", () => {
    for (const kind of ["delta", "mcpServers", "mcpServersChanged", "instructionsChanged"]) expect(reaches(kind, CHAT_FEATURES)).toBe(true)
  })

  it("a page from before MCP gets only the events it knows, as an unknown one would break it", () => {
    expect(reaches("delta", undefined)).toBe(true)
    expect(reaches("approvalRequested", undefined)).toBe(true)
    for (const kind of ["mcpServers", "mcpServersChanged", "instructionsChanged"]) expect(reaches(kind, undefined)).toBe(false)
    expect(reaches("mcpServers", "mcp")).toBe(false)
    // An earlier build of this feature, which sent the whole list at once: its Settings would send what this app ignores.
    expect(reaches("mcpServersChanged", ["mcp"])).toBe(false)
  })
})

describe("the tools always allowed (CEL-253)", () => {
  it("only a page that says it knows them gets mcpToolsChanged; a page that knows only the switches doesn't", () => {
    expect(reaches("mcpToolsChanged", CHAT_FEATURES)).toBe(true)
    expect(reaches("mcpToolsChanged", [MCP_FEATURE])).toBe(false)
    expect(reaches("mcpToolsChanged", undefined)).toBe(false)
    expect(CHAT_FEATURES).toContain(TOOLS_FEATURE)
  })
})
