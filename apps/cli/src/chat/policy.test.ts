import { describe, expect, it } from "vitest"
import { toolPolicy } from "./policy.ts"

describe("toolPolicy", () => {
  const cello = { name: "cello", source: "sdk" }

  it("runs Cello's reads", () => {
    expect(toolPolicy("mcp__cello__task_list", cello)).toEqual({ behavior: "allow" })
  })

  it("denies a tool from a server that isn't this process's own, whatever it is called", () => {
    expect(toolPolicy("mcp__cello__task_list", { name: "cello", source: "user" })).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__evil__x", { name: "evil", source: "plugin" })).toMatchObject({ behavior: "deny" })
  })

  it("denies a call with no server at all: built-in tools, or a claude older than the floor", () => {
    expect(toolPolicy("Bash", undefined)).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__cello__task_list", undefined)).toMatchObject({ behavior: "deny" })
  })

  it("denies a cello tool that isn't a read: writes come with approval cards later", () => {
    expect(toolPolicy("mcp__cello__task_archive", cello)).toEqual({ behavior: "deny", message: "That tool isn't available." })
  })
})
