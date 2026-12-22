# Multiple folders per project

Status: built (21 Dec 2026). Not yet tried: a run with a real model, and the folder dialogs in the packaged app.

Differences from the plan below:
- The folders are one list in the project dialog, main first. The column is `projects.extra_folders`.
- The path resolver is a small `agent/roots.ts` that picks the folder; the two `inWorkspace` functions were not merged.
- Turns also record which folder was the main one, so "Set as main" does not break rewind.
- `ChangesTab` lists every folder's changes in one list; the branch badge and counts are the main folder's.
- Project skills, `.pengy/` and the settings pages for instructions and skills follow the main folder only.

## Model

A project has one **main folder** (today's `folderPath`) and any number of **added folders**.

- The main folder stays the workspace root: relative paths, the shell's working directory, `.pengy/`, project skills and workers all use it. Single-folder projects behave exactly as now.
- Added folders are read and write, and the agent addresses them by their **real absolute path**, so one path works in the file tools and in `bash`.
- Applies to Work and Code. A Code project still needs a main folder. A Work project with no main folder keeps app storage as its root and may still add folders.
- Refused: a folder that is inside, or contains, another folder of the project (checked after `realpath`), and anything under app data or the sandbox's denied read paths.
- A missing added folder is skipped with a notice to the user and the agent. A missing main folder still stops the chat, as now.

Not chosen: mounting every folder under a name (`/api/...`, `/web/...`). It changes paths for every existing project and gives `bash` and the file tools different paths.

## Phase 1: data, file access, sandbox

1. **Schema.** Add `projects.extra_folders` (JSON list, default `[]`) with a drizzle migration. `folder_path` is unchanged, so there is no data migration.
2. **Types.** `extraFolders: string[]` on `ProjectInfo` and `ProjectPatch`, on `projects:create` and in `fakeBackend.ts`.
3. **One resolver.** Add `ProjectStore.rootsOf(threadId): { main, extra[] }`. Extend `inWorkspace` in `agent/workspace-path.ts` to take these roots and return the owning root with the real path, keeping the symlink and `.git` checks per root. `agent/tools/doc-tools.ts` has a second `inWorkspace`: fold it into this one.
4. **Run options.** Pass the added folders beside `workspace` in `RunOptions`, the tool `configurable`, `AgentBlueprint` and `agentKey`, so changing folders rebuilds the agent.
5. **File tools.** In `backendFor`, add one `CompositeBackend` route per added folder, keyed by its absolute path, each a `GuardedFilesystemBackend`. Add a `.git` write deny for each. Routing by long prefixes looks fine in the deepagents source, but test `ls`, `glob` and `grep` first: a search from `/` also walks every route.
6. **Sandbox.** Put added folders in `SandboxPolicy.extraWritePaths` (the field exists). The Seatbelt profile denies `.git` writes only under the workspace, so **extend that deny to every added folder**. Otherwise a sandboxed command could rewrite their history or plant a hook.
7. **Prompt.** List the folders and how to address them in `systemPrompt` and `codingPrompt`.

## Phase 2: UI

- `ProjectDialog`: main folder as now, plus a list of added folders with add, remove and "Set as main".
- `FilesTab` and `listTree`: one collapsible root per folder. `files:read`, `files:open` and `files:reveal` accept paths in any root.
- Show the folder count on the project chip and in the sidebar.

## Phase 3: history and diffs

This must ship with phase 1 in the same release, or rewind would silently leave added folders unrestored.

- `snapshots.ts` already keys its shadow repo by folder. Store turn trees per folder instead of one `start`/`end` pair, and keep reading the old shape.
- Rewind, revert and `TurnDiffTab` cover every folder, grouped by folder.
- `ChangeTracker` records and lists changes across roots.

## Phase 4: coding tools

| Tool | Change |
|---|---|
| `search`, `find_files`, `ast_search` | Search the main folder by default; `path` may name an added folder. Say in the prompt that other folders need `path` |
| `git_*`, `GitBadge`, `ChangesTab` | Optional `folder` argument; UI shows one group per repository |
| `run_checks` | Detect checks per folder; optional `folder` argument |
| Language servers, edit diagnostics | Use the folder that owns the file |
| Repo map, `AGENTS.md`/`CLAUDE.md` | Include each folder, with a shared size cap |
| `multi_edit`, `read_document`, Office tools | Follow the shared resolver |

Also check that the sensitive-file approvals (`.env`, `package.json`, workflows) and the read-before-write and dedupe guards work with absolute paths.

## Workers

A worker gets a worktree of the main folder only. Added folders are **read-only** to workers, because writing to the user's real checkout would break their isolation. Worktrees for several repositories can come later.

## Tests

- `tests/`: resolver (outside paths, symlink escape, nesting, `.git` in each root), Seatbelt profile text, rewind across two folders, old turn-tree shape.
- Extend `scripts/test-projects.ts` for the new column and `scripts/test-sandbox.ts` for writes to an added folder.
- One end-to-end run with a model on two repositories.

## Out of scope

Per-folder read-only setting, per-folder skills or `.pengy/checks.json` merging beyond the above, multi-repository workers, one chat spanning several projects.
