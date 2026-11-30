// Who is calling, from the environment, as the RPC header the server's caller middleware reads (CEL-232):
// the tool that ran the CLI ("Claude Code · T3 Code", "Codex", "CLI"), never a conversation.
import { sourceOf } from "@cello/domain/origin"
import { SOURCE_HEADER } from "@cello/contract/rpcs"

export type Env = Readonly<Record<string, string | undefined>>

/** `x-cello-source`: where this run came from, by the variables its tool sets (@cello/domain/origin). */
export const identityHeaders = (env: Env): Record<string, string> => ({ [SOURCE_HEADER]: sourceOf(env) })
