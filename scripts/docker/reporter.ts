// The Docker runner keeps e2e-progress.json in the run folder current as the output streams (CEL-134;
// ./progress.ts reads it). Fail-safe: a write that fails never touches the run.
import * as fs from "node:fs"
import * as path from "node:path"
import { feed, finish, PROGRESS_FILE, type RunProgress, startProgress } from "./progress.ts"

/**
 * Writes `text` to `file` whole or not at all: into a new temp file next to it (created exclusively, so
 * a link planted at that name is never followed), then renamed over it (which replaces a link at `file`
 * rather than writing through it). A reader never sees half a file.
 */
export const writeAtomically = (file: string, text: string): void => {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.writeFileSync(temp, text, { flag: "wx" })
    fs.renameSync(temp, file)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
}

export interface ReporterDeps {
  /** Writes the progress file; a failure is ignored. */
  readonly write: (file: string, text: string) => void
}

export const progressReporter = (folder: string, deps: ReporterDeps) => {
  const file = path.join(folder, PROGRESS_FILE)
  let state = startProgress(folder)

  const save = () => {
    try {
      deps.write(file, `${JSON.stringify(state, null, 2)}\n`)
    } catch {
      // No progress file, then; the run goes on.
    }
  }

  return {
    get progress(): RunProgress {
      return state
    },
    /** One line of the container's output. */
    line: (line: string) => {
      const next = feed(state, line)
      if (next === state) return
      state = next
      save()
    },
    /** The run ended: the last progress, written. */
    finish: (end: { readonly exit: number | null; readonly signalled: boolean }) => {
      state = finish(state, end)
      save()
    },
  }
}
