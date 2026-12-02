// A URL's search params as the router parses them: each value is JSON (TanStack's default parser reads a
// param as JSON, else as a string), and a navigation removes a param by setting it to undefined.
import type * as Schema from "effect/Schema"

export interface SearchParams {
  readonly [param: string]: Schema.Json | undefined
}
