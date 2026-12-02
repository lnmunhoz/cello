import { describe, expect, it } from "vitest"
import { cleanSource, mcpSourceOf, showHidden, sourceOf, terminalName } from "./origin.ts"

describe("sourceOf: which tool ran the CLI, from its environment (CEL-232)", () => {
  it.each([
    ["Claude Code in T3 Code", { T3CODE_THREAD_ID: "t1", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }, "Claude Code · T3 Code"],
    ["Codex in T3 Code", { T3CODE_THREAD_ID: "t1", CODEX_THREAD_ID: "c1" }, "Codex · T3 Code"],
    ["another agent, or a terminal, in T3 Code", { T3CODE_THREAD_ID: "t1" }, "T3 Code"],
    ["Claude Code in a terminal app", { CLAUDE_CODE_ENTRYPOINT: "cli", TERM_PROGRAM: "WezTerm" }, "Claude Code · Terminal · WezTerm"],
    ["Claude Code with only its session id", { CLAUDE_CODE_SESSION_ID: "s1" }, "Claude Code"],
    ["Claude Code in the Claude desktop app", { CLAUDE_CODE_ENTRYPOINT: "claude-desktop" }, "Claude Code · Claude desktop"],
    ["Claude Code in an IDE", { CLAUDE_CODE_ENTRYPOINT: "claude-vscode" }, "Claude Code · IDE · VS Code"],
    ["Claude Code on the Agent SDK", { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }, "Claude Code · Agent SDK app"],
    ["Claude Code headless", { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, "Claude Code · Headless (claude -p)"],
    ["Claude Code with an entrypoint it doesn't know", { CLAUDE_CODE_ENTRYPOINT: "remote" }, "Claude Code · remote"],
    ["Codex in a terminal", { CODEX_SANDBOX: "seatbelt", TERM_PROGRAM: "iTerm.app" }, "Codex"],
    ["a plain terminal or a script", { TERM_PROGRAM: "WezTerm" }, "CLI"],
    ["nothing at all", {}, "CLI"],
  ])("%s is %s", (_, env, label) => {
    expect(sourceOf(env)).toBe(label)
  })

  it("ignores variables that are set but empty", () => {
    expect(sourceOf({ T3CODE_THREAD_ID: "", CLAUDE_CODE_ENTRYPOINT: " " })).toBe("CLI")
  })
})

describe("cleanSource: a source from a request header, as the server keeps it", () => {
  it("trims, drops control characters and caps the length; empty is none", () => {
    expect(cleanSource("  Claude Code · T3 Code ")).toBe("Claude Code · T3 Code")
    expect(cleanSource("CLI\u0007\n")).toBe("CLI")
    expect(cleanSource("x".repeat(200))).toHaveLength(80)
    expect(cleanSource("  ")).toBeNull()
    expect(cleanSource(undefined)).toBeNull()
  })

  // CEL-239: "mcpproxy" plus a zero-width space would be another actor that reads the same.
  it("drops invisible format characters (zero-width, bidi marks), so two names that look alike are one", () => {
    expect(cleanSource("mcpproxy\u200b")).toBe("mcpproxy")
    expect(cleanSource("\u202eCodex\u200d\ufeff")).toBe("Codex")
    expect(cleanSource("\u200b")).toBeNull()
    expect(mcpSourceOf("mcpproxy-go\u2060")).toBe("via mcpproxy")
    expect(cleanSource("Co\u2028dex")).toBe("Codex")
  })
})

describe("showHidden: text that must read as it is, with what doesn't show written out (CEL-241)", () => {
  it("writes controls, format marks and line or paragraph separators as escapes, and keeps what it's told to", () => {
    expect(showHidden("rm\u202e-rf\u200b")).toBe(String.raw`rm\u{202e}-rf\u{200b}`)
    expect(showHidden("a\u2028b\u2029c\u0007")).toBe(String.raw`a\u{2028}b\u{2029}c\u{7}`)
    expect(showHidden("one\ntwo")).toBe(String.raw`one\u{a}two`)
    expect(showHidden("one\ntwo", "\n")).toBe("one\ntwo")
    expect(showHidden("plain · text 🙂")).toBe("plain · text 🙂")
  })

  it("writes out variation selectors and the other code points that never show", () => {
    expect(showHidden("pay\ufe0fpal")).toBe(String.raw`pay\u{fe0f}pal`)
    expect(showHidden("pay\u{e0100}pal")).toBe(String.raw`pay\u{e0100}pal`)
    expect(showHidden("a\u034fb\u3164c")).toBe(String.raw`a\u{34f}b\u{3164}c`)
    // An emoji with its presentation selector stays readable: the selector is written out after it.
    expect(showHidden("ship it ❤\ufe0f")).toBe(String.raw`ship it ❤\u{fe0f}`)
  })
})

describe("terminalName", () => {
  it("gives TERM_PROGRAM values their usual names, and the rest as they are", () => {
    expect(terminalName("iTerm.app")).toBe("iTerm")
    expect(terminalName("vscode")).toBe("VS Code")
    expect(terminalName("WezTerm")).toBe("WezTerm")
  })
})

describe("mcpSourceOf: a client of the board's /mcp, by the name it gave at initialize (CEL-239)", () => {
  it("names the client the call came through, mcpproxy by its usual name", () => {
    expect(mcpSourceOf("mcpproxy-go")).toBe("via mcpproxy")
    expect(mcpSourceOf("claude-code")).toBe("via claude-code")
  })

  it("cleans the name like a header's, and falls back to MCP without one", () => {
    expect(mcpSourceOf(" agent\u0007 ")).toBe("via agent")
    expect(mcpSourceOf("x".repeat(200))).toHaveLength(80)
    expect(mcpSourceOf("  ")).toBe("via MCP")
    expect(mcpSourceOf(undefined)).toBe("via MCP")
  })
})
