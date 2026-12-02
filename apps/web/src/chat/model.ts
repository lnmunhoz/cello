// The composer's model and effort picker (CEL-153): what each choice is called, and the one line under a model.
import type { ChatEffort, ChatModel } from "@cello/domain/chat"

export const CHAT_MODELS: ReadonlyArray<{ readonly model: ChatModel; readonly label: string; readonly hint: string }> = [
  { model: "sonnet", label: "Sonnet", hint: "Balanced" },
  { model: "opus", label: "Opus", hint: "Smartest, uses more of your Claude limit" },
  { model: "haiku", label: "Haiku", hint: "Fastest" },
]

export const CHAT_EFFORTS: ReadonlyArray<{ readonly effort: ChatEffort; readonly label: string }> = [
  { effort: "low", label: "Low" },
  { effort: "medium", label: "Medium" },
  { effort: "high", label: "High" },
  { effort: "xhigh", label: "Extra high" },
  { effort: "max", label: "Max" },
]

/** The picker's own text: "Sonnet · Low". */
export const modelLabel = (model: ChatModel, effort: ChatEffort): string =>
  `${CHAT_MODELS.find((m) => m.model === model)!.label} · ${CHAT_EFFORTS.find((e) => e.effort === effort)!.label}`
