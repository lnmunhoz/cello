// Cello chat's teardrop mark in its deterministic colour: colorFromSeed("Cello chat").
import { colorFromSeed } from "@cello/domain/color"
import { CHAT_SOURCE } from "@cello/domain/origin"
import { agentMarkSvg } from "../lib/agentMark.ts"

export const CHAT_COLOR = colorFromSeed(CHAT_SOURCE)

export function ChatMark({ size = 16 }: { readonly size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center"
      dangerouslySetInnerHTML={{ __html: agentMarkSvg({ width: size, body: CHAT_COLOR, eyes: "white" }) }}
    />
  )
}
