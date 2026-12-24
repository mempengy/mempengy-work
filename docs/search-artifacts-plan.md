# Plan: find artifacts and files from search

Status: built on branch `feat/search-artifacts`. Written 2026-12-24. File search covers all projects.

## Goal

⌘K finds chats, projects and commands today. Add two groups:

- **Artifacts** from every chat, matched on title and on text.
- **Files** from the chats' folders, matched on file name only.

Picking a result opens it in the right pane of the chat it belongs to.

Out of scope: searching inside files, searching past artifact versions and comments, and an agent tool for search. Artifact tools stay limited to their own chat.

## What exists

- `SearchDialog.tsx` builds its rows in the window. Message search runs in the main process (`threads:search`, then `TranscriptStore.search`) against the `items_fts` table.
- Artifacts are rows in the `artifacts` table. `markdown` holds the text, and for an Office file a text rendering of it.
- `RipgrepBackend.files` lists a folder without blocking the app. `listTree` blocks and stops at 500 entries, so search cannot use it.

## Decisions taken in this plan

| Question                   | Choice                                                                                                | Why                                                           |
| -------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Which text is searched     | `doc` and `office` artifacts. `flow`, `a2ui` and `html` match on title only                           | Their text is source code or JSON, so snippets would be noise |
| Which chats                | The current mode (work or code), without side chats and member chats                                  | Same as chat search                                           |
| Which folders              | Every project folder and added folder in the current mode, and the folders of chats without a project | Matches artifacts, which are found across chats               |
| Where the dialog puts them | Actions, Chats, Artifacts, Files, Projects, at most 8 artifacts and 8 files                           | Keeps the list short                                          |

## Step 1: artifact search

1. Add a custom migration (`npm run db:migration`) that creates `artifacts_fts(title, body)` with FTS5, using the same tokenizer as `items_fts`. The row id is the artifact id.
2. Add insert, update (of `title`, `markdown` and `kind`) and delete triggers. `body` is empty for `flow`, `a2ui` and `html`. Fill the table from the existing rows.
3. Add `artifacts_fts` to `NOT_EXPORTED` in `transfer/format.ts`.
4. Add `ArtifactReader.search(query, mode, limit)`. It joins `artifacts` and `threads`, applies `listed()`, ranks title matches above body matches, and returns the thread id, artifact id, kind, format, title and snippet. Filter by mode in the query, so the limit is not used up by the other mode.
5. Move the word-to-`MATCH` code out of `TranscriptStore.search` so both searches use it.
6. Add the `artifacts:search` channel.

Autosave updates `markdown` often, and each update indexes that artifact again. Measure it with a large document before you accept the triggers.

## Step 2: file name search

1. Add `files:search(query, mode, currentThreadId)` to the main process.
2. Collect the folders from the project store and remove duplicates. Skip worktrees and missing folders.
3. List each folder with `RipgrepBackend.files`. It returns at most 500 files, so add a way to list more for this use. Keep the lists in memory for about 30 seconds, so typing does not list the folders again.
4. Match each word of the query anywhere in the file name, ignoring case. `matchesWords` is not enough: it would not find `SearchDialog.tsx` from "dialog".
5. Rank the current chat's folders first, then names that start with the query, then newer files.
6. Return the path in the form a `file` tab expects (relative in the main folder, absolute in an added folder), plus the chat to open it in.

Ripgrep leaves out files that `.gitignore` names. The Files tab shows them. This is acceptable for a first version.

## Step 3: the dialog

1. Add the two groups and their names to the dialog's copy. An artifact row shows its kind icon, title, snippet and chat name. A file row shows its name and folder.
2. Ask for artifacts and files with the same delay and late-answer check as message search. Show each group when its answer arrives.
3. To open an artifact: `selectThread`, then `openTab` and `setPane`, as `ArtifactLink` does. Check that the tab survives while the chat's artifact list is still loading.
4. To open a file: use the current chat if the file is in its folders. If not, use the latest chat of its project, or start one, as project rows do now.
5. Add artifact and file results to the fake API in `src/renderer/src/dev`.

## Tests

- Artifact search: title match, body match, prefix, accents, rename, edit, delete, deleted chat, hidden chat kinds, mode filter, no body match for `html`.
- Migration: existing artifacts are searchable after the upgrade.
- File search: added folders, duplicate folders, missing folder, ignored files, ranking, path form.
- In the app: open a result of each kind from a different chat.

Run `npm run format`, `npm run lint`, `npm run typecheck` and `npm test`.

## Order

Step 1 with the artifact half of step 3 is useful alone and can land first. Step 2 follows.

## Open questions

- A forked chat has copies of its artifacts, so results can repeat. The chat name tells them apart. Should copies be merged?
