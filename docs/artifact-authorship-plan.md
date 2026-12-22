# Plan: creation time, last modified time and author on artifacts

Status: implemented.

Applies to every artifact kind: Docs, Flows, Visuals, Canvases, Slides and Sheets.

## What exists today

- `artifacts.updated_at` already records the last change.
- `artifacts.actor` already records who made the current text: `user`, `persona` or `member:<thread id>`.
- There is no creation time and no author.

## Rules

| Field | Meaning | Set when |
| --- | --- | --- |
| Created | When the artifact was made | Once, on insert |
| Author | Who it is by | Once, on create. The create call decides |
| Edited | Last change to content or name | Every write |
| Edited by | Who made that change | Every write, from whoever made the call |

- The five create tools (`artifact_create`, `flow_create`, `a2ui_create`, `html_create`, `office_create`) take an optional `author`: `"user"` or the name of an expert in this chat. Omitted means the caller.
- An unknown name is refused, and the error lists the valid names.
- Edit tools take no `author`. "Edited by" always comes from the caller, so a model cannot credit its edit to someone else.
- Artifacts the user makes from the Artifacts tab are by the user.
- Filling an empty placeholder with a create call takes the author from that call. `replace: true` on a written artifact keeps the original author and creation time.
- Renaming counts as an edit. Comments do not.

## Names

- `user` shows as "You".
- `persona` shows the current persona name.
- Experts: store a copy of the name (`author_name`, `editor_name`) at write time. A forked or imported chat may not have the expert any more, and the UI would show "Member".

## Data

- Migration: add `created_at`, `author`, `author_name`, `editor` and `editor_name` to `artifacts`. `actor` still records who wrote the current text, so a rename sets `editor` only.
- Backfill `author` from the lowest version-1 row in `artifact_versions`, else from `actor`. If history was pruned past version 1, leave it empty.
- Backfill `created_at` from `updated_at` only for artifacts at version 1 with no history. Otherwise leave it empty, and the UI hides "Created". The true time was never stored.
- `copyThread`, export and import copy whole rows, so the new columns should carry over. Test with an archive made before the migration.

## Fix first: Slides and Sheets credit agent edits to the user

Found by reading the code, not reproduced.

When a deck is open, `PptxPane` saves after merging an agent change. That goes through `artifacts:saveBytes`, which always sets `actor = 'user'`. `XlsxPane` has the same path through autosave. "Edited by" would be wrong after most agent edits to an open file.

Fix: the pane marks a save that only carries the agent's change, and the store writes the bytes without changing `actor`, `updated_at` or `user_edited`.

Also check that opening a flow or a document does not save by itself (auto layout, markdown normalising) and record "Edited by you".

## Steps

1. Fix the Office save attribution.
2. Schema, migration and backfill.
3. `ArtifactStore`: set the fields in `create`, `createOffice`, `write`, `writeOffice`, `save`, `saveBytes`, `rename`. `restore` goes through `write`.
4. `author` argument on the create tools. Add author to `artifact_read` and `artifact_list` output.
5. Add the fields to `Artifact` and `ArtifactSummary` in `shared/ipc.ts`.
6. One `ArtifactMeta` component, used by each viewer and by the Artifacts tab cards.
7. Tests in `scripts/test-artifacts.ts`: defaults, explicit author, unknown author, backfill, fork, agent save on an open Office file.

## UI

| Surface | Place |
| --- | --- |
| Docs | Byline at the top of the page column, under the title |
| Visuals, Canvases | Right side of the existing toolbar row (replaces the bare `v3`) |
| Flows, Slides, Sheets | A thin status bar under the editor. The flow toolbar has no room |
| Artifacts tab cards | "Edited 5 min ago · Budget analyst" |

Clicking the line opens a small popover with full dates, author, last editor and version. In narrow panes the line shortens to author and edited time.

## Out of scope

- A list of all contributors. Version history is pruned, so it would be incomplete.
- Writing author and dates into exported files (Office `docProps/core.xml`, Markdown front matter).
