# Custom board columns (CEL-234)

Decided 2026-11-30. A board column is a row in `statuses`, one set per workspace. People can add, rename, recolour, hide and delete columns, and change a column's kind. Migration `0033_custom_columns` changes the table for this.

## Kinds

Each column has one of five kinds, stored in `statuses.category`:

| Kind | Stored as |
| --- | --- |
| Backlog | `backlog` |
| Not started | `unstarted` |
| Active, the default for a new column | `started` |
| Done | `completed` |
| Canceled | `canceled` |

- Backlog stays on purpose. Its tasks are ideas still under discussion. `cello task list` leaves them out by default, and a milestone's bar shows them apart.
- `waiting` (Needs input) is gone. Migration 0033 changes each `waiting` column to `started` and writes one `status.updated` event per column, so an open board shows the change. No task moves.
- `other` is never stored. The contract decodes a kind it doesn't know as `other`, and that includes `waiting` in an event stored before 0033. The board counts an `other` column's tasks as in progress.

## Soft delete

A deleted column keeps its row, with `statuses.deleted_at` set.

- History names columns by id. If the row were gone, old `task.moved` events could not show where a task came from.
- `tasks.status_id` references `statuses(id)`. Keeping the row means the delete never breaks that foreign key, even for a task the delete missed.
- Every lookup that shows or picks columns filters on `deleted_at IS NULL`. Lookups by id still find a deleted column, so history can show its name.

## Live names are unique, ignoring case

The partial index `statuses_workspace_live_name ON statuses (workspace_id, lower(trim(name))) WHERE deleted_at IS NULL` replaces the old `UNIQUE (workspace_id, name)`.

- A new column can reuse a deleted column's name.
- "Todo" and "todo" can't both be live in one workspace. The old constraint compared names exactly, so a board could hold both. Before it creates the index, migration 0033 renames the later column of each such pair, by creation time, to "<name> 2", "<name> 3" and so on. It skips any name already taken and writes a `status.updated` event for each rename.
- `StatusService` checks names the same way, so a clash returns `Invalid` before it reaches the index.

## Where a new task goes

A task created with no column goes to the first live Backlog column, even a hidden one. If there is none, it goes to the first visible live Not started column, then to the first visible live column. Lucas chose Backlog. A new task is an idea until someone moves it to Todo.

## Deleting a column moves its tasks

A delete names a target column. In one transaction, every task in the deleted column moves to the end of the target. That includes tasks in every project of the workspace, archived tasks too. Each move writes its own `task.moved` event, so each task's history shows it. Then the column gets `deleted_at`. Nobody can delete the last live column or the last live Done column.

## The migration

Migration 0033 rebuilds `statuses`, because SQLite can't drop a `UNIQUE` or change a `CHECK` in place. It follows 0006 and 0015:

- It sets `PRAGMA defer_foreign_keys = ON` and copies the rows aside. Then it drops the table, creates it again and copies the rows back, changing only `waiting` to `started`.
- It dies if the row counts differ. The foreign keys are checked at commit, so a task left without its column rolls the whole run back.
- It adds a plain index on `(workspace_id, position)`, because the partial index can't serve reads that include deleted columns.
- It leaves `updated_at` alone, as 0024 did, because the migration isn't anyone's edit.
- Its events carry the command id `migration:0033_custom_columns`, so Recent activity leaves them out.

There is no down migration: Cello's migrations only go forward. A backup runs before every migration, and `cello restore` brings the board back from it.
