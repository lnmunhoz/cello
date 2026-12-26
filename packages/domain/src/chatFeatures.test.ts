import { describe, expect, it } from "vitest"
import { CHAT_FEATURES, eventFor, FULL_FEATURE, MCP_FEATURE, reaches, stateFor, TOOLS_FEATURE } from "./chatFeatures.ts"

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

describe("Full access (CEL-257)", () => {
  // What earlier pages say: nothing, the switches, the tools. Each looks its mode up by name, and has no "full".
  const EARLIER = [undefined, null, FULL_FEATURE, [MCP_FEATURE], [MCP_FEATURE, TOOLS_FEATURE]]
  const full = { kind: "approvalModeChanged", mode: "full" }

  it("a page that says it knows Full access gets the mode as it is", () => {
    expect(CHAT_FEATURES).toContain(FULL_FEATURE)
    expect(eventFor(full, CHAT_FEATURES)).toEqual(full)
    expect(eventFor({ kind: "snapshot", state: { approvalMode: "full", items: [] } }, CHAT_FEATURES)).toEqual({ kind: "snapshot", state: { approvalMode: "full", items: [] } })
    expect(stateFor({ approvalMode: "full" }, CHAT_FEATURES)).toEqual({ approvalMode: "full" })
  })

  it("any other page gets auto in its place: in the event, in a snapshot it's sent and in the one it asks for", () => {
    for (const features of EARLIER) {
      expect(eventFor(full, features)).toEqual({ kind: "approvalModeChanged", mode: "auto" })
      expect(eventFor({ kind: "snapshot", state: { approvalMode: "full", items: [] } }, features)).toEqual({ kind: "snapshot", state: { approvalMode: "auto", items: [] } })
      expect(stateFor({ approvalMode: "full", running: true }, features)).toEqual({ approvalMode: "auto", running: true })
    }
  })

  it("changes nothing else, and still holds back the events a page doesn't know", () => {
    for (const mode of ["ask", "auto"]) {
      expect(eventFor({ kind: "approvalModeChanged", mode }, undefined)).toEqual({ kind: "approvalModeChanged", mode })
      expect(stateFor({ approvalMode: mode }, undefined)).toEqual({ approvalMode: mode })
    }
    expect(eventFor({ kind: "delta", text: "full" }, undefined)).toEqual({ kind: "delta", text: "full" })
    expect(eventFor({ kind: "mcpToolsChanged", tools: [] }, [MCP_FEATURE])).toBeNull()
  })
})
