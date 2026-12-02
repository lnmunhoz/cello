// Reading a parsed JSON file or a caught error without trusting its shape: pick a field and check its type in one step.

export const isString = (value: unknown): value is string => typeof value === "string"
export const isNumber = (value: unknown): value is number => typeof value === "number"
/** A plain object: not null, not an array. */
export const isObject = (value: unknown): value is object => typeof value === "object" && value !== null && !Array.isArray(value)

/** `value[key]` when `value` is an object that has that key itself and `is` accepts what it holds; else undefined. */
export const field = <T>(value: unknown, key: string, is: (found: unknown) => found is T): T | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const found: unknown = Object.getOwnPropertyDescriptor(value, key)?.value
  return is(found) ? found : undefined
}

/** Whether `value` is an object with `key` of its own, whatever it holds. */
export const hasField = (value: unknown, key: string): boolean => typeof value === "object" && value !== null && Object.hasOwn(value, key)

/** The `code` of an error from Node's fs or net ("ENOENT", "EEXIST", "EPERM"), when it has one. */
export const errorCode = (error: unknown): string | undefined => field(error, "code", isString)
