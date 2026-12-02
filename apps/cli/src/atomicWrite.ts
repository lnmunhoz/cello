// Replacing a file so a crash or a full disk never leaves it half written (AGENTS.md, CLAUDE.md).
import * as fs from "node:fs"
import * as path from "node:path"

/**
 * Replaces `file` with `text` so a crash or a full disk never leaves it half written: the new bytes go
 * to `<file>.cello-<pid>.tmp` beside it, are fsynced, and the temp file is renamed over the original,
 * keeping its mode. The old bytes are kept in `<file>.bak` (unless `backup: false`); with
 * `backup: "new"` an existing .bak is left alone and the copy goes to the first free `.bak.1`, `.bak.2`…
 * `mode` gives the file that mode instead of the old one's; the temp file is made with it, so the bytes are
 * never readable more widely, even while they're written.
 * Returns the file written (a symlink's target) and the backup, if one was kept. `io` is for tests
 * that fail the write.
 */
/** The file written (a symlink's target) and its backup, if one was kept. */
export interface AtomicWrite {
  readonly target: string
  readonly backup: string | null
}

export const writeFileAtomically = (
  file: string,
  text: string,
  options: {
    readonly io?: { readonly writeSync: (fd: number, data: string) => void }
    readonly backup?: boolean | "new"
    readonly mode?: number
  } = {},
): AtomicWrite => {
  const { io = fs, backup = true } = options
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file
  const folder = path.dirname(target)
  fs.mkdirSync(folder, { recursive: true })
  const old = fs.existsSync(target) ? { bytes: fs.readFileSync(target), mode: fs.statSync(target).mode & 0o7777 } : null
  const temp = path.join(folder, `${path.basename(target)}.cello-${process.pid}.tmp`)
  const backupFile = old === null || backup === false ? null : backup === "new" ? freeBackup(target) : `${target}.bak`
  const mode = options.mode ?? old?.mode
  try {
    // A leftover temp file would keep its own mode: start from a fresh one.
    fs.rmSync(temp, { force: true })
    const fd = fs.openSync(temp, "wx", mode ?? 0o644)
    try {
      io.writeSync(fd, text)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    if (mode !== undefined) fs.chmodSync(temp, mode)
    if (old && backupFile) fs.writeFileSync(backupFile, old.bytes, { mode: old.mode })
    fs.renameSync(temp, target)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
  // The rename itself is durable once the folder is synced; not every system allows that.
  try {
    const dir = fs.openSync(folder, "r")
    fs.fsyncSync(dir)
    fs.closeSync(dir)
  } catch {
    // Best effort.
  }
  return { target, backup: backupFile }
}

/** `<target>.bak`, or the first of `.bak.1`, `.bak.2`… that doesn't exist yet. */
const freeBackup = (target: string): string => {
  const taken = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined
  if (!taken(`${target}.bak`)) return `${target}.bak`
  let n = 1
  while (taken(`${target}.bak.${n}`)) n++
  return `${target}.bak.${n}`
}

