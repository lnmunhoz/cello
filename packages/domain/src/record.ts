import * as Predicate from "effect/Predicate"

/** A JSON object (or any plain object), not null and not an array: what a parsed settings file, a draft or a transcript line holds. */
export const isRecord = Predicate.isObject
