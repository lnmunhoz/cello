// Errors say what to do next, from one table keyed by error tag.
import { HumanOnly, KeyTaken, NotFound } from "@cello/contract/errors"
import { BackupFailed, RestoreBlocked, RestoreFailed } from "@cello/server/backup/offline"
import { localEndpoint, remoteEndpoint } from "@cello/host/endpoint"
import { describe, expect, it } from "vitest"
import { explain, uploadRefused } from "./errors.ts"

const now = 1_800_000_000_000
const where = { endpoint: localEndpoint(4747), now }
const box = { endpoint: remoteEndpoint("https://cello.box", "t"), now }

describe("explain", () => {
  it("an unknown folder points at cello init and --project", () => {
    expect(explain(new NotFound({ entity: "project", id: "/tmp/elsewhere" }), where)).toBe(
      "No project is linked to /tmp/elsewhere. Run `cello init` to make this repo a Cello project, or pass --project KEY.",
    )
  })

  it("a taken key names the project that has it and points at --key", () => {
    expect(explain(new KeyTaken({ key: "THAI", projectName: "ThaiLookup" }), where)).toBe(
      "The key THAI is taken by ThaiLookup. Pick another with --key, or leave --key out and Cello picks a free one.",
    )
    expect(explain(new NotFound({ entity: "task", id: "CEL-99" }), where)).toBe("No task CEL-99. Run `cello task list` to see open tasks.")
  })

  it("a missing document or version points at `cello doc list`", () => {
    expect(explain(new NotFound({ entity: "document", id: "CEL/billing-audit" }), where)).toBe(
      "No document CEL/billing-audit. Run `cello doc list` to see the project's documents.",
    )
    expect(explain(new NotFound({ entity: "document version", id: "CEL/billing-audit@4" }), where)).toBe(
      "No version 4 of CEL/billing-audit. Run `cello doc list` to see the project's documents.",
    )
  })

  it("an action only the human may take names them", () => {
    expect(explain(new HumanOnly({ action: "upload a draft", human: "Lucas" }), where)).toBe("Only Lucas can upload a draft.")
  })

  it("a restore refused while Cello runs says nothing changed and how to stop it", () => {
    expect(explain(new RestoreBlocked({ id: "20261115-120000", dataDir: "/data", pid: 42, port: 4747 }), where)).toBe(
      "Cello is running for /data (pid 42, http://127.0.0.1:4747), and restore only runs while it's stopped; nothing was changed. " +
        "Stop it: press Ctrl-C in the terminal running `cello start`, or quit the Cello desktop app (there's no `cello stop` yet). " +
        "Then run `cello restore 20261115-120000` again.",
    )
  })

  it("a failed restore says what failed, whether anything changed, and the safety backup", () => {
    const failure = { id: "20261115-120000", dataDir: "/data", step: "swapping the files in", reason: "EPERM: operation not permitted" }
    expect(explain(new RestoreFailed({ ...failure, unchanged: true, safetyId: "20261115-130000", keptAt: null }), where)).toBe(
      "The restore of 20261115-120000 failed while swapping the files in (EPERM: operation not permitted). " +
        "Nothing was changed: your data is as it was, and safety backup 20261115-130000 holds it too.",
    )
    expect(explain(new RestoreFailed({ ...failure, step: "copying the backup", unchanged: true, safetyId: null, keptAt: null }), where)).toBe(
      "The restore of 20261115-120000 failed while copying the backup (EPERM: operation not permitted). Nothing was changed: your data is as it was.",
    )
  })

  it("a restore that couldn't move the files back says where the data is and how to put it back", () => {
    expect(explain(new RestoreFailed({
      id: "20261115-120000",
      dataDir: "/data",
      step: "swapping the files in",
      reason: "EPERM: operation not permitted",
      unchanged: false,
      safetyId: "20261115-130000",
      keptAt: "/data/.restore-20261115-120000-1",
    }), where)).toBe(
      "The restore of 20261115-120000 failed while swapping the files in (EPERM: operation not permitted), and moving your files back failed too. " +
        "Don't start Cello yet: your data is in /data/.restore-20261115-120000-1/previous. Move everything in it back into /data, " +
        "replacing what's there, or run `cello restore 20261115-130000` (the safety backup taken just before).",
    )
  })

  it("a failed backup says why, that nothing was saved, and what to check", () => {
    expect(explain(new BackupFailed({ dataDir: "/data", reason: "ENOSPC: no space left on device, write" }), where)).toBe(
      "The backup failed (ENOSPC: no space left on device, write). Nothing was saved, and your data and earlier backups are untouched. " +
        "Check that the disk has room, that every file in /data/assets can be read and that /data/backups can be written, then run `cello backup` again.",
    )
  })

  it("an unreachable server says how to start it", () => {
    expect(explain({ _tag: "RpcClientError", reason: { _tag: "SocketOpenError" } }, where)).toBe(
      "Cello isn't running on 127.0.0.1:4747. Start it with `cello start`.",
    )
  })

  // CEL-17: a server that stops mid-command closes the socket; a write it had started still commits.
  it("a connection cut off mid-command says a change may have gone through, and to check before rerunning", () => {
    for (const reason of ["SocketCloseError", "SocketReadError", "SocketWriteError"]) {
      expect(explain({ _tag: "RpcClientError", reason: { _tag: reason } }, where)).toBe(
        "Cello on 127.0.0.1:4747 closed the connection before answering; it may have stopped or restarted. " +
          "If this command changes something, the change may have gone through: check (for example with `cello task get`) " +
          "before running it again, because a rerun is a new command.",
      )
    }
  })

  // CEL-237: a board on another machine is never started from here; a refused token or a TLS failure reads the same.
  it("a read that got no answer in time (the MCP tools' limits) says nothing was changed", () => {
    expect(explain({ _tag: "BoardTimeout" }, box)).toBe("The board at https://cello.box didn't answer in time, so nothing was changed. Try again.")
  })

  it("an unreachable remote board names its address and the reason", () => {
    expect(explain({ _tag: "RpcClientError", reason: { _tag: "SocketOpenError", cause: { message: "WebSocket connection to 'wss://cello.box/rpc' failed: Expected 101 status code: 401" } } }, box)).toBe(
      "Can't reach the board at https://cello.box (Expected 101 status code: 401). Check that the box is up and on your tailnet, " +
        "and that the token is right: `cello remote status`.",
    )
    expect(explain({ _tag: "RpcClientError", reason: { _tag: "SocketOpenError" } }, box)).toBe(
      "Can't reach the board at https://cello.box. Check that the box is up and on your tailnet, and that the token is right: `cello remote status`.",
    )
  })

  it("a remote board that cut the connection off says so, by its address", () => {
    expect(explain({ _tag: "RpcClientError", reason: { _tag: "SocketCloseError" } }, box)).toMatch(
      /^The board at https:\/\/cello\.box closed the connection before answering; it may have stopped or restarted\. /,
    )
  })
})

describe("uploadRefused", () => {
  it("says the board's server is too old for uploads when it has no /uploads (404)", () => {
    for (const board of [where, box]) {
      expect(uploadRefused(board.endpoint, "shot.png", 404)).toBe(
        `The board's server at ${board.endpoint.httpUrl} is older than this cello and can't take uploads; update it.`,
      )
    }
  })

  it("points at the token for a remote board's 401 or 403, and gives the board's reason otherwise", () => {
    expect(uploadRefused(box.endpoint, "shot.png", 401)).toBe("The board at https://cello.box refused shot.png (HTTP 401). Check the token: `cello remote status`.")
    expect(uploadRefused(where.endpoint, "big.mp4", 413, "big.mp4 is over 50 MB")).toBe("The board at http://127.0.0.1:4747 refused big.mp4 (HTTP 413): big.mp4 is over 50 MB.")
    expect(uploadRefused(where.endpoint, "a.png", 500)).toBe("The board at http://127.0.0.1:4747 refused a.png (HTTP 500).")
  })
})
