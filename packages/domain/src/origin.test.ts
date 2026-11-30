import { describe, expect, it } from "vitest"
import { originOf, originText, terminalName } from "./origin.ts"



const session = (entrypoint: string | null, more: { terminal?: string | null } = {}) => ({
  entrypoint,
  ...more,
})

describe("originOf: where a session runs, from CLAUDE_CODE_ENTRYPOINT", () => {
  it.each([
    ["cli", "terminal", "Terminal"],
    ["claude-desktop", "desktop", "Claude desktop"],
    ["claude-vscode", "ide", "IDE · VS Code"],
    ["claude-jetbrains", "ide", "IDE · JetBrains"],
    ["sdk-ts", "sdk", "Agent SDK app"],
    ["sdk-py", "sdk", "Agent SDK app"],
    ["sdk-cli", "headless", "Headless (claude -p)"],
  ])("%s is %s: %s", (entrypoint, kind, label) => {
    expect(originOf(session(entrypoint))).toEqual({ kind, label })
  })

  it("shows an entrypoint it doesn't know as it is, rather than guessing", () => {
    expect(originOf(session("t3code"))).toEqual({ kind: "other", label: "t3code" })
  })

  it("names the terminal app after Terminal when TERM_PROGRAM said which", () => {
    expect(originOf(session("cli", { terminal: "WezTerm" }))).toEqual({ kind: "terminal", label: "Terminal · WezTerm" })
    expect(originOf(session("cli", { terminal: "iTerm.app" }))?.label).toBe("Terminal · iTerm")
    expect(originOf(session("cli", { terminal: "vscode" }))?.label).toBe("Terminal · VS Code")
  })

  it("is a terminal for a session with no entrypoint but a terminal app, and unknown (null) with neither", () => {
    expect(originOf(session(null, { terminal: "ghostty" }))).toEqual({ kind: "terminal", label: "Terminal · Ghostty" })
    expect(originOf(session(null))).toBeNull()
    expect(originOf(session("  "))).toBeNull()
  })
})

describe("originText", () => {
  it("says where it runs in one line", () => {
    expect(originText(session("cli", { terminal: "WezTerm" }))).toBe("Terminal · WezTerm")
    expect(originText(session("claude-desktop"))).toBe("Claude desktop")
    expect(originText(session(null))).toBeNull()
  })
})
