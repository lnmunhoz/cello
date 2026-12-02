import { ChatEffort, ChatModel } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import { CHAT_EFFORTS, CHAT_MODELS, modelLabel } from "./model.ts"

describe("the model picker", () => {
  it("names each model and effort chat knows, in the domain's order", () => {
    expect(CHAT_MODELS.map((m) => m.model)).toEqual(ChatModel.literals)
    expect(CHAT_EFFORTS.map((e) => e.effort)).toEqual(ChatEffort.literals)
  })

  it("reads as model · effort", () => {
    expect(modelLabel("sonnet", "low")).toBe("Sonnet · Low")
    expect(modelLabel("opus", "xhigh")).toBe("Opus · Extra high")
  })
})
