// What the `cello doc` commands print, shared with the MCP tools (CEL-239).
import type { Document, DocumentKind, DocumentVersion } from "@cello/contract/entities"
import type { DocumentList } from "@cello/contract/views"
import { ago, columns, plural } from "./format.ts"

/**
 * The line that hands an agent the link for its reply (CEL-88): in Claude's app an http link opens
 * Claude's own browser, a cello:// one opens Cello.
 */
export const replyLine = (link: string) => `Link in replies (opens in Cello): ${link}`

/** `cello doc publish`: what was published or updated, at `url`, with the cello:// `link` for replies. */
export const publishedText = (written: { readonly result: Document; readonly seq: number | null }, url: string, link: string, files: number): string => {
  const doc = written.result
  const what = `${doc.kind} "${doc.title}"`
  const where = `${url}\n${replyLine(link)}`
  if (written.seq === null) return `No changes: ${what} is still version ${doc.version}\n${where}`
  const fresh = doc.version === 1 && doc.createdAt === doc.updatedAt
  const details = [
    ...(doc.tasks.length ? [`linked to ${doc.tasks.map((t) => t.key).join(", ")}`] : []),
    ...(files ? [`with ${plural(files, "file")}`] : []),
  ]
  const head = fresh ? `Published ${what} (version 1)` : `Updated ${what} to version ${doc.version}`
  return `${[head, ...details].join(", ")}\n${where}`
}

/** `cello doc list`: a row per document, newest first, or how to publish the first. */
export const docListText = (result: DocumentList, kind: DocumentKind | undefined, now: number): string => {
  if (result.documents.length === 0) {
    return `No ${kind ? `${kind}s` : "documents"} in ${result.project.key} yet. Publish one with \`cello doc publish report.md${kind && kind !== "page" ? ` --kind ${kind}` : ""}\`.`
  }
  const linked = result.documents.some((d) => d.tasks.length > 0)
  return columns(result.documents.map((d) => [
    d.slug,
    d.kind,
    `v${d.version}`,
    d.title,
    ...(linked ? [d.tasks.map((t) => t.key).join(",")] : []),
    ago(d.updatedAt, now),
  ])).join("\n")
}

/** `cello doc archive`. */
export const archivedDocText = (doc: Pick<Document, "kind" | "title">) => `Archived ${doc.kind} "${doc.title}"`

/** `cello doc history`: a row per version, newest first: its number, when, who, and its title then. */
export const docHistoryText = (versions: ReadonlyArray<DocumentVersion>, now: number): string =>
  columns(versions.map((v) => [`v${v.version}`, ago(v.createdAt, now), v.author.name, v.title])).join("\n")
