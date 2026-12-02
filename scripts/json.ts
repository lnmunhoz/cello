// Reading JSON files (package.json and the like) without casting what JSON.parse returns: the value is checked
// as it is read, so a script gets a typed value or an error that names the file.
import * as fs from "node:fs"

export type JsonValue = string | number | boolean | null | ReadonlyArray<JsonValue> | { readonly [key: string]: JsonValue }
export type JsonObject = { readonly [key: string]: JsonValue }

export const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return true
  if (Array.isArray(value)) return value.every(isJsonValue)
  return typeof value === "object" && Object.values(value).every(isJsonValue)
}

const isJsonObject = (value: JsonValue): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value)

/** The value as an object; undefined when it is missing or is anything else. */
export const asObject = (value: JsonValue | undefined): JsonObject | undefined => (value !== undefined && isJsonObject(value) ? value : undefined)

/** Parses `text` as a JSON object; `source` (a file name) says where it came from when it isn't one. */
export const parseJsonObject = (text: string, source: string): JsonObject => {
  const parsed: unknown = JSON.parse(text)
  if (!isJsonValue(parsed) || !isJsonObject(parsed)) throw new Error(`${source} isn't a JSON object.`)
  return parsed
}

export const readJsonObject = (file: string): JsonObject => parseJsonObject(fs.readFileSync(file, "utf8"), file)

/** The items of a JSON list; none for a value that isn't one. */
export const asList = (value: JsonValue | undefined): ReadonlyArray<JsonValue> => (isList(value) ? value : [])
const isList = (value: JsonValue | undefined): value is ReadonlyArray<JsonValue> => Array.isArray(value)

/** The strings of a JSON list; nothing for a value that isn't one, and anything in it that isn't a string left out. */
export const stringList = (value: JsonValue | undefined): string[] =>
  asList(value).flatMap((item) => (typeof item === "string" ? [item] : []))

/** The string values of a JSON object (package.json's `dependencies`, say), by key; empty for a value that isn't one. */
export const stringMap = (value: JsonValue | undefined): Record<string, string> =>
  value !== undefined && isJsonObject(value) ? Object.fromEntries(Object.entries(value).flatMap(([key, item]) => (typeof item === "string" ? [[key, item]] : []))) : {}
