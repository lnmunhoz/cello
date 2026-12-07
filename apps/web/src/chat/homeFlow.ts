// How a send and a thread opened from Chat home finish (CEL-153): pure steps over the shared chat state, so the
// page keeps the draft until the message has landed, and shows the error when it didn't. `createHomeFlow` runs
// them as the chat and the address change, so the page only renders the flow's state and calls its actions.
import { isSessionId, type ChatCommand, type ChatPage, type ChatState } from "@cello/domain/chat"
import type { AnyRouter } from "@tanstack/react-router"
import * as Atom from "effect/reactivity/Atom"
import type { ChatStoreState } from "./chatAtom.ts"
import { filesField, messageText } from "./chatFiles.ts"

/**
 * A send from Chat home in flight. `beforeId`: the thread loaded when it started; a new one means `newChat` landed
 * and the queued send can go (`dispatched`). `errorBefore`: the error showing then, so only a newer one counts.
 */
export interface HomeSend {
  readonly text: string
  readonly beforeId: string | null
  readonly errorBefore: ChatState["error"]
  readonly dispatched: boolean
}

export type HomeSendStep =
  | { readonly kind: "wait" }
  | { readonly kind: "dispatch" }
  | { readonly kind: "sent"; readonly sessionId: string }
  | { readonly kind: "failed"; readonly message: string }
  /** Chat stopped being ready with no error to show (signed out, stopped, can't start): the page says why itself. */
  | { readonly kind: "cut-off" }

const newError = (chat: ChatState, before: ChatState["error"]): string | null =>
  chat.error !== null && chat.error !== before ? chat.error.message : null

/** The empty live thread a `newChat` opens, which no other thread that opened meanwhile is. */
const freshThread = (chat: ChatState, beforeId: string | null): boolean =>
  chat.sessionId !== null && chat.sessionId !== beforeId && chat.mode === "live" && chat.items.length === 0

/** What the page does next for a send from Chat home, given the chat as it is now. */
export const homeSendStep = (send: HomeSend, chat: ChatState, pendingSend: string | null): HomeSendStep => {
  const failed = newError(chat, send.errorBefore)
  if (failed !== null) return { kind: "failed", message: failed }
  if (chat.status.status !== "ready") return { kind: "cut-off" }
  if (!send.dispatched) return freshThread(chat, send.beforeId) ? { kind: "dispatch" } : { kind: "wait" }
  const lastUser = chat.items.findLast((item) => item.kind === "user")
  if (pendingSend === null && chat.sessionId !== null && lastUser?.kind === "user" && lastUser.text === send.text) {
    return { kind: "sent", sessionId: chat.sessionId }
  }
  return { kind: "wait" }
}

/** A thread asked for by its address (`/chat/<id>`), and the error showing when it was asked for. */
export interface OpenRequest {
  readonly sessionId: string
  readonly errorBefore: ChatState["error"]
}

export type OpenThreadStep =
  | { readonly kind: "wait" }
  | { readonly kind: "opened" }
  | { readonly kind: "failed"; readonly message: string }
  /** Chat stopped being ready before it answered (its child exited): ask again once it's ready. */
  | { readonly kind: "lost" }

export const openThreadStep = (request: OpenRequest, chat: ChatState): OpenThreadStep => {
  if (chat.sessionId === request.sessionId) return { kind: "opened" }
  const failed = newError(chat, request.errorBefore)
  if (failed !== null) return { kind: "failed", message: failed }
  return chat.status.status === "ready" ? { kind: "wait" } : { kind: "lost" }
}

/**
 * The live thread that starting a new chat or opening another would cut off: one running a reply, waiting on a card,
 * or with a send (`pendingSend`) that hasn't landed yet. Its title, when the threads list has it.
 */
export const busyThread = (
  chat: ChatState,
  pendingSend: string | null,
): { readonly sessionId: string; readonly title: string | null } | null => {
  if (chat.sessionId === null || (!chat.running && chat.openCard === null && pendingSend === null)) return null
  return { sessionId: chat.sessionId, title: chat.threads.find((t) => t.sessionId === chat.sessionId)?.title ?? null }
}

type SendCommand = Extract<ChatCommand, { kind: "send" }>

/** A send's files (CEL-245): their ids, and what to do once chat took the send (empty the composer). */
interface Attached {
  readonly files: ReadonlyArray<string>
  readonly taken?: () => void
}
const NO_FILES: Attached = { files: [] }

/** A send from Chat home until its message lands: the draft stays and the composer is locked meanwhile. */
export interface PendingHomeSend extends HomeSend {
  readonly command: SendCommand
}

const UNREACHABLE = "Couldn't reach chat. Try again."

/** Where the address is: Chat home (null), a thread's address (its id, or text that names none), or off the chat pages (undefined). */
export type ChatAddress = string | null | undefined

/** The address bar, as the flow uses it. */
export interface ChatRoute {
  readonly current: () => ChatAddress
  /** Calls `listener` each time a move has been rendered; returns the unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void
  readonly go: (sessionId: string, project: string | null) => void
}

/** What Chat home and the centered thread show of the flow. */
export interface HomeFlowState {
  readonly draft: string
  /** Bumped to scroll the thread to its end. */
  readonly scrollTrigger: number
  readonly homeSend: PendingHomeSend | null
  readonly homeError: string | null
  readonly openRequest: OpenRequest | null
  readonly openFailure: { readonly sessionId: string; readonly message: string } | null
}

const START: HomeFlowState = { draft: "", scrollTrigger: 0, homeSend: null, homeError: null, openRequest: null, openFailure: null }

/** The chat's status as the pages read it: no chat yet reads as stopped. */
const statusOf = (store: ChatStoreState | null) => store?.chat.status.status ?? "stopped"

/** A send the composer can take now: a live thread that isn't busy, on a ready chat. */
const canSendIn = (store: ChatStoreState | null): store is ChatStoreState =>
  store !== null && !store.chat.running && store.pendingSend === null && store.chat.openCard === null && statusOf(store) === "ready"

/**
 * Chat home's flows over `chat` and the address (CEL-153): lists the threads when chat turns ready or the address
 * moves, opens the thread the address names, finishes a send from home, and follows "Start a new chat from here" to
 * its thread. Its atom subscribes to both while a page reads it, and forgets everything when the page goes.
 */
export const createHomeFlow = (deps: {
  readonly chat: Atom.Atom<ChatStoreState | null>
  readonly command: (command: ChatCommand) => boolean
  readonly route: ChatRoute
}) => {
  let state = START
  let store: ChatStoreState | null = null
  let publish: ((next: HomeFlowState) => void) | null = null
  // What the last pass saw, so threads are listed only on a change.
  let seenStatus: string | null = null
  let seenAddress: ChatAddress = undefined
  // "Start a new chat from here": the thread showing then, the error then, and where to land.
  let seeded: { readonly beforeId: string | null; readonly errorBefore: unknown; readonly project: string | null } | null = null
  let depth = 0
  let again = false

  const update = (change: Partial<HomeFlowState>) => {
    state = { ...state, ...change }
  }

  /** One pass of every flow over the chat and address as they are now. */
  const step = () => {
    const address = deps.route.current()
    const moved = address !== seenAddress
    seenAddress = address
    // A send from Chat home belongs to Chat home: on another thread it would land in that one. "Start a new chat from
    // here" belongs to the thread it started from: after the Chat link or Back, landing on the new one would undo that.
    if (moved) {
      update({ openRequest: null, openFailure: null, homeSend: null })
      seeded = null
    }
    if (address === undefined || store === null) return
    const chat = store.chat
    const status = statusOf(store)
    const list = status === "ready" && (moved || status !== seenStatus)
    seenStatus = status
    if (list) deps.command({ kind: "listThreads" })

    // Every thread shown at `/chat/<id>` that isn't the live one is opened, once per visit, never over a live thread
    // that's running or waiting on a card. A request chat stopped before answering is forgotten, so it's sent again.
    if (address !== null && isSessionId(address)) {
      // Opened: forget the request, so a thread that closes under us (a restart, a failed resume) is opened again.
      if (chat.sessionId === address) {
        if (state.openRequest !== null) update({ openRequest: null })
      } else if (state.openFailure?.sessionId === address) {
        // Shown; Try again clears it.
      } else if (state.openRequest?.sessionId === address) {
        const opened = openThreadStep(state.openRequest, chat)
        if (opened.kind === "failed") update({ openFailure: { sessionId: address, message: opened.message } })
        else if (opened.kind === "lost") update({ openRequest: null })
      } else if (status === "ready" && busyThread(chat, store.pendingSend) === null) {
        const errorBefore = chat.error
        if (deps.command({ kind: "openThread", sessionId: address })) update({ openRequest: { sessionId: address, errorBefore } })
        else update({ openFailure: { sessionId: address, message: UNREACHABLE } })
      }
    }

    // A send from Chat home: sent once the fresh thread is there; the draft stays until the message lands.
    const send = state.homeSend
    if (send !== null) {
      const sent = homeSendStep(send, chat, store.pendingSend)
      switch (sent.kind) {
        case "wait":
          break
        case "dispatch":
          if (deps.command(send.command)) update({ homeSend: { ...send, dispatched: true } })
          else update({ homeSend: null, homeError: UNREACHABLE })
          break
        case "failed":
          update({ homeSend: null, homeError: sent.message })
          break
        // The page shows why (signed out, stopped): the draft is still in the composer for when chat is back.
        case "cut-off":
          update({ homeSend: null })
          break
        case "sent":
          update({ homeSend: null, draft: "", scrollTrigger: state.scrollTrigger + 1 })
          deps.route.go(sent.sessionId, send.command.projectKey)
      }
    }

    // "Start a new chat from here" lands on the new thread once `threadOpened` names it. It failed (the thread shows
    // why), or chat stopped before answering: stop waiting, or a later thread would be taken for it.
    if (seeded !== null) {
      if ((chat.error !== null && chat.error !== seeded.errorBefore) || status !== "ready") seeded = null
      else if (chat.sessionId !== null && chat.sessionId !== seeded.beforeId) {
        const project = seeded.project
        seeded = null
        update({ scrollTrigger: state.scrollTrigger + 1 })
        deps.route.go(chat.sessionId, project)
      }
    }
  }

  /**
   * Applies `change`, then runs the flows until they settle. A command can change the chat at once (a send shows as
   * pending): the pass in progress finishes first, then runs again, as a page's effects would.
   */
  const run = (change?: () => void) => {
    if (depth > 0) {
      change?.()
      again = true
      return
    }
    const before = state
    depth += 1
    try {
      change?.()
      do {
        again = false
        step()
      } while (again)
    } finally {
      depth -= 1
    }
    if (state !== before) publish?.(state)
  }

  const atom = Atom.make<HomeFlowState>((get) => {
    let building = true
    publish = (next) => {
      if (!building) get.setSelf(next)
    }
    get.subscribe(deps.chat, (next) => run(() => (store = next)))
    get.addFinalizer(deps.route.subscribe(() => run()))
    get.addFinalizer(() => {
      publish = null
      state = START
      store = null
      seenStatus = null
      seenAddress = undefined
      seeded = null
    })
    run(() => (store = get.once(deps.chat)))
    building = false
    return state
  })

  return {
    atom,
    setDraft: (draft: string) => run(() => update({ draft })),
    /** Scrolls the thread to its end, after a send or a Try again from the page. */
    scrolled: () => run(() => update({ scrollTrigger: state.scrollTrigger + 1 })),
    /** A send from Chat home: a fresh empty thread takes it; any other thread showing gives way to a new one first. */
    sendFromHome: (scope: { readonly workspaceId: string | null; readonly projectKey: string | null }, attached: Attached = NO_FILES) =>
      run(() => {
        const text = messageText(state.draft, attached.files)
        if (!text || !scope.workspaceId || store === null || statusOf(store) !== "ready" || state.homeSend !== null) return
        if (busyThread(store.chat, store.pendingSend) !== null) return
        const { chat } = store
        const command: SendCommand = { kind: "send", text, workspaceId: scope.workspaceId, projectKey: scope.projectKey, taskKey: null, ...filesField(attached.files) }
        update({ homeError: null })
        const fresh = chat.mode === "live" && chat.items.length === 0 && !chat.running && store.pendingSend === null && chat.openCard === null
        // Ask before recording it: the store answers at once, and this pass mustn't see a send it hasn't recorded.
        const before = { beforeId: chat.sessionId, errorBefore: chat.error }
        if (!deps.command(fresh ? command : { kind: "newChat" })) return update({ homeError: UNREACHABLE })
        update({ homeSend: { text, command, ...before, dispatched: fresh } })
        attached.taken?.()
      }),
    /** A send in the centered thread; the draft clears once chat took it. */
    sendInThread: (
      scope: { readonly workspaceId: string | null; readonly projectKey: string | null; readonly taskKey: string | null; readonly page?: ChatPage | null },
      attached: Attached = NO_FILES,
    ) =>
      run(() => {
        const text = messageText(state.draft, attached.files)
        if (!text || !scope.workspaceId || !canSendIn(store)) return
        // The milestone or page the docked board shows (CEL-254), as a board page sends its own (CEL-252).
        const page = scope.page ? { page: scope.page } : {}
        const command: SendCommand = { kind: "send", text, workspaceId: scope.workspaceId, projectKey: scope.projectKey, taskKey: scope.taskKey, ...page, ...filesField(attached.files) }
        if (!deps.command(command)) return
        update({ draft: "", scrollTrigger: state.scrollTrigger + 1 })
        attached.taken?.()
      }),
    /** A new empty chat; nothing from Chat home waits on the old one. */
    newChat: () =>
      run(() => {
        update({ homeSend: null })
        seeded = null
        deps.command({ kind: "newChat" })
      }),
    /** "Start a new chat from here": the new thread opens, then the page goes to it. */
    startFrom: (sessionId: string, project: string | null) =>
      run(() => {
        update({ homeSend: null })
        seeded = { beforeId: store?.chat.sessionId ?? null, errorBefore: store?.chat.error ?? null, project }
        if (!deps.command({ kind: "newChat", seed: sessionId })) seeded = null
      }),
    /** Another thread picked: the address opens it, so nothing from before waits for a thread. */
    leave: () =>
      run(() => {
        update({ homeSend: null })
        seeded = null
      }),
    /** Try again on a thread that couldn't open. */
    retryOpen: () => run(() => update({ openRequest: null, openFailure: null })),
  }
}

export type HomeFlow = ReturnType<typeof createHomeFlow>

/** The router as the flow's address bar: `/chat` is home, `/chat/$sessionId` a thread, anything else off the chat pages. */
export const routerChatRoute = (router: AnyRouter): ChatRoute => ({
  current: () => {
    const match = router.state.matches.at(-1)
    if (match?.routeId === "/chat") return null
    if (match?.routeId !== "/chat/$sessionId") return undefined
    const params: Readonly<Record<string, string | undefined>> = match.params
    return params.sessionId
  },
  subscribe: (listener) => router.subscribe("onResolved", listener),
  go: (sessionId, project) => {
    void router.navigate({ to: "/chat/$sessionId", params: { sessionId }, search: project ? { project } : {} })
  },
})

const flows = new WeakMap<AnyRouter, HomeFlow>()

/** The app's one Chat home flow for `router`, over the shared chat atom. */
export const homeFlowOf = (router: AnyRouter, chat: Atom.Atom<ChatStoreState | null>, command: (command: ChatCommand) => boolean): HomeFlow => {
  const existing = flows.get(router)
  if (existing) return existing
  const flow = createHomeFlow({ chat, command, route: routerChatRoute(router) })
  flows.set(router, flow)
  return flow
}

/**
 * Lists the threads while the docked panel is open: when it opens on a ready chat, and each time chat turns ready
 * again. Mount it with the panel.
 */
export const panelThreadsAtom = (chat: Atom.Atom<ChatStoreState | null>, command: (command: ChatCommand) => boolean) => {
  const ready = Atom.make((get) => statusOf(get(chat)) === "ready")
  return Atom.make((get) => {
    if (get(ready)) command({ kind: "listThreads" })
  })
}
