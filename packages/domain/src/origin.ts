// Where a change came from (CEL-232): the tool that ran the `cello` CLI, read from the environment the CLI
// inherits from it. The CLI sends it as `x-cello-source`; the server keeps one actor per source, so its
// name is what comments, history lines and the board's cursors say. Nothing per conversation: two Claude
// Code threads in T3 Code are the same source.
//
// - T3 Code sets T3CODE_THREAD_ID in every thread's shell (Claude, Codex and the rest): "<tool> · T3 Code".
// - Claude Code sets CLAUDECODE, CLAUDE_CODE_ENTRYPOINT and CLAUDE_CODE_SESSION_ID: "Claude Code", plus
//   where it runs (its entrypoint, else TERM_PROGRAM): "Claude Code · Terminal · WezTerm".
// - Codex sets CODEX_THREAD_ID, and CODEX_SANDBOX when sandboxed: "Codex".
// - Anything else (a terminal, a script): "CLI".
export type Env = Readonly<Record<string, string | undefined>>

/** TERM_PROGRAM values with a better-known name; anything else reads as it is. */
const TERMINALS: ReadonlyMap<string, string> = new Map([
  ["iTerm.app", "iTerm"],
  ["Apple_Terminal", "macOS Terminal"],
  ["vscode", "VS Code"],
  ["ghostty", "Ghostty"],
  ["WarpTerminal", "Warp"],
  ["zed", "Zed"],
])

/** "WezTerm", "iTerm", "VS Code": a terminal app from its TERM_PROGRAM. */
export const terminalName = (value: string): string => (TERMINALS.get(value) ?? value)

const IDES: ReadonlyArray<readonly [RegExp, string]> = [
  [/vscode/i, "VS Code"],
  [/jetbrains|intellij/i, "JetBrains"],
  [/cursor/i, "Cursor"],
]

const set = (env: Env, name: string): string | null => {
  const value = env[name]?.trim()
  return value ? value : null
}

/** Where Claude Code runs, from CLAUDE_CODE_ENTRYPOINT, else the terminal app; null when neither says. */
const claudeWhere = (env: Env): string | null => {
  const entry = set(env, "CLAUDE_CODE_ENTRYPOINT")
  const terminal = set(env, "TERM_PROGRAM")
  if (entry === null || entry === "cli") {
    if (entry === null && terminal === null) return null
    return terminal ? `Terminal · ${terminalName(terminal)}` : "Terminal"
  }
  if (entry === "claude-desktop") return "Claude desktop"
  if (entry === "sdk-ts" || entry === "sdk-py") return "Agent SDK app"
  if (entry === "sdk-cli") return "Headless (claude -p)"
  const ide = IDES.find(([pattern]) => pattern.test(entry))
  return ide ? `IDE · ${ide[1]}` : entry
}

const toolOf = (env: Env): "Claude Code" | "Codex" | null => {
  if (set(env, "CLAUDECODE") || set(env, "CLAUDE_CODE_ENTRYPOINT") || set(env, "CLAUDE_CODE_SESSION_ID")) return "Claude Code"
  if (set(env, "CODEX_THREAD_ID") || set(env, "CODEX_SANDBOX")) return "Codex"
  return null
}

/** Cello chat's source (CEL-153): the desktop app's board assistant, whatever terminal launched the app. */
export const CHAT_SOURCE = "Cello chat"

/** The source a CLI run reports: "Claude Code · T3 Code", "Claude Code · Terminal · WezTerm", "Codex", "CLI". */
export const sourceOf = (env: Env): string => {
  const tool = toolOf(env)
  if (set(env, "T3CODE_THREAD_ID")) return tool ? `${tool} · T3 Code` : "T3 Code"
  if (tool === "Claude Code") {
    const where = claudeWhere(env)
    return where ? `${tool} · ${where}` : tool
  }
  return tool ?? "CLI"
}

/** Longest source name kept: the labels above are short; anything longer is cut, never refused. */
const MAX_SOURCE = 80

/**
 * A source from a request header as the server keeps it: no control or invisible format characters (zero-width,
 * bidi marks, so two names that look alike are one actor; an emoji ZWJ sequence loses its joiner), trimmed, capped;
 * empty is none.
 */
export const cleanSource = (value: string | null | undefined): string | null => {
  const text = value?.replaceAll(HIDDEN, "").trim().slice(0, MAX_SOURCE).trim()
  return text ? text : null
}

/** What doesn't show, or changes how the text around it shows: controls, format marks (zero-width, bidi), line and paragraph separators. */
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/gu

/** HIDDEN, and every other code point that never shows: variation selectors, fillers, tags. */
const NEVER_SHOWN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/gu

/**
 * Text that must read as it is (CEL-241: an MCP call on its card and its row), with each character that doesn't show
 * written out as `\u{…}`, except those in `keep`. An emoji's presentation selector is written out too.
 */
export const showHidden = (text: string, keep = ""): string =>
  text.replaceAll(NEVER_SHOWN, (c) => (keep.includes(c) ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`))

/** MCP client names (`clientInfo.name`) with a better-known name; anything else reads as it is. */
const MCP_CLIENTS: ReadonlyMap<string, string> = new Map([["mcpproxy-go", "mcpproxy"]])

/** The source of a call to the board's /mcp (CEL-239): "via mcpproxy", by the name the client gave at initialize. */
export const mcpSourceOf = (clientName: string | undefined): string => {
  const name = cleanSource(clientName) ?? "MCP"
  return `via ${MCP_CLIENTS.get(name) ?? name}`.slice(0, MAX_SOURCE).trimEnd()
}
