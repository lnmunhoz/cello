// The errno code (`ENOENT`, `EEXIST`, `EPERM`) of a Node system error, read without casting.
/** The `code` of a Node system error, or undefined for anything else that was thrown. */
export const errnoCode = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined
