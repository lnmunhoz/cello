import { NoticeStack, Toaster, useShortcut } from "@cello/ui"
import { Outlet, useLocation, useMatch, useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router"
import { createContext, useEffect, useState } from "react"
import { hasDesktopChat, useChatWaiting } from "../chat/chatAtom.ts"
import { CHAT_SHORTCUT, setChatOpen, useChatFloating, useChatOpen } from "../chat/panelState.ts"
import { isEmbed } from "../lib/embed.ts"
import { useMediaQuery, useProjectKeys, useWorkspaceId } from "../lib/hooks.ts"
import { readStored, writeStored } from "../lib/storage.ts"
import { useElementWidth } from "../lib/useElementWidth.ts"
import { useStoredWidth } from "../lib/useStoredWidth.ts"
import { NewProjectDialog } from "../project/NewProjectDialog.tsx"
import { CommandBar } from "../search/CommandBar.tsx"
import { COMMAND_BAR_SHORTCUT } from "../search/layout.ts"
import { useTaskPlacement } from "../task/TaskPanel.tsx"
import { TASK_PANEL_WIDTH } from "../task/view.ts"
import { ImageModal } from "../viewer/ImageModal.tsx"
import { installPanelHistory } from "../viewer/panelBack.ts"
import { useViewerItem } from "../viewer/store.ts"
import { VIEWER_WIDTH } from "../viewer/viewer.ts"
import { usePanelBackShortcut, ViewerPanel } from "../viewer/ViewerPanel.tsx"
import { ConnectionStatus } from "./ConnectionStatus.tsx"
import { AppRestartBar } from "./AppRestartBar.tsx"
import { UpdateNotices } from "../updates/UpdateNotices.tsx"
import { ReloadBar } from "./ReloadBar.tsx"
import { ShowSidebarButton, Sidebar, SidebarContext } from "./Sidebar.tsx"
import {
  NARROW_WIDTH,
  needsSidebarRail,
  readSidebar,
  setSidebarMode,
  shownSidebar,
  SIDEBAR_KEY,
  SIDEBAR_SHORTCUT,
  SIDEBAR_WIDTH,
  SIDEBAR_WIDTH_KEY,
  toggleSidebar,
  writeSidebar,
  type SidebarState,
} from "./sidebarState.ts"

/**
 * The chat panel on a board page, for the project layout that places it beside the board (CEL-153). `slideIn`: it
 * was just opened by hand (⌘E, the sidebar's Chat), so it slides in from its side once; `onSlid` says it has.
 * `floating` (Settings → Labs, CEL-252): it floats over the board and takes no width, so `shown` means its thread is
 * open above the bar, and `available` says the bar shows at all.
 */
export interface ChatPanelSlot {
  readonly shown: boolean
  readonly floating: boolean
  readonly available: boolean
  readonly slideIn: boolean
  readonly onSlid: () => void
  readonly onOpen: () => void
  readonly onClose: () => void
}
export const ChatPanelContext = createContext<ChatPanelSlot>({
  shown: false,
  floating: false,
  available: false,
  slideIn: false,
  onSlid: () => {},
  onOpen: () => {},
  onClose: () => {},
})

/** A centered chat thread says when it shows the board docked beside it: only then does the sidebar fold to its rail. */
export const ChatDockedContext = createContext<(shown: boolean) => void>(() => {})

export function AppShell() {
  const workspaceId = useWorkspaceId()
  const navigate = useNavigate()
  const location = useLocation()
  const params = useParams({ strict: false })
  const [newProject, setNewProject] = useState(false)
  const [saved, setSaved] = useState(() => readSidebar(readStored(SIDEBAR_KEY)))
  const [width, resize] = useStoredWidth(SIDEBAR_WIDTH_KEY, SIDEBAR_WIDTH)
  const [shellRef, windowWidth] = useElementWidth()
  const viewerItem = useViewerItem()
  const routeHasTask = Boolean(params.projectKey && params.number && /^\d+$/.test(params.number))
  const taskPlacement = useTaskPlacement(routeHasTask)
  // Cello chat (CEL-153): desktop only. Docked panel on board pages, toggled with ⌘E; Chat home at /chat.
  const hasChat = hasDesktopChat()
  const chatWaiting = useChatWaiting()
  const projectMatch = useMatch({ from: "/$projectKey", shouldThrow: false })
  const routeProjectKey = projectMatch?.params.projectKey ?? null
  const isChatRoute = location.pathname === "/chat" || location.pathname.startsWith("/chat/")
  const [chatDocked, setChatDocked] = useState(false)
  const chatOpen = useChatOpen()
  const [slideIn, setSlideIn] = useState(false)
  const setChat = (next: boolean) => {
    setSlideIn(next)
    setChatOpen(next)
  }
  // Only on a project that's there: while the board loads, or for a key with no project, ProjectLayout shows no panel.
  // The keys, not the board: the shell re-renders when a project comes or goes, not on every change to a task.
  const projectKeys = useProjectKeys()
  const routeProjectThere = routeProjectKey !== null && (projectKeys?.split(" ").includes(routeProjectKey.toUpperCase()) ?? false)
  const chatAvailable = hasChat && routeProjectThere
  const showChat = chatAvailable && chatOpen
  // Floating (Labs, CEL-252), the chat covers the board instead of taking a column: nothing makes room for it.
  const chatFloating = useChatFloating()
  const chatTakesWidth = showChat && !chatFloating
  // Collapse an expanded sidebar to its icon rail when narrow, in a centered chat thread beside the board, or when
  // both the chat panel and another right panel (viewer or docked task) would squeeze the board under 360px.
  const narrow = useMediaQuery(`(max-width: ${NARROW_WIDTH - 1}px)`)
  const siblingMin = viewerItem !== null ? VIEWER_WIDTH.min : taskPlacement === "side" ? TASK_PANEL_WIDTH.min : 0
  const autoRail = needsSidebarRail({
    narrow,
    chatWithBoard: chatDocked && isChatRoute,
    windowWidth,
    sidebarWidth: width,
    chatOpen: chatTakesWidth,
    siblingMin,
  })
  const [expandedHere, setExpandedHere] = useState(false)
  // Expanding the sidebar over the rail holds for this page only: another page that needs the rail gets it again.
  const [railFor, setRailFor] = useState({ autoRail, pathname: location.pathname })
  if (autoRail !== railFor.autoRail || location.pathname !== railFor.pathname) {
    setRailFor({ autoRail, pathname: location.pathname })
    if (autoRail) setExpandedHere(false)
  }
  const sidebar = shownSidebar(saved, { narrow, autoRail, expandedHere })
  const embed = isEmbed(useSearch({ strict: false }))
  const change = (next: SidebarState) => {
    if (autoRail && next.mode === "expanded") setExpandedHere(true)
    setSaved(next)
    writeStored(SIDEBAR_KEY, writeSidebar(next))
  }
  const setMode = (mode: SidebarState["mode"]) => change(setSidebarMode(sidebar, mode))
  useShortcut(embed ? null : SIDEBAR_SHORTCUT, () => change(toggleSidebar(sidebar)), { description: "Collapse or expand the sidebar" })
  // The ⌘K bar (CEL-43), from any page, even while typing in a field (a ⌘ shortcut always runs there).
  const [searching, setSearching] = useState(false)
  useShortcut(embed ? null : COMMAND_BAR_SHORTCUT, () => setSearching(true), { description: "Search Cello" })
  useShortcut(
    embed || !hasChat ? null : CHAT_SHORTCUT,
    () => {
      if (routeProjectKey !== null) {
        setChat(!chatOpen)
      } else if (location.pathname !== "/chat") {
        void navigate({ to: "/chat" })
      }
    },
    { description: "Open or close Cello chat" },
  )
  const handleSidebarChat = () => {
    if (showChat) {
      setChat(false)
      return
    }
    void navigate({
      to: "/chat",
      search: routeProjectKey ? { project: routeProjectKey.toUpperCase() } : {},
    })
  }
  // The side panel's Back (CEL-117): which history entries were reached from it, and ⌘[.
  const router = useRouter()
  useEffect(() => installPanelHistory(router), [router])
  usePanelBackShortcut(!embed)

  // In a panel (`?embed=1`): just the page, no sidebar.
  if (embed) {
    return (
      <div className="relative flex h-dvh flex-col overflow-clip bg-surface">
        <Outlet />
        <ImageModal />
        <TopReloadBar />
        <Toaster />
      </div>
    )
  }

  // Exactly the window: the shell is the containing block for anything positioned without one of its
  // own (screen-reader-only text in rows below the fold), and clips it, so the page never grows past
  // the window and never scrolls.
  return (
    <ChatPanelContext
      value={{
        shown: showChat,
        floating: chatFloating,
        available: chatAvailable,
        slideIn,
        onSlid: () => setSlideIn(false),
        onOpen: () => setChat(true),
        onClose: () => setChat(false),
      }}
    >
      <ChatDockedContext value={setChatDocked}>
        <SidebarContext value={sidebar.mode}>
          <div ref={shellRef} className="relative flex h-dvh overflow-clip">
            {sidebar.mode !== "hidden" ? (
              <Sidebar
                mode={sidebar.mode}
                width={width}
                onResize={resize}
                onMode={setMode}
                onNewProject={() => setNewProject(true)}
                onSearch={() => setSearching(true)}
                chatOpen={showChat}
                chatActive={isChatRoute}
                chatWaiting={hasChat && chatWaiting}
                onChat={hasChat ? handleSidebarChat : undefined}
              />
            ) : null}

            <main
              data-sidebar-mode={sidebar.mode}
              className="relative my-2 mr-2 flex min-w-0 flex-1 overflow-clip rounded-lg border border-line bg-surface shadow-card data-[sidebar-mode=hidden]:ml-2"
            >
              {/* Hidden, the sidebar leaves a way back on every page, and the connection status. */}
              {sidebar.mode === "hidden" ? (
                <>
                  <ShowSidebarButton onShow={() => setMode("expanded")} />
                  <ConnectionStatus look="pill" />
                </>
              ) : null}
              <div className="flex min-h-0 min-w-0 flex-1">
                <div className="flex min-w-0 flex-1 flex-col">
                  <Outlet />
                </div>
                <ViewerPanel />
              </div>
            </main>

            <CommandBar open={searching} onOpenChange={setSearching} onToggleSidebar={() => change(toggleSidebar(sidebar))} />
            {workspaceId ? <NewProjectDialog open={newProject} onOpenChange={setNewProject} workspaceId={workspaceId} /> : null}
            <ImageModal />
            <NoticeStack>
              <ReloadBar />
              <AppRestartBar />
            </NoticeStack>
            <UpdateNotices />
            <Toaster />
          </div>
        </SidebarContext>
      </ChatDockedContext>
    </ChatPanelContext>
  )
}

/**
 * A Cello page inside a panel (the viewer's iframe, the desktop app's native panel): the page alone,
 * without the sidebar. Its links open in the board's viewer (lib/desktop.ts posts them up).
 */
export function EmbeddedShell() {
  return (
    <div className="relative flex h-dvh overflow-clip bg-surface">
      <div className="flex min-w-0 flex-1 flex-col">
        <Outlet />
      </div>
      <ViewerPanel />
      <ImageModal />
      <TopReloadBar />
      <Toaster />
    </div>
  )
}

/**
 * The reload bar for a page in a panel: shown when the page is the window's own (the desktop app's
 * native panel), not inside the board's viewer iframe, where the board's bar already asks.
 */
function TopReloadBar() {
  return window === window.top ? (
    <NoticeStack>
      <ReloadBar />
    </NoticeStack>
  ) : null
}
