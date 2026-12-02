import { describe, expect, it } from "vitest"
import { causeLine, lockdownBreach } from "./ChatAgent.ts"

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

describe("lockdownBreach with the user's servers switched on (CEL-241)", () => {
  it("allows exactly their tools and servers; any other server or tool still breaches", () => {
    const init = { tools: ["mcp__cello__task_list", "mcp__proxy__call_tool_read"], mcp_servers: [{ name: "cello" }, { name: "proxy" }] }
    expect(lockdownBreach(init, ["proxy"])).toBeNull()
    expect(lockdownBreach(init)).toBe("mcp__proxy__call_tool_read, server proxy")
    expect(lockdownBreach({ tools: ["mcp__proxy2__x", "mcp__prox__y"], mcp_servers: [{ name: "proxy2" }] }, ["proxy"])).toBe("mcp__proxy2__x, mcp__prox__y, server proxy2")
  })
})

describe("causeLine: what the log says about an SDK failure", () => {
  it("names the error and its exit code, never its text, which can carry an apiKeyHelper's output or the env", () => {
    const leaky = new Error("Claude Code process exited with code 1\nANTHROPIC_AUTH_TOKEN=sk-ant-secret0123456789abcdef")
    expect(causeLine(leaky)).toBe("(Error: exited with code 1)")
    expect(causeLine({ env: { ANTHROPIC_API_KEY: "sk-secret" } })).toBe("(object: stopped unexpectedly)")
  })
})
