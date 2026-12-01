// All domain services over one SqlClient, plus the event log they publish to.
// Comment and page files need an AssetStore from outside (the data folder, or a temp one in tests).
import * as Layer from "effect/Layer"
import * as ActivityService from "./activity/ActivityService.ts"
import * as CommentService from "./comment/CommentService.ts"
import * as ContextService from "./context/ContextService.ts"
import * as Commands from "./commands/Commands.ts"
import * as DocumentService from "./document/DocumentService.ts"
import * as EventLog from "./events/EventLog.ts"
import * as EventStore from "./events/EventStore.ts"
import * as LabelService from "./label/LabelService.ts"
import * as LinkService from "./links/LinkService.ts"
import * as MilestoneService from "./milestone/MilestoneService.ts"
import * as ProjectService from "./project/ProjectService.ts"
import * as RepoPaths from "./project/repoPath.ts"
import * as SearchService from "./search/SearchService.ts"
import * as SnapshotService from "./snapshot/SnapshotService.ts"
import * as StatusService from "./status/StatusService.ts"
import * as TaskService from "./task/TaskService.ts"
import * as Drafts from "./upload/drafts.ts"
import * as WorkspaceService from "./workspace/WorkspaceService.ts"

const domain = Layer.mergeAll(
  WorkspaceService.layer,
  ProjectService.layer,
  // A column's delete moves its tasks (TaskService.moveWithin).
  StatusService.layer.pipe(Layer.provide(TaskService.layer)),
  LabelService.layer,
  MilestoneService.layer,
  TaskService.layer,
  // A comment is activity on its task (TaskService.touchWithin).
  CommentService.layer.pipe(Layer.provide(TaskService.layer)),
  SnapshotService.layer,
).pipe(
  // The CLI's uploads, which pages and comments copy in (upload/drafts.ts).
  Layer.provideMerge(Drafts.uploadsLayer),
  Layer.provideMerge(Commands.layer),
  Layer.provideMerge(EventLog.layer),
  Layer.provideMerge(EventStore.layer),
)

/** Documents link tasks, so they sit on the domain services. */
const documents = DocumentService.layer.pipe(Layer.provideMerge(domain))

/** The CLI's read models and search sit on top of the domain services. Tests can swap how project folders are normalized. */
export const layerWith = (repoPaths: Layer.Layer<RepoPaths.RepoPaths>) =>
  Layer.mergeAll(ContextService.layer, SearchService.layer, LinkService.layer, ActivityService.layer).pipe(Layer.provideMerge(documents), Layer.provideMerge(repoPaths))

export const layer = layerWith(RepoPaths.layer)
