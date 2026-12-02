// The environment for the user's `claude` (CEL-153, docs/internals/chat-agent.md). The SDK's `env` replaces the
// child's environment, so it gets this process's minus anything that would make it a nested session, bill an API
// key, carry Cello's own settings and tokens, or dump the SDK's traffic, plus the `env` of the user's own
// settings.json (signInSettings), which `settingSources: []` skips. Those carry tokens, so they go here and never
// in `settings`: the SDK passes `settings` to claude as a command-line argument, which any process can read with `ps`.
import { envWithout } from "@cello/host/endpoint"

type Env = Readonly<Record<string, string | undefined>>

/** Debug switches that make claude or the SDK log what they send. */
const DEBUG = ["DEBUG", "DEBUG_CLAUDE_AGENT_SDK"]

/** Cello's own settings and tokens (the remote board's, the server's, chat's), and the debug switches. */
const notClaudes = (name: string) => name.startsWith("CELLO_") || DEBUG.includes(name)

const stripped = (name: string) => name.startsWith("ANTHROPIC_") || (name.startsWith("CLAUDE") && name !== "CLAUDE_CONFIG_DIR") || notClaudes(name)

/**
 * `env` without ANTHROPIC_*, CLAUDE* (but CLAUDE_CONFIG_DIR, where its login lives), CELLO_* and DEBUG, then
 * `signIn` (the user's settings.json `env`) over it, minus CELLO_* and DEBUG: its ANTHROPIC_* are why it's there.
 */
export const claudeEnv = (
  env: Env,
  options: { readonly PATH: string; readonly version: string; readonly signIn?: Readonly<Record<string, string>> | undefined },
): Record<string, string> => ({
  ...envWithout(env, stripped),
  ...envWithout(options.signIn ?? {}, notClaudes),
  PATH: options.PATH,
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_AGENT_SDK_CLIENT_APP: `cello/${options.version}`,
})
