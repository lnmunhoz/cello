// The environment becomes the source header (CEL-232): one name per tool, nothing per conversation.
import { SOURCE_HEADER } from "@cello/contract/rpcs"
import { describe, expect, it } from "vitest"
import { identityHeaders } from "./identity.ts"

describe("identityHeaders", () => {
  it("sends the tool that ran the CLI as the source", () => {
    expect(identityHeaders({ CLAUDE_CODE_SESSION_ID: "2fd0505c", CLAUDE_CODE_ENTRYPOINT: "cli", TERM_PROGRAM: "WezTerm" })).toEqual({ [SOURCE_HEADER]: "Claude Code · Terminal · WezTerm" })
    expect(identityHeaders({ T3CODE_THREAD_ID: "t1", CLAUDECODE: "1" })).toEqual({ [SOURCE_HEADER]: "Claude Code · T3 Code" })
    expect(identityHeaders({ HOME: "/Users/me" })).toEqual({ [SOURCE_HEADER]: "CLI" })
  })

  it("two conversations of one tool send the same source", () => {
    expect(identityHeaders({ CLAUDE_CODE_SESSION_ID: "a", T3CODE_THREAD_ID: "t1" })).toEqual(identityHeaders({ CLAUDE_CODE_SESSION_ID: "b", T3CODE_THREAD_ID: "t2" }))
  })
})
