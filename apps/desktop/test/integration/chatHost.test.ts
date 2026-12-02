// CEL-153: ChatHost with a real child, a scripted stand-in for `cello chat serve` (a shell script, so no claude and
// no board). It checks the spawn, the env, NDJSON both ways, a clean exit when stdin closes, and a crash mid-reply.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type { ChatEvent } from "@cello/domain/chat"
import { afterEach, describe, expect, it } from "vitest"
import { UNDER_LOAD } from "../../../cli/test/integration/underLoad.ts"
import { ChatHost, type ChildHandlers, spawnServe } from "../../src/chat/ChatHost.ts"

const S = "6f1c0a3e-1b2c-4d5e-8f90-123456789abc"
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/**
 * A fake `cello`: for `chat serve`, it answers status with ready (CELLO_CHAT_DIR as claude's path, so the env shows),
 * opens thread S for newChat and openThread (the second as read-only, with its transcript), and dies mid-reply on send;
 * it exits 0 when stdin closes.
 */
const fakeCello = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-chat-fake-"))
  dirs.push(dir)
  const bin = path.join(dir, "cello")
  fs.writeFileSync(
    bin,
    `#!/bin/sh
[ "$1 $2" = "chat serve" ] || exit 9
while IFS= read -r line; do
  case "$line" in
    *'"kind":"status"'*) printf '{"kind":"status","status":"ready","detail":null,"claude":{"path":"%s","version":"2.1.300"}}\\n' "$CELLO_CHAT_DIR" ;;
    *'"kind":"newChat"'*) echo '{"kind":"threadOpened","sessionId":"${S}","mode":"live","items":[]}' ;;
    *'"kind":"openThread"'*) echo '{"kind":"threadOpened","sessionId":"${S}","mode":"read-only","items":[{"kind":"user","text":"hi"}]}' ;;
    *'"kind":"send"'*) echo '{"kind":"userMessage","id":"u1","text":"hi"}'; echo 'claude went away' >&2; exit 3 ;;
  esac
done
`,
    { mode: 0o755 },
  )
  return bin
}

/** A ChatHost on the fake, and a promise for the next event of a kind. */
const hostOn = (bin: string) => {
  const waiting: Array<{ kind: ChatEvent["kind"]; resolve: (event: ChatEvent) => void }> = []
  const host = new ChatHost({
    start: (handlers) => spawnServe(bin, { PATH: process.env.PATH, CELLO_CHAT_DIR: "/u/chat" }, handlers, () => {}),
    settings: { read: () => null, write: () => {} },
    confirm: async () => false,
    emit: (event) => {
      const index = waiting.findIndex((w) => w.kind === event.kind)
      if (index >= 0) waiting.splice(index, 1)[0]!.resolve(event)
    },
  })
  const next = (kind: ChatEvent["kind"]) => new Promise<ChatEvent>((resolve) => { waiting.push({ kind, resolve }) })
  return { host, next }
}

/** Handlers whose `exited` settles with the child's exit. */
const exitHandlers = () => {
  const lines: string[] = []
  let done!: (exit: { code: number | null; problem: string | null }) => void
  const exited = new Promise<{ code: number | null; problem: string | null }>((resolve) => { done = resolve })
  const handlers: ChildHandlers = { line: (text) => lines.push(text), exit: (code, problem) => done({ code, problem }) }
  return { handlers, lines, exited }
}

describe("ChatHost with a real child (UNDER_LOAD: the process is the point; a shell script, 0.2 s idle)", () => {
  it("starts `chat serve` with the env, hears its events; a crash mid-reply is child-exited, and the next child resumes the thread", async () => {
    const { host, next } = hostOn(fakeCello())
    const ready = next("status")
    host.command({ kind: "status" })
    expect(await ready).toEqual({ kind: "status", status: "ready", detail: null, claude: { path: "/u/chat", version: "2.1.300" } })

    const opened = next("threadOpened")
    host.command({ kind: "newChat" })
    expect(await opened).toMatchObject({ sessionId: S })

    const crashed = next("error")
    host.command({ kind: "send", text: "hi", workspaceId: "w", projectKey: null, taskKey: null })
    expect(await crashed).toMatchObject({ kind: "error", error: "child-exited", message: expect.stringContaining("claude went away") })
    expect(host.state).toMatchObject({ running: false, status: { status: "stopped" } })

    // A new child, a new session: the thread on screen is opened again in it, so claude has what the screen shows.
    const resumed = next("threadOpened")
    host.command({ kind: "listThreads" })
    expect(await resumed).toMatchObject({ sessionId: S, mode: "read-only" })
    expect(host.state).toMatchObject({ sessionId: S, items: [{ kind: "user", text: "hi" }] })
    host.stop("quit")
  }, UNDER_LOAD.timeout)

  it("resumes a first conversation after a crash without newChat ever being called", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-chat-first-"))
    dirs.push(dir)
    const bin = path.join(dir, "cello")
    fs.writeFileSync(
      bin,
      `#!/bin/sh
[ "$1 $2" = "chat serve" ] || exit 9
while IFS= read -r line; do
  case "$line" in
    *'"kind":"status"'*) printf '{"kind":"status","status":"ready","detail":null,"claude":{"path":"%s","version":"2.1.300"}}\\n' "$CELLO_CHAT_DIR" ;;
    *'"kind":"send"'*) echo '{"kind":"threadOpened","sessionId":"${S}","mode":"live","items":[]}'; echo '{"kind":"userMessage","id":"u1","text":"first"}'; echo 'stopped mid-reply' >&2; exit 2 ;;
    *'"kind":"openThread"'*) echo '{"kind":"threadOpened","sessionId":"${S}","mode":"live","items":[{"kind":"user","text":"first"}]}' ;;
  esac
done
`,
      { mode: 0o755 },
    )
    const { host, next } = hostOn(bin)
    const ready = next("status")
    host.command({ kind: "status" })
    await ready

    // Send directly on the first conversation (no newChat): child emits threadOpened + userMessage and exits.
    const crashed = next("error")
    host.command({ kind: "send", text: "first", workspaceId: "w", projectKey: null, taskKey: null })
    expect(await crashed).toMatchObject({ kind: "error", error: "child-exited" })
    expect(host.state.sessionId).toBe(S)

    // Restarting via status opens the first conversation on the new child.
    const resumed = next("threadOpened")
    host.command({ kind: "status" })
    expect(await resumed).toMatchObject({ sessionId: S, mode: "live", items: [{ kind: "user", text: "first" }] })
    host.stop("quit")
  }, UNDER_LOAD.timeout)

  it("the child exits with 0 when its stdin closes", async () => {
    const { handlers, lines, exited } = exitHandlers()
    const child = spawnServe(fakeCello(), { PATH: process.env.PATH }, handlers, () => {})
    child.write(`${JSON.stringify({ kind: "status" })}\n`)
    child.end()
    expect(await exited).toEqual({ code: 0, problem: null })
    expect(lines.map((line) => (JSON.parse(line) as { status?: string }).status)).toEqual(["ready"])
  }, UNDER_LOAD.timeout)

  it("a crash says why from the child's stderr", async () => {
    const { handlers, exited } = exitHandlers()
    const child = spawnServe(fakeCello(), { PATH: process.env.PATH }, handlers, () => {})
    child.write(`${JSON.stringify({ kind: "send" })}\n`)
    expect(await exited).toEqual({ code: 3, problem: "claude went away" })
  }, UNDER_LOAD.timeout)

  it("a cello that isn't there exits with why", async () => {
    const { handlers, exited } = exitHandlers()
    spawnServe("/nonexistent/cello", { PATH: process.env.PATH }, handlers, () => {})
    const { code, problem } = await exited
    expect(code).toBeNull()
    expect(problem).toContain("Couldn't run /nonexistent/cello")
  }, UNDER_LOAD.timeout)
})
