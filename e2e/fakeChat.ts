// The desktop app's chat bridge, faked for the web e2e specs: a scripted `window.celloDesktop.chat` whose events a test
// emits and whose commands it reads back. Never the real app: the chat child doesn't run here.
import type { ChatCommand, ChatEvent, ChatState } from "../packages/domain/src/chat.ts"
import { initialChatState } from "../packages/domain/src/chat.ts"
import { CHAT_FEATURES } from "../packages/domain/src/chatFeatures.ts"
import type { Page } from "@playwright/test"

declare global {
  interface Window {
    __fakeChat?: {
      emit: (event: ChatEvent) => void
      setNextSnapshot: (next: ChatState | null) => void
      commands: ChatCommand[]
    }
  }
}

/**
 * Injects a scripted `window.celloDesktop.chat` bridge before the page boots. `features: null` plays an app from
 * before CEL-241, which says nothing of what its chat knows.
 */
export const installFakeChat = async (page: Page, initial: ChatState = initialChatState, { features = [...CHAT_FEATURES] }: { features?: string[] | null } = {}) => {
  await page.addInitScript(({ snap, features }: { snap: ChatState; features: string[] | null }) => {
    const STORAGE_KEY = "__fakeChatSnapshot"
    let currentSnap = snap
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY)
      if (raw) currentSnap = JSON.parse(raw) as ChatState
    } catch {
      // Storage can be blocked or hold something else; start from the given snapshot.
    }
    const listeners = new Set<(entry: { seq: number; event: ChatEvent }) => void>()
    const commands: ChatCommand[] = []
    let seq = 0
    window.__fakeChat = {
      commands,
      emit(event: ChatEvent) {
        const entry = { seq: ++seq, event }
        for (const l of listeners) l(entry)
      },
      setNextSnapshot(next: ChatState | null) {
        try {
          if (next === null) sessionStorage.removeItem(STORAGE_KEY)
          else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next))
        } catch {
          // Storage can be blocked; the next snapshot is then only kept in memory.
        }
      },
    }
    window.celloDesktop = {
      isDesktop: true,
      openPanel() {},
      closePanel() {},
      chat: {
        ...(features === null ? {} : { features }),
        onEvent(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        snapshot() {
          return Promise.resolve({ seq, state: currentSnap })
        },
        command(cmd) {
          commands.push(cmd)
        },
      },
    }
  }, { snap: initial, features })
}

export const emit = (page: Page, event: ChatEvent) => page.evaluate((ev) => window.__fakeChat?.emit(ev), event)
export const setNextSnapshot = (page: Page, next: ChatState | null) =>
  page.evaluate((snap) => window.__fakeChat?.setNextSnapshot(snap), next)
export const sentCommands = (page: Page) => page.evaluate(() => window.__fakeChat?.commands ?? [])
