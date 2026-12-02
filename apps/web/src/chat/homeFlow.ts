// How a send and a thread opened from Chat home finish (CEL-153): pure steps over the shared chat state, so the
// page keeps the draft until the message has landed, and shows the error when it didn't.
import type { ChatState } from "@cello/domain/chat"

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
