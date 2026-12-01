import { projectsOf, byPosition } from "@cello/client/sync/selectors"
import { WorkspaceMark } from "./WorkspaceMark.tsx"
import { useAtomSet } from "@effect/atom-react"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  ChevronDownIcon,
  CloudOffIcon,
  MoonIcon,
  PanelLeftCloseIcon,
  PanelLeftDashedIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
} from "lucide-react"
import { useShortcutHint } from "@ui-sdk/react/shortcuts"
import { createContext, useState, type ReactElement } from "react"
import { ChatMark } from "../chat/ChatMark.tsx"
import { CHAT_SHORTCUT } from "../chat/panelState.ts"
import { Button } from "../components/ui/Button.tsx"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../components/ui/Menu.tsx"
import { ProjectDot } from "../components/ui/ProjectDot.tsx"
import { ResizeHandle } from "../components/ui/ResizeHandle.tsx"
import { createTooltipController, Tooltip, TooltipContent, TooltipShortcut, TooltipTrigger } from "../components/ui/Tooltip.tsx"
import { workspaceIdAtom } from "../lib/cello.ts"
import { useBoard, useWorkspaceId } from "../lib/hooks.ts"
import { widthLimits } from "../lib/resize.ts"
import { toggleTheme, useDark } from "../lib/theme.ts"
import { COMMAND_BAR_SHORTCUT } from "../search/layout.ts"
import { UpdateFooter } from "../updates/UpdateFooter.tsx"
import { BuildFooter } from "./BuildFooter.tsx"
import { ConnectionStatus, useConnectionText } from "./ConnectionStatus.tsx"
import { SIDEBAR_SHORTCUT, SIDEBAR_WIDTH, type SidebarMode } from "./sidebarState.ts"

/** The sidebar's mode as shown, for the pieces outside it (the breadcrumb makes room for "Show sidebar"). Null outside the app shell. */
export const SidebarContext = createContext<SidebarMode | null>(null)

/** A sidebar row, and one that also marks the page it opens as the current one. */
const rowBase =
  "flex h-7 items-center gap-2 rounded-md px-2 text-[13px] font-medium text-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
const row = `${rowBase} data-[status=active]:bg-selected`
/** What the rail's one tooltip says for the item under the pointer (or focused). */
interface RailHint {
  readonly label: string
  readonly shortcut?: string | undefined
}
type RailTips = ReturnType<typeof createTooltipController<RailHint>>

/** A rail item: an icon the size of an icon button, with its tooltip on the right. */
const railItemBase =
  "relative flex size-7 shrink-0 items-center justify-center rounded-md text-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring"
const railItem = `${railItemBase} data-[status=active]:bg-selected data-[status=active]:text-ink`

/**
 * The left sidebar, expanded (resizable by its right edge) or as a rail of icons with tooltips. Hidden,
 * it isn't rendered; the app shell shows a button to bring it back (`ShowSidebarButton`), and ⌘B works.
 */
export function Sidebar({
  mode,
  width,
  onResize,
  onMode,
  onNewProject,
  onSearch,
  chatOpen = false,
  chatActive = false,
  chatWaiting = false,
  onChat,
}: {
  mode: "expanded" | "rail"
  width: number
  onResize: (width: number, persist: boolean) => void
  onMode: (mode: SidebarMode) => void
  onNewProject: () => void
  /** Opens the ⌘K bar (CEL-43). */
  onSearch: () => void
  /** Whether the docked chat panel is open (desktop only, CEL-153). */
  chatOpen?: boolean
  /** Whether the current route is Chat home or a centered chat thread (CEL-153). */
  chatActive?: boolean
  /** Whether a chat approval card is waiting for the user (CEL-153). */
  chatWaiting?: boolean
  /** Opens Chat home or closes the docked panel; absent in a plain browser, where the Chat row isn't rendered. */
  onChat?: (() => void) | undefined
}) {
  const board = useBoard()
  const workspaceId = useWorkspaceId()
  // Follows the theme wherever it's switched (here, or from ⌘K).
  const dark = useDark()
  const searchHint = useShortcutHint(COMMAND_BAR_SHORTCUT)
  const chatHint = useShortcutHint(CHAT_SHORTCUT)
  // The rail's items share one tooltip: only one shows at a time, and a click closes it (a link's
  // click is the router's, so the tooltip wouldn't close by itself).
  const [tips] = useState(() => createTooltipController<RailHint>())
  const shortcutHint = useShortcutHint(SIDEBAR_SHORTCUT)
  const offline = useConnectionText()
  const setWorkspace = useAtomSet(workspaceIdAtom)
  const navigate = useNavigate()

  const workspaces = board ? byPosition(Object.values(board.workspaces).filter((w) => w.archivedAt === null)) : []
  const workspace = workspaceId && board ? board.workspaces[workspaceId] : undefined
  const projects = board && workspaceId ? projectsOf(board, workspaceId) : []
  const switchTo = (id: string | number) => {
    setWorkspace(String(id))
    void navigate({ to: "/" })
  }
  const workspaceItems = workspaces.map((w) => (
    <MenuItem key={w.id} value={w.id}>
      <WorkspaceMark name={w.name} />
      {w.name}
    </MenuItem>
  ))
  const theme = (
    <Button variant="ghost" size="iconMd" aria-label={dark ? "Use light theme" : "Use dark theme"} onClick={() => toggleTheme()}>
      {dark ? <SunIcon className="size-3.5" /> : <MoonIcon className="size-3.5" />}
    </Button>
  )
  if (mode === "rail") {
    return (
      <aside
        aria-label="Sidebar"
        data-sidebar="rail"
        onClickCapture={() => tips.close()}
        className="flex min-h-0 w-12 shrink-0 flex-col items-center gap-3 py-3"
      >
        <Tooltip controller={tips}>
          <TooltipContent>
            {(state) => {
              const hint = state.payload as RailHint | undefined
              return (
                <>
                  {hint?.label}
                  {hint?.shortcut ? <TooltipShortcut shortcut={hint.shortcut} /> : null}
                </>
              )
            }}
          </TooltipContent>
        </Tooltip>
        <RailTip tips={tips} label="Expand sidebar" shortcut={SIDEBAR_SHORTCUT}>
          <Button variant="ghost" size="iconMd" aria-label="Expand sidebar" aria-keyshortcuts={shortcutHint.ariaKeyshortcuts} onClick={() => onMode("expanded")}>
            <PanelLeftOpenIcon className="size-4" />
          </Button>
        </RailTip>
        {workspaces.length >= 2 ? (
          <Menu onAction={switchTo}>
            <MenuTrigger variant="rail" aria-label="Switch workspace" title={workspace?.name}>
              <WorkspaceMark name={workspace?.name} />
            </MenuTrigger>
            <MenuContent>{workspaceItems}</MenuContent>
          </Menu>
        ) : (
          <span className="flex size-7 items-center justify-center" title={workspace?.name ?? "Cello"}>
            <WorkspaceMark name={workspace?.name} />
          </span>
        )}

        <nav aria-label="Search" className="flex flex-col items-center gap-1">
          <RailTip tips={tips} label="Search" shortcut={COMMAND_BAR_SHORTCUT}>
            <button type="button" onClick={onSearch} className={railItemBase} aria-keyshortcuts={searchHint.ariaKeyshortcuts}>
              <SearchIcon aria-hidden className="size-4" />
              <span className="sr-only">Search</span>
            </button>
          </RailTip>
          {onChat ? (
            <RailTip tips={tips} label={chatWaiting ? "Cello chat · Waiting for you" : "Cello chat"} shortcut={CHAT_SHORTCUT}>
              <button
                type="button"
                onClick={onChat}
                aria-pressed={chatOpen}
                aria-current={chatActive ? "page" : undefined}
                aria-keyshortcuts={chatHint.ariaKeyshortcuts}
                data-chat-toggle=""
                data-status={chatActive ? "active" : undefined}
                className={`${railItem} aria-pressed:bg-selected aria-pressed:text-ink`}
              >
                <ChatMark size={16} />
                {chatWaiting ? (
                  <span
                    data-chat-waiting-badge=""
                    aria-label="Waiting for you"
                    className="absolute top-0.5 right-0.5 size-2 rounded-full bg-accent ring-2 ring-canvas"
                  />
                ) : null}
                <span className="sr-only">Chat</span>
              </button>
            </RailTip>
          ) : null}
        </nav>

        <nav aria-label="Projects" className="flex min-h-0 flex-col items-center gap-1 overflow-y-auto py-0.5">
          {projects.map((p) => (
            <RailTip key={p.id} tips={tips} label={p.name}>
              <Link to="/$projectKey" params={{ projectKey: p.key }} activeOptions={{ exact: false }} aria-label={p.name} className={railItem} data-project-key={p.key}>
                <span aria-hidden className="flex size-5 items-center justify-center rounded-md text-[11px] font-semibold text-white" style={{ background: p.color }}>
                  {p.name.slice(0, 1).toUpperCase()}
                </span>
              </Link>
            </RailTip>
          ))}
          <RailTip tips={tips} label="New project">
            <Button variant="ghost" size="iconMd" aria-label="New project" onClick={onNewProject} disabled={!workspaceId}>
              <PlusIcon className="size-3.5" />
            </Button>
          </RailTip>
        </nav>

        <div className="mt-auto flex flex-col items-center gap-1">
          {offline ? (
            <RailTip tips={tips} label={offline}>
              <span role="status" tabIndex={0} className={railItem}>
                <CloudOffIcon aria-hidden className="size-4" />
                <span className="sr-only">{offline}</span>
              </span>
            </RailTip>
          ) : null}
          <RailTip tips={tips} label="Settings">
            <Link to="/settings" aria-label="Settings" className={railItem}>
              <SettingsIcon className="size-3.5" />
            </Link>
          </RailTip>
          <RailTip tips={tips} label={dark ? "Use light theme" : "Use dark theme"}>
            {theme}
          </RailTip>
          <RailTip tips={tips} label="Hide sidebar">
            <Button variant="ghost" size="iconMd" aria-label="Hide sidebar" onClick={() => onMode("hidden")}>
              <PanelLeftDashedIcon className="size-4" />
            </Button>
          </RailTip>
        </div>
      </aside>
    )
  }

  return (
    <aside
      aria-label="Sidebar"
      data-sidebar="expanded"
      style={{ width, ...widthLimits(SIDEBAR_WIDTH) }}
      className="relative flex min-h-0 shrink-0 flex-col gap-4 px-3 py-3"
    >
      <ResizeHandle edge="right" label="Resize sidebar" rule={SIDEBAR_WIDTH} width={width} onResize={onResize} />
      <div className="flex h-8 items-center gap-1">
        <div className="flex min-w-0 flex-1">
          {workspaces.length >= 2 ? (
            <Menu onAction={switchTo}>
              <MenuTrigger variant="row" aria-label="Switch workspace">
                <WorkspaceMark name={workspace?.name} />
                <span className="truncate">{workspace?.name}</span>
                <ChevronDownIcon className="size-3.5 text-muted" />
              </MenuTrigger>
              <MenuContent>{workspaceItems}</MenuContent>
            </Menu>
          ) : (
            <div className="flex h-7 min-w-0 items-center gap-2 px-2 text-[13px] font-semibold">
              <WorkspaceMark name={workspace?.name} />
              <span className="truncate">{workspace?.name ?? "Cello"}</span>
            </div>
          )}
        </div>
        <Tooltip shortcut={SIDEBAR_SHORTCUT}>
          <TooltipTrigger render={<Button variant="ghost" size="iconMd" aria-label="Collapse sidebar" onClick={() => onMode("rail")} />}>
            <PanelLeftCloseIcon className="size-4" />
          </TooltipTrigger>
          <TooltipContent side="bottom">
            Collapse sidebar
            <TooltipShortcut />
          </TooltipContent>
        </Tooltip>
      </div>

      <nav aria-label="Search" className="flex flex-col gap-0.5">
        <button type="button" onClick={onSearch} className={`${rowBase} text-muted`} aria-keyshortcuts={searchHint.ariaKeyshortcuts}>
          <SearchIcon aria-hidden className="size-3.5" />
          Search
          <kbd className="ml-auto font-sans text-[11px] font-normal text-faint">{searchHint.text}</kbd>
        </button>
        {onChat ? (
          <button
            type="button"
            onClick={onChat}
            aria-pressed={chatOpen}
            aria-current={chatActive ? "page" : undefined}
            aria-keyshortcuts={chatHint.ariaKeyshortcuts}
            data-chat-toggle=""
            data-status={chatActive ? "active" : undefined}
            className={`${row} aria-pressed:bg-selected`}
          >
            <ChatMark size={14} />
            Chat
            {chatWaiting ? (
              <span
                data-chat-waiting-badge=""
                aria-label="Waiting for you"
                className="ml-auto grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent/14 px-1.5 text-[11px] font-semibold text-accent tabular-nums"
              >
                1
              </span>
            ) : (
              <kbd className="ml-auto font-sans text-[11px] font-normal text-faint">{chatHint.text}</kbd>
            )}
          </button>
        ) : null}
      </nav>

      {/* A long project list scrolls here; Settings stays at the bottom. */}
      <nav aria-label="Projects" className="-mx-3 flex min-h-0 flex-col gap-0.5 overflow-y-auto px-3">
        <div className="flex h-7 shrink-0 items-center justify-between px-2 text-xs font-medium text-muted">
          Projects
          <Button variant="ghost" size="icon" aria-label="New project" onClick={onNewProject} disabled={!workspaceId}>
            <PlusIcon className="size-3.5" />
          </Button>
        </div>
        {projects.map((p) => (
          <Link key={p.id} to="/$projectKey" params={{ projectKey: p.key }} className={`${row} shrink-0`} activeOptions={{ exact: false }} data-project-key={p.key}>
            <ProjectDot color={p.color} />
            <span className="truncate" data-project-name>{p.name}</span>
          </Link>
        ))}
        <button
          type="button"
          onClick={onNewProject}
          disabled={!workspaceId}
          className="flex h-7 shrink-0 items-center gap-2 rounded-md px-2 text-[13px] text-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <PlusIcon className="size-3.5" />
          New project
        </button>
      </nav>

      {/* The running build sits just above Settings, which stays at the very bottom. */}
      <div className="mt-auto flex flex-col gap-1">
        <UpdateFooter />
        <BuildFooter />
        <div className="flex items-center gap-1">
          <Link
            to="/settings"
            className="flex h-7 flex-1 items-center gap-2 rounded-md px-2 text-[13px] text-muted outline-none hover:bg-hover hover:text-ink data-[status=active]:bg-selected data-[status=active]:text-ink"
          >
            <SettingsIcon className="size-3.5" />
            Settings
          </Link>
          {theme}
        </div>
      </div>
      <ConnectionStatus look="row" />
    </aside>
  )
}

/** A rail item, named by the rail's shared tooltip (with `shortcut`'s keys, when it has one). */
function RailTip({ tips, label, shortcut, children }: { tips: RailTips; label: string; shortcut?: string; children: ReactElement<Record<string, unknown>> }) {
  return <TooltipTrigger controller={tips} payload={{ label, shortcut } satisfies RailHint} render={children} />
}

/**
 * Brings the hidden sidebar back. The app shell shows it at the top left of the main panel on every
 * page while the sidebar is hidden; the breadcrumb leaves room for it.
 */
export function ShowSidebarButton({ onShow }: { onShow: () => void }) {
  return (
    <span className="absolute top-2 left-2 z-30 flex">
      <Tooltip shortcut={SIDEBAR_SHORTCUT}>
        <TooltipTrigger render={<Button variant="ghost" size="iconMd" aria-label="Show sidebar" onClick={onShow} />}>
          <PanelLeftOpenIcon className="size-4" />
        </TooltipTrigger>
        <TooltipContent side="bottom">
          Show sidebar
          <TooltipShortcut />
        </TooltipContent>
      </Tooltip>
    </span>
  )
}

