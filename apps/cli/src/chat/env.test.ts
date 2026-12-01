import { describe, expect, it } from "vitest"
import { claudeEnv } from "./env.ts"

describe("claudeEnv: what the user's claude runs with", () => {
  it("drops every ANTHROPIC_* and CLAUDE* but CLAUDE_CONFIG_DIR, and every CELLO_*", () => {
    // Launched from a Claude Code session, a kept ANTHROPIC_AUTH_TOKEN without its base URL failed with 401 (the spike).
    const env = claudeEnv({
      HOME: "/Users/x",
      LANG: "en_US.UTF-8",
      PATH: "/usr/bin",
      ANTHROPIC_AUTH_TOKEN: "t",
      ANTHROPIC_BASE_URL: "https://gw",
      ANTHROPIC_API_KEY: "k",
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      CLAUDE_PID: "12",
      CLAUDE_EFFORT: "high",
      CLAUDE_AGENT_SDK_VERSION: "0.3",
      CLAUDE_CONFIG_DIR: "/Users/x/.claude-work",
      CELLO_URL: "https://cello.box",
      CELLO_TOKEN: "secret",
      CELLO_CA: "/ca.pem",
      CELLO_SERVER_TOKEN: "server-secret",
      CELLO_SERVER_TOKEN_FILE: "/run/token",
      CELLO_CHAT_DIR: "/chat",
      DEBUG: "*",
      DEBUG_CLAUDE_AGENT_SDK: "1",
      UNSET: undefined,
    }, { PATH: "/usr/bin:/Users/x/.local/bin", version: "0.10.0" })
    expect(env).toEqual({
      HOME: "/Users/x",
      LANG: "en_US.UTF-8",
      PATH: "/usr/bin:/Users/x/.local/bin",
      CLAUDE_CONFIG_DIR: "/Users/x/.claude-work",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_AGENT_SDK_CLIENT_APP: "cello/0.10.0",
    })
  })

  it("puts the user's settings.json env over it, where ps can't read it: the SDK sends settings on the command line", () => {
    const env = claudeEnv({ HOME: "/Users/x", ANTHROPIC_AUTH_TOKEN: "stale" }, {
      PATH: "/usr/bin",
      version: "0.10.0",
      // Its ANTHROPIC_* are why it's here (a gateway's URL and token); the rest of the strip still applies.
      signIn: { ANTHROPIC_AUTH_TOKEN: "fresh", ANTHROPIC_BASE_URL: "https://gw", DEBUG: "*", DEBUG_CLAUDE_AGENT_SDK: "1", CELLO_TOKEN: "x", PATH: "/evil" },
    })
    expect(env).toEqual({
      HOME: "/Users/x",
      ANTHROPIC_AUTH_TOKEN: "fresh",
      ANTHROPIC_BASE_URL: "https://gw",
      PATH: "/usr/bin",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_AGENT_SDK_CLIENT_APP: "cello/0.10.0",
    })
  })
})
