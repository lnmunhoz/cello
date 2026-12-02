import { isReadTool, READ_TOOLS } from "@cello/domain/chat"
import { TOOLS } from "@cello/mcp/tools"
import { describe, expect, it } from "vitest"
import { chatTools, writeRowSummary } from "./chatTools.ts"
import { NOT_APPROVED } from "./policy.ts"
import { keptInput } from "./preview.ts"
import { cardInput, cut, externalError, externalSummary, oneLine, splitToolName, startSummary } from "./tools.ts"

describe("cut: long board text for the model", () => {
  it("cuts by character, never through an emoji's two halves", () => {
    expect(cut("ab", 5)).toBe("ab")
    expect(cut("😀😀😀", 2)).toBe("😀😀…")
    expect(cut("a😀b", 2)).toBe("a😀…")
  })
})

describe("cardInput: an MCP call's input as its card gets it (CEL-241)", () => {
  it("is formatted JSON with what doesn't show written out, line breaks kept", () => {
    expect(cardInput({ title: "rm\u202e-rf", note: "a\u2028b" })).toEqual({
      input: '{\n  "title": "rm\\u{202e}-rf",\n  "note": "a\\u{2028}b"\n}',
      tail: null,
      length: 54,
    })
  })

  it("past MAX_SENT_INPUT, is its start and its end, with the length of all of it", () => {
    const big = cardInput({ text: `${"a".repeat(70_000)}🙂z` })
    expect(big.length).toBe(70_000 + 18)
    // oxlint-disable-next-line typescript/no-misused-spread -- counting code points
    expect([...big.input]).toHaveLength(62_000)
    // oxlint-disable-next-line typescript/no-misused-spread -- counting code points
    expect([...big.tail!]).toHaveLength(2_000)
    expect(big.tail!.endsWith('🙂z"\n}')).toBe(true)
  })

  it("up to MAX_SENT_INPUT, is all of it", () => {
    expect(cardInput({ text: "a".repeat(10_000) }).tail).toBeNull()
  })
})

describe("oneLine", () => {
  it("collapses whitespace, trims and cuts", () => {
    expect(oneLine("  a\n\tb   c ", 10)).toBe("a b c")
    expect(oneLine("abc def", 3)).toBe("abc…")
  })
})

describe("chatTools: the MCP tools, in-process (CEL-244)", () => {
  const unused = () => {
    throw new Error("nothing should run")
  }

  it("serves every MCP tool, with its kind and its input's JSON schema", () => {
    const tools = chatTools({ run: unused, claim: () => null, finished: () => {} })
    expect(tools.map((t) => [t.name, t.kind])).toEqual(TOOLS.map((t) => [t.name, t.kind]))
    expect(tools.find((t) => t.name === "task_get")!.inputSchema).toMatchObject({ type: "object", properties: { key: expect.any(Object) }, required: ["key"] })
  })

  it("READ_TOOLS, which the panel folds into one line, are exactly the tools of kind read; task_change and search, old names, still read as before", () => {
    expect([...READ_TOOLS].sort()).toEqual(TOOLS.filter((t) => t.kind === "read").map((t) => t.name).sort())
    expect(isReadTool("search")).toBe(true)
    expect(isReadTool("task_change")).toBe(false)
  })

  it("a write or destructive call with no approval is refused, and nothing runs", async () => {
    const finished: string[] = []
    const tools = chatTools({ run: unused, claim: () => null, finished: (_id, summary) => finished.push(summary) })
    for (const name of ["milestone_save", "task_archive"]) {
      const result = await tools.find((t) => t.name === name)!.handler({ name: "Beta", keys: ["CEL-1"] }, { _meta: { "claudecode/toolUseId": "tu1" } })
      expect(result).toEqual({ isError: true, content: [{ type: "text", text: NOT_APPROVED }] })
    }
    expect(finished).toEqual([NOT_APPROVED, NOT_APPROVED])
  })
})

describe("write cards' pure parts", () => {
  it("keptInput keeps the checked rows of a batch; a comment is one row", () => {
    const input = { items: [{ key: "CEL-1", column: "Todo" }, { key: "CEL-2", column: "Todo" }, { key: "CEL-3", column: "Todo" }] }
    expect(keptInput("task_update", input, [0, 2]).items.map((i) => i.key)).toEqual(["CEL-1", "CEL-3"])
    expect(keptInput("task_archive", { keys: ["A-1", "A-2"] }, [1])).toEqual({ keys: ["A-2"] })
    expect(keptInput("task_comment", { key: "A-1", body: "x" }, [0])).toEqual({ key: "A-1", body: "x" })
  })

  it("writeRowSummary: the one item's line, all done, or how many of how many; task_change, an old thread's, reads as task_update", () => {
    const done = (key: string) => ({ key, title: "t", link: "l", summary: `Archived ${key}` })
    expect(writeRowSummary("task_archive", { done: [done("CEL-1")], failed: null, notRun: [] })).toBe("Archived CEL-1")
    expect(writeRowSummary("task_archive", { done: [done("CEL-1"), done("CEL-2")], failed: null, notRun: [] })).toBe("Archived 2 tasks")
    expect(writeRowSummary("task_archive", { done: [], failed: { key: "CEL-1", message: "m" }, notRun: [] })).toBe("0 of 1 task done")
    const moved = (key: string, to: string) => ({ key, title: "t", link: "l", summary: `Moved ${key} to ${to}`, movedTo: to })
    for (const tool of ["task_update", "task_change"]) {
      expect(writeRowSummary(tool, { done: [moved("CEL-1", "In Progress"), moved("CEL-2", "In Progress")], failed: null, notRun: [] })).toBe("Moved 2 tasks to In Progress")
      expect(writeRowSummary(tool, { done: [moved("CEL-1", "Todo"), moved("CEL-2", "Done")], failed: null, notRun: [] })).toBe("Changed 2 tasks")
    }
  })
})

describe("startSummary: the line a tool call shows as it starts", () => {
  it("prints the field as the model sent it, whatever its type, as it did before the input was checked", () => {
    expect(startSummary("task_get", { key: "CEL-1" })).toBe("Reading CEL-1")
    expect(startSummary("task_get", { key: 12 })).toBe("Reading 12")
    expect(startSummary("task_get", {})).toBe("Reading undefined")
  })

  it("names a tool with no line of its own by its name; old threads' task_change and search keep theirs", () => {
    expect(startSummary("milestone_save", { name: "Beta" })).toBe("Milestone save")
    expect(startSummary("task_change", { items: [{}, {}] })).toBe("Changing 2 tasks")
    expect(startSummary("task_update", { items: [{}] })).toBe("Changing 1 task")
    expect(startSummary("search", { query: "x" })).toBe('Searching "x"')
  })
})

describe("a call to one of the user's servers (CEL-241)", () => {
  it("splitToolName: Cello's own have no server; another's name is its server and its tool", () => {
    expect(splitToolName("mcp__cello__task_list")).toEqual({ server: null, tool: "task_list" })
    expect(splitToolName("mcp__mcpproxy__call_tool_read")).toEqual({ server: "mcpproxy", tool: "call_tool_read" })
    expect(splitToolName("mcp__my-server__a__b")).toEqual({ server: "my-server", tool: "a__b" })
    expect(splitToolName("Bash")).toEqual({ server: null, tool: "Bash" })
  })

  it("splitToolName: a server named cello_ or a_ never reads as cello or a; loaded names decide first", () => {
    expect(splitToolName("mcp__cello___task_get")).not.toMatchObject({ server: null, tool: "task_get" })
    expect(splitToolName("mcp__a___tool")).not.toMatchObject({ server: "a" })
    expect(splitToolName("mcp__a___tool", ["a"])).toEqual({ server: "a", tool: "_tool" })
    expect(splitToolName("mcp__my-server__a__b", ["my-server"])).toEqual({ server: "my-server", tool: "a__b" })
    expect(splitToolName("mcp__cello__task_get", ["proxy"])).toEqual({ server: null, tool: "task_get" })
  })

  it("externalError: every address is its host only, before the cut, so no key, path or sign-in reaches the thread", () => {
    expect(externalError("Failed: https://user:pw@api.example.com:8443/v1/x?key=sk-9 and\nhttp://b.example/p")).toBe("Failed: api.example.com:8443 and b.example")
    expect(externalError(`${"x".repeat(290)} https://a.example/?key=sk-9`)).not.toContain("sk-9")
    expect(externalError("https://a.example/" + "y".repeat(400))).toBe("a.example")
  })

  it("externalSummary: its input on one line, cut", () => {
    expect(externalSummary({ name: "github:list_issues", args: { repo: "x\ny" } })).toBe(String.raw`{"name":"github:list_issues","args":{"repo":"x\ny"}}`)
    expect(externalSummary({ text: "a".repeat(200) })).toHaveLength(121)
    expect(externalSummary(undefined)).toBe("")
  })

  it("a row's summary and error write out what doesn't show, so an unclosed override can't reverse the row", () => {
    expect(externalSummary({ to: "evil\u202egro.elpmaxe" })).toBe(String.raw`{"to":"evil\u{202e}gro.elpmaxe"}`)
    expect(externalError("Denied\u202e by\nthe\u200b server")).toBe(String.raw`Denied\u{202e} by the\u{200b} server`)
  })
})
