// Where an agent session runs (CEL-137), as a small chip: Terminal (· WezTerm), Claude desktop, IDE,
// Agent SDK app. The words are @cello/domain/origin's, the same as `cello agents`.
import type { AgentSession } from "@cello/contract/entities"
import { type OriginKind, originOf } from "@cello/domain/origin"
import { BlocksIcon, CodeIcon, type LucideIcon, MonitorIcon, SquareTerminalIcon, TerminalIcon } from "lucide-react"
import { Chip } from "../components/ui/Chip.tsx"

const ICONS: Record<OriginKind, LucideIcon> = {
  terminal: TerminalIcon,
  desktop: MonitorIcon,
  ide: CodeIcon,
  sdk: BlocksIcon,
  headless: SquareTerminalIcon,
  other: SquareTerminalIcon,
}

export function OriginBadge({ session }: { session: AgentSession }) {
  const origin = originOf(session)
  if (origin === null) return null
  const Icon = ICONS[origin.kind]
  return (
    <span className="inline-flex min-w-0 shrink-0" data-origin={origin.kind} title={origin.label}>
      <Chip size="sm" icon={<Icon aria-hidden className="size-3 shrink-0" />}>
        {origin.label}
      </Chip>
    </span>
  )
}
