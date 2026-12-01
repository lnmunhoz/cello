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

/** Only the human may do it: uploading a draft attachment from the board's comment box. */
export class HumanOnly extends Schema.TaggedError<HumanOnly>()("HumanOnly", {
  /** What was refused, e.g. "upload a draft". */
  action: Schema.String,
  /** The human's name. */
  human: Schema.String,
}) {}

/** A file over its size limit, or uploads waiting to be used over theirs (POST /uploads answers 413). */
export class TooLarge extends Schema.TaggedError<TooLarge>()("TooLarge", {
  reason: Schema.String,
}) {}
