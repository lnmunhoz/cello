// The files pasted, dropped or picked into Cello chat (CEL-245), saved in <userData>/chat/files as each lands: the
// original under `<id>/<name>`, and the smaller copy of an image the panel made for the model as `<id>-view.jpg`.
// `cello chat serve` reads them from there (CELLO_CHAT_DIR/files): it shows images and PDFs to the model, and its
// tools put any of them on a task or a page by that path.
import * as fs from "node:fs"
import * as path from "node:path"
import type { AttachedFile, ChatAttach } from "@cello/domain/chat"

/**
 * A name the disk and the tools take: no folders, control characters, angle brackets (the name goes into the model's
 * `<attachments>` block) or leading dots; "file" when nothing is left.
 */
export const safeFileName = (name: string): string => {
  const base = name.split(/[/\\]/).pop() ?? ""
  // oxlint-disable-next-line no-control-regex -- control characters are what it removes
  const cleaned = base.replaceAll(/[\u0000-\u001f\u007f<>]/g, "").replace(/^[.\s]+/, "").trim()
  if (cleaned === "") return "file"
  if (cleaned.length <= 120) return cleaned
  const ext = /\.[A-Za-z0-9]{1,10}$/.exec(cleaned)?.[0] ?? ""
  return cleaned.slice(0, 120 - ext.length) + ext
}

/** Saves each file into `dir`, under a new id. */
export const chatFiles = (dir: string, newId: () => string = () => crypto.randomUUID()) => ({
  save: (file: ChatAttach): AttachedFile => {
    const id = newId()
    const name = safeFileName(file.name)
    fs.mkdirSync(path.join(dir, id), { recursive: true })
    fs.writeFileSync(path.join(dir, id, name), file.bytes)
    const view = file.view === undefined ? {} : { view: `${id}-view.jpg` }
    if (file.view !== undefined) fs.writeFileSync(path.join(dir, `${id}-view.jpg`), file.view)
    return { id, name, type: file.type, size: file.bytes.byteLength, path: `${id}/${name}`, ...view }
  },
})
