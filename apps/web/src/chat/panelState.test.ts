import { initialChatState, MAX_TITLE, type ChatState } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import {
  otherSide,
  readChatSide,
  CHAT_SHORTCUT,
  chatTakesEscape,
  currentThreadTitle,
  filterThreads,
  nextThreadTitle,
  readChatOpen,
  retryPayload,
  syncPickedProject,
  writeChatOpen,
} from "./panelState.ts"

const SESSION = "6f1c2a52-3b5e-4c43-9d8e-1a2b3c4d5e6f"

describe("panelState", () => {
  it("uses ⌘E / Ctrl+E for the chat panel shortcut (leaving ⌘L to Open Location…)", () => {
    expect(CHAT_SHORTCUT).toBe("mod+e")
  })

  it("reads and writes open/closed storage values", () => {
    expect(readChatOpen(null)).toBe(false)
    expect(readChatOpen("0")).toBe(false)
    expect(readChatOpen("1")).toBe(true)
    expect(writeChatOpen(true)).toBe("1")
    expect(writeChatOpen(false)).toBe("0")
  })

  it("derives the current thread title from threads, else the first user message, else New chat", () => {
    expect(currentThreadTitle(initialChatState)).toBe("New chat")
    const unsaved: ChatState = { ...initialChatState, items: [{ kind: "user", text: "  What is in progress?\nTell me more  " }] }
    expect(currentThreadTitle(unsaved)).toBe("What is in progress? Tell me more")
    const saved: ChatState = {
      ...unsaved,
      sessionId: SESSION,
      threads: [{ sessionId: SESSION, title: "ThaiLookup search ideas", updatedAt: 100 }],
    }
    expect(currentThreadTitle(saved)).toBe("ThaiLookup search ideas")
  })

  it("filters threads by case-insensitive title substring in existing order", () => {
    const threads = [
      { sessionId: "1", title: "ThaiLookup search ideas", updatedAt: 300 },
      { sessionId: "2", title: "Box backup plan", updatedAt: 200 },
      { sessionId: "3", title: "Search ranking notes", updatedAt: 100 },
    ]
    expect(filterThreads(threads, "")).toEqual(threads)
    expect(filterThreads(threads, "  SEARCH ")).toEqual([threads[0], threads[2]])
  })

  it("uses lastSend for Try again, falling back to the last user message when reloaded", () => {
    const last = { kind: "send" as const, text: "saved", workspaceId: "w1", projectKey: "THAI", taskKey: null }
    expect(retryPayload(last, [{ kind: "user", text: "other" }], { workspaceId: "w1", projectKey: "CEL", taskKey: null })).toEqual(last)
    expect(retryPayload(null, [{ kind: "user", text: "first" }, { kind: "user", text: "second" }], { workspaceId: "w1", projectKey: "CEL", taskKey: "CEL-1" })).toEqual({
      kind: "send",
      text: "second",
      workspaceId: "w1",
      projectKey: "CEL",
      taskKey: "CEL-1",
    })
    expect(retryPayload(null, [], { workspaceId: "w1", projectKey: "CEL", taskKey: null })).toBeNull()
  })

  it("nextThreadTitle: reverts on empty or unchanged trimmed text, preserves long stored titles, caps edited titles at MAX_TITLE", () => {
    expect(nextThreadTitle("", "Old")).toBeNull()
    expect(nextThreadTitle("   ", "Old")).toBeNull()
    expect(nextThreadTitle("Old", "Old")).toBeNull()
    expect(nextThreadTitle("  Old  ", "Old")).toBeNull()
    const longStored = "A".repeat(MAX_TITLE + 20)
    expect(nextThreadTitle(longStored, longStored)).toBeNull()
    expect(nextThreadTitle(`  ${longStored}  `, longStored)).toBeNull()
    expect(nextThreadTitle("  New title  ", "Old")).toBe("New title")
    expect(nextThreadTitle("B".repeat(MAX_TITLE + 10), "Old")).toBe("B".repeat(MAX_TITLE))
  })

  it("syncPickedProject: resets only when the route's project key changes (case-insensitively)", () => {
    const pickedAll = { route: "THAI", key: null }
    expect(syncPickedProject(pickedAll, "THAI")).toBe(pickedAll)
    expect(syncPickedProject(pickedAll, "thai")).toBe(pickedAll)
    expect(syncPickedProject(pickedAll, "BOX")).toEqual({ route: "BOX", key: "BOX" })
  })

  it("chatTakesEscape: stops only when focus is in the chat panel or on body with nothing else open", () => {
    const body = {} as Node
    const html = {} as Node
    const inPanel = {} as Node
    const row = {} as Node
    const panel = { contains: (n: Node | null) => n === inPanel }
    const docWith = (...present: string[]) => ({
      body,
      documentElement: html,
      querySelector: (selectors: string) =>
        selectors
          .split(",")
          .map((s) => s.trim())
          .some((s) => present.includes(s))
          ? ({} as Element)
          : null,
    })

    // Focus inside chat panel takes Esc when no popup is open.
    expect(chatTakesEscape(inPanel, panel, docWith())).toBe(true)
    expect(chatTakesEscape(inPanel, panel, docWith('[data-slot="popover-content"]'))).toBe(false)
    expect(chatTakesEscape(inPanel, panel, docWith('[role="menu"]'))).toBe(false)

    // Focus on body takes Esc only when nothing else is open.
    expect(chatTakesEscape(body, panel, docWith())).toBe(true)
    expect(chatTakesEscape(html, panel, docWith())).toBe(true)
    expect(chatTakesEscape(body, panel, docWith('[data-side-panel="viewer"]'))).toBe(false)
    expect(chatTakesEscape(body, panel, docWith('[data-side-panel="task"]:not([hidden])'))).toBe(false)
    expect(chatTakesEscape(body, panel, docWith("[data-moving]"))).toBe(false)
    expect(chatTakesEscape(body, panel, docWith('[role="dialog"]'))).toBe(false)

    // Focus on an outside element (list row, card, input, viewer) never lets chat take Esc.
    expect(chatTakesEscape(row, panel, docWith())).toBe(false)
  })
})

describe("chat side", () => {
  it("is left unless right was saved, and the switch moves it to the other side", () => {
    expect(readChatSide(null)).toBe("left")
    expect(readChatSide("garbage")).toBe("left")
    expect(readChatSide("right")).toBe("right")
    expect(otherSide("left")).toBe("right")
    expect(otherSide("right")).toBe("left")
  })
})
