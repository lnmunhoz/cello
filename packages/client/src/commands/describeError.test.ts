import { HumanOnly, Invalid, KeyTaken, NotFound, SnapshotRequired, TooLarge, VersionConflict } from "@cello/contract/errors"
import { describe, expect, it } from "vitest"
import * as Cause from "effect/Cause"
import { describeCause, describeError, describeFailure } from "./describeError.ts"

describe("describeError", () => {
  it("names who changed a task since you opened it", () => {
    const error = new VersionConflict({ entity: "task", id: "t1", currentVersion: 4, changedBy: "Claude" })
    expect(describeError(error)).toBe("Changed by Claude since you opened it")
    expect(describeError(error, { subject: "THAI-12" })).toBe("THAI-12 was changed by Claude since you opened it")
  })

  it("explains the other API errors", () => {
    expect(describeError(new KeyTaken({ key: "THAI", projectName: "ThaiLookup" }))).toBe("THAI is used by ThaiLookup")
    expect(describeError(new NotFound({ entity: "task", id: "t1" }))).toBe("That task no longer exists")
    expect(describeError(new Invalid({ field: "title", reason: "Title can't be empty" }))).toBe("Title can't be empty")
    expect(describeError(new HumanOnly({ action: "upload a draft", human: "Lucas" }))).toBe("Only Lucas can upload a draft")
    expect(describeError(new TooLarge({ reason: "big.mp4 is over 50 MB" }))).toBe("big.mp4 is over 50 MB")
    expect(describeError(new SnapshotRequired({ latestSeq: 9 }))).toBe("The board missed some changes and is catching up")
  })
})

describe("describeFailure", () => {
  it("explains a command's error it's handed as an unknown", () => {
    expect(describeFailure(new TooLarge({ reason: "big.mp4 is over 50 MB" }))).toBe("big.mp4 is over 50 MB")
    expect(describeFailure(new VersionConflict({ entity: "task", id: "t1", currentVersion: 4, changedBy: "Claude" }), { subject: "THAI-12" }))
      .toBe("THAI-12 was changed by Claude since you opened it")
  })

  it("reports a lost connection and anything else plainly", () => {
    expect(describeFailure({ _tag: "RpcClientError", message: "socket" })).toBe("Can't reach the Cello server")
    expect(describeFailure(new Error("boom"))).toBe("Something went wrong: boom")
    expect(describeFailure({ _tag: "SomethingNew" })).toBe("Something went wrong: [object Object]")
  })
})

describe("describeCause", () => {
  it("explains a failed command's own error, and a defect plainly", () => {
    expect(describeCause(Cause.fail(new KeyTaken({ key: "THAI", projectName: "ThaiLookup" })))).toBe("THAI is used by ThaiLookup")
    expect(describeCause(Cause.die(new Error("boom")))).toBe("Something went wrong: boom")
  })
})
