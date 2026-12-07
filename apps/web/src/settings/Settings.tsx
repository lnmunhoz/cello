import { buildLine } from "@cello/release/build"
import { Button, Input, SegmentedControl, SegmentedControlItem, Switch } from "@cello/ui"
import { useAtomSet } from "@effect/atom-react"
import { Link } from "@tanstack/react-router"
import { LayoutListIcon, PanelRightIcon } from "lucide-react"
import { useState } from "react"
import { Breadcrumb } from "../app/Breadcrumb.tsx"
import { Centered } from "../app/Home.tsx"
import { runningBuild, useServerBuild } from "../lib/build.ts"
import { commands } from "../lib/cello.ts"
import { useBoard, useWorkspaceId } from "../lib/hooks.ts"
import { writeStored } from "../lib/storage.ts"
import { useNow } from "../lib/useNow.ts"
import { BAR_LAYOUT_KEY, LAYOUT_NAMES, useBarLayout } from "../search/layout.ts"
import { useUpdateState } from "../updates/updates.ts"
import { BoardSettings, useDesktopBoard } from "./BoardSettings.tsx"
import { setChatFloating, useChatFloating } from "../chat/panelState.ts"
import { ChatSettings, useDesktopChat } from "./ChatSettings.tsx"
import { Section, SettingsColumn } from "./Section.tsx"
import { UpdateSettings } from "./UpdateSettings.tsx"

/** The settings that aren't a project's: its own are on the project's Settings tab (ProjectSettings). */
export function Settings() {
  const board = useBoard()
  const workspaceId = useWorkspaceId()
  // Cello.app's updates (CEL-140) and its board (CEL-149); null in a browser.
  const updates = useUpdateState()
  const desktopBoard = useDesktopBoard()
  // Cello chat (CEL-153), desktop only.
  const chat = useDesktopChat()
  if (!board || !workspaceId) return <Centered>Loading…</Centered>
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Breadcrumb crumbs={[{ label: board.workspaces[workspaceId]?.name ?? "Workspace" }, { label: "Settings" }]} />
      <SettingsColumn>
        {/* First: which board this is. A switch lands here, on the board it switched to. */}
        {desktopBoard ? (
          <Section
            title="Board"
            description={desktopBoard.remote ? "The board this app opens." : "The data folder and port this app's server uses. Kept in the app, not in the board."}
          >
            <BoardSettings key={`${desktopBoard.dataDir}:${desktopBoard.port}`} state={desktopBoard} />
          </Section>
        ) : null}
        {chat ? (
          <Section title="Chat" description="Cello chat on this Mac. Kept in the app, not in the board.">
            <ChatSettings state={chat} />
          </Section>
        ) : null}
        <Section title="Columns" description="Columns are edited on the board: use a column's ⋯ menu.">
          {null}
        </Section>
        <Section title="Workspaces" description="A second workspace adds a switcher at the top of the sidebar.">
          <NewWorkspace />
        </Section>
        <Section title="Search" description="How the ⌘K bar shows results on this device. Peek previews the highlighted result beside the list; in a narrow window it shows as Palette.">
          <SearchLayout />
        </Section>
        {updates ? (
          <Section title="Updates" description="How the Cello app finds new versions on GitHub, and which ones it offers.">
            <UpdateSettings state={updates} />
          </Section>
        ) : null}
        <Section title="Builds" description="Which build of Cello is running, and every build before it with what changed.">
          <RunningBuild />
        </Section>
        {chat ? (
          <Section title="Labs" description="Experiments. They may change or go away. Kept on this device.">
            <Labs />
          </Section>
        ) : null}
      </SettingsColumn>
    </div>
  )
}

/** The ⌘K bar's layout (CEL-43), the same choice as the bar's footer. */
function SearchLayout() {
  const layout = useBarLayout()
  return (
    <div className="flex items-center gap-3">
      <SegmentedControl aria-label="Search layout" value={layout} onValueChange={(value) => value && writeStored(BAR_LAYOUT_KEY, String(value))}>
        {(["peek", "palette"] as const).map((l) => (
          <SegmentedControlItem key={l} value={l}>
            {l === "peek" ? <PanelRightIcon aria-hidden className="size-3.5" /> : <LayoutListIcon aria-hidden className="size-3.5" />}
            {LAYOUT_NAMES[l]}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <span className="text-[13px] text-muted">{layout === "peek" ? "The results, and a preview of the highlighted one." : "Centred, one line per result."}</span>
    </div>
  )
}

/** Experiments you turn on here (CEL-252). Each is off until you turn it on, and off leaves Cello as it was. */
function Labs() {
  const floating = useChatFloating()
  return (
    <ul className="divide-y divide-line rounded-lg border border-line" data-labs>
      <li className="px-3 py-2.5">
        <label className="flex items-center justify-between gap-3 text-[13px]">
          <span className="font-medium">Floating chat</span>
          <Switch checked={floating} onCheckedChange={setChatFloating} />
        </label>
        <p className="mt-1 text-[13px] text-muted">
          On a board page the chat floats over the board instead of taking a column: a bar at the bottom that opens into a thread. ⌘E still opens it.
        </p>
      </li>
    </ul>
  )
}

function RunningBuild() {
  const build = useServerBuild()
  const now = useNow()
  return (
    <div className="flex items-center gap-3 rounded-lg border border-line px-3 py-2.5 text-[13px]">
      <span className="min-w-0 flex-1 truncate text-muted tabular-nums">
        {build ? buildLine(runningBuild(build), now) : "Asking the server…"}
      </span>
      <Link to="/builds" className="shrink-0 font-medium text-ink hover:underline">
        See all builds →
      </Link>
    </div>
  )
}

function NewWorkspace() {
  const create = useAtomSet(commands.createWorkspace)
  const [name, setName] = useState("")
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim() === "") return
        create({ name: name.trim() })
        setName("")
      }}
    >
      <div className="flex-1">
        <Input aria-label="New workspace name" placeholder="New workspace" value={name} onChange={(e) => setName(e.currentTarget.value)} />
      </div>
      <Button type="submit">Create workspace</Button>
    </form>
  )
}
