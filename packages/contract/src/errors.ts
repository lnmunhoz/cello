// API errors. Storage failures are defects, never one of these.
import * as Schema from "effect/Schema"

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  entity: Schema.String,
  id: Schema.String,
}) {}

export class Invalid extends Schema.TaggedError<Invalid>()("Invalid", {
  field: Schema.String,
  reason: Schema.String,
}) {}

export class KeyTaken extends Schema.TaggedError<KeyTaken>()("KeyTaken", {
  key: Schema.String,
  projectName: Schema.String,
}) {}

export class VersionConflict extends Schema.TaggedError<VersionConflict>()("VersionConflict", {
  entity: Schema.String,
  id: Schema.String,
  currentVersion: Schema.Number,
  changedBy: Schema.String,
}) {}

export class SnapshotRequired extends Schema.TaggedError<SnapshotRequired>()("SnapshotRequired", {
  latestSeq: Schema.Number,
}) {}

/** Only the human may do it (closing or reopening a milestone). */
export class HumanOnly extends Schema.TaggedError<HumanOnly>()("HumanOnly", {
  /** What was refused, e.g. "approve a review". */
  action: Schema.String,
  /** The human's name. */
  human: Schema.String,
}) {}

/**
 * An agent tried to change or unset a testing-profile field the human set himself (CEL-89). Agents ask
 * him on the card (`cello task ask`) instead; his own edits overwrite anything.
 */
export class ProfileFieldLocked extends Schema.TaggedError<ProfileFieldLocked>()("ProfileFieldLocked", {
  field: Schema.String,
  /** The value he set. */
  value: Schema.String,
  /** The human's name. */
  human: Schema.String,
}) {}
