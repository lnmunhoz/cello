import { describe, expect, it } from "vitest"
import { CHAT_FEATURES, reaches } from "./chatFeatures.ts"

describe("which chat events a board page gets (CEL-241)", () => {
  it("a page that says it knows MCP gets every event", () => {
    for (const kind of ["delta", "mcpServers", "mcpServersChanged", "instructionsChanged"]) expect(reaches(kind, CHAT_FEATURES)).toBe(true)
  })

  it("a page from before MCP gets only the events it knows, as an unknown one would break it", () => {
    expect(reaches("delta", undefined)).toBe(true)
    expect(reaches("approvalRequested", undefined)).toBe(true)
    for (const kind of ["mcpServers", "mcpServersChanged", "instructionsChanged"]) expect(reaches(kind, undefined)).toBe(false)
    expect(reaches("mcpServers", "mcp")).toBe(false)
  })
})
