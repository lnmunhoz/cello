import { describe, expect, it } from "vitest"
import { lockdownBreach } from "./ChatAgent.ts"

describe("lockdownBreach: what a claude loaded beyond Cello's tools", () => {
  it("nothing when only cello's tools load, whatever agents Claude Code lists: no tool can start one", () => {
    // Claude Code 2.1.333 lists its built-in agents even with `tools: []` (measured with initializationResult()).
    expect(lockdownBreach({ tools: ["mcp__cello__task_list"], skills: [], plugins: [], agents: ["claude", "Explore", "general-purpose", "Plan"] } as never)).toBeNull()
  })

  it("nothing for the plugins built into Claude Code itself (path `builtin`): they load whatever the options", () => {
    // 2.1.333 loaded cc-plugin-agents-md, -telemetry, -privacy, -plugin-authoring and -verbs with chat's options.
    const builtIn = ["cc-plugin-telemetry", "cc-plugin-privacy"].map((name) => ({ name, path: "builtin", source: `${name}@builtin` }))
    expect(lockdownBreach({ tools: ["mcp__cello__task_list"], skills: [], plugins: builtIn })).toBeNull()
    expect(lockdownBreach({ tools: [], plugins: [...builtIn, { name: "mine", path: "/Users/x/.claude/plugins/mine", source: "mine@market" }] })).toBe("plugin mine")
  })

  it("names any other tool, skill or plugin, five at most", () => {
    expect(lockdownBreach({ tools: ["mcp__cello__task_list", "Bash", "Agent"], skills: ["review"], plugins: [{ name: "x" }] })).toBe("Bash, Agent, skill review, plugin x")
    expect(lockdownBreach({ tools: ["A", "B", "C", "D", "E", "F", "G"] })).toBe("A, B, C, D, E, and 2 more")
  })
})
