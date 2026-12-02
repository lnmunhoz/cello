// What the Docs tab and the page reader keep in the URL, so a link reopens the same view. (`?embed`
// is the root route's, lib/embed.ts.)
import { DocumentKind } from "@cello/contract/entities"
import * as Schema from "effect/Schema"
import type { SearchParams } from "../lib/searchParams.ts"

export const isDocumentKind = Schema.is(DocumentKind)

export interface DocsSearch {
  /** Only this kind; none shows every document. */
  readonly kind?: DocumentKind
}

export const parseDocsSearch = (search: SearchParams): DocsSearch => {
  const kind = search["kind"]
  return isDocumentKind(kind) ? { kind } : {}
}

export interface PageSearch {
  /** An older version; none is the latest, which updates live. */
  readonly version?: number
}

export const parsePageSearch = (search: SearchParams): PageSearch => {
  const version = Number(search["version"])
  return Number.isInteger(version) && version > 0 ? { version } : {}
}
