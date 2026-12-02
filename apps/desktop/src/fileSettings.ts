// A settings file in the app's state folder (board.json, updates.json, chat.json): read as text, written whole.
import * as fs from "node:fs"
import * as path from "node:path"
import { errorCode } from "@cello/host/field"

export interface FileSettings {
  /** The file's text; null when it isn't there, "" when it's there but can't be read. */
  read(): string | null
  /**
   * Writes `text` beside the file and renames it over it, so the file is the old text or the new, never half of
   * either. Throws when it can't, leaving the file as it was.
   */
  write(text: string): void
}

export const fileSettings = (file: string): FileSettings => ({
  read: () => {
    try {
      return fs.readFileSync(file, "utf8")
    } catch (error) {
      return errorCode(error) === "ENOENT" ? null : ""
    }
  },
  write: (text) => {
    const staged = `${file}.new`
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(staged, text)
      fs.renameSync(staged, file)
    } catch (error) {
      fs.rmSync(staged, { force: true })
      throw error
    }
  },
})
