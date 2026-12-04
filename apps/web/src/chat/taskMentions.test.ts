import { describe, expect, it } from "vitest"
import { matchMentions, MAX_MENTIONS, mentionText, type MentionTask } from "./taskMentions.ts"

const task = (projectKey: string, number: number, title: string, extra: Partial<MentionTask> = {}): MentionTask => ({
  key: `${projectKey}-${number}`,
  number,
  title,
  projectKey,
  finished: false,
  updatedAt: number,
  ...extra,
})

const keys = (list: ReadonlyArray<MentionTask>) => list.map((t) => t.key)

describe("matchMentions", () => {
  const tasks = [
    task("CEL", 7, "Paste images in chat"),
    task("CEL", 70, "Release notes"),
    task("CEL", 17, "Search speed"),
    task("CEL", 712, "Old idea", { finished: true }),
    task("THAI", 7, "Dictionary search"),
    task("THAI", 75, "Audio for words"),
  ]

  it("finds tasks whose number starts with the digits: the exact number first, the composer's project first", () => {
    expect(keys(matchMentions(tasks, "7", "CEL"))).toEqual(["CEL-7", "THAI-7", "CEL-70", "THAI-75", "CEL-712"])
    expect(keys(matchMentions(tasks, "7", "THAI"))).toEqual(["THAI-7", "CEL-7", "THAI-75", "CEL-70", "CEL-712"])
  })

  it("finds keys that start with what's typed, then titles that hold it", () => {
    expect(keys(matchMentions(tasks, "thai-7", null))).toEqual(["THAI-7", "THAI-75"])
    expect(keys(matchMentions(tasks, "search", "CEL"))).toEqual(["CEL-17", "THAI-7"])
  })

  it("with nothing typed, lists the project's open tasks, most recently changed first, up to the limit", () => {
    expect(keys(matchMentions(tasks, "", "THAI"))).toEqual(["THAI-75", "THAI-7", "CEL-70", "CEL-17", "CEL-7", "CEL-712"])
    const many = Array.from({ length: 20 }, (_, i) => task("CEL", i + 1, `Task ${i + 1}`))
    expect(matchMentions(many, "", "CEL")).toHaveLength(MAX_MENTIONS)
  })

  it("matches nothing for text no task has", () => {
    expect(matchMentions(tasks, "zebra", null)).toEqual([])
  })
})

describe("mentionText", () => {
  it("puts the key and a space, no @", () => expect(mentionText("CEL-7")).toBe("CEL-7 "))
})
