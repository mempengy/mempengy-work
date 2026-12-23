# Plan: agent tools for plugins, skills and connectors

Status: built on 2026-12-23. Not yet tried with a real model in the app.

## Goal

A chat can list, add and remove skills, plugin marketplaces, plugins and MCP connectors. The agent does what Settings does today, within the permissions below. It cannot change the permission matrix.

## What exists

| Area | Code | Reused for the tools |
|---|---|---|
| Marketplaces and plugins | `PluginManager` (`src/main/plugins/manager.ts`) | All of it. `inspect` then `install(key, fingerprint)` already ties an install to what was reviewed. |
| Skills | `SkillStore` (`src/main/skills.ts`, `skills-library.ts`, `skills-github.ts`) | `list`, `read`, `create`, `toggle`, `remove`, `previewGithub`, `installGithub`. |
| Connectors | `McpManager` (`src/main/agent/mcp.ts`) | `configured`, `save`, `remove`. |
| Permissions | `MATRIX` in `src/shared/policy.ts` | Gets two new rows. It stays a constant in code. |

The settings screens call these through `src/main/ipc/extensions.ts`, so the tools are a second caller of the same methods.

## Permission matrix

Two new effects in `src/shared/policy.ts`, next to the existing `read`:

| Effect | Covers | Ask mode | Edits mode | Auto mode | Plan mode |
|---|---|---|---|---|---|
| `read` (exists) | List, read a skill, preview a skill or plugin | allow | allow | allow | allow |
| `customize` (new) | Write a skill, enable or disable anything installed, refresh a marketplace | ask | ask | allow | deny |
| `install` (new) | Add a GitHub skill, plugin, marketplace or connector; remove any of them or a skill | ask | ask | **ask** | deny |

Why they differ:

- **`customize` follows `persist`**, the row for saving to memory. The content is on the card or already installed, and it can be undone. In `auto` mode the agent can already write a project skill with `write_file`.
- **`install` always asks.** It brings in other people's instructions or programs, and a command connector runs outside the sandbox. Removing deletes files that may not be recoverable.
- **Nothing is refused outright** outside plan mode. An action you never want is one you decline on the card.

A preview downloads from GitHub or a catalog into a staging folder and installs nothing, so it counts as reading.

## Other rules

1. Only a chat you talk to can use these tools. Sub-agents and workers are refused by the tool, with no card. Chats with a role, huddle members included, never see them.
2. The model never handles secrets. `connector_add` takes a name and an address or command, with no headers, environment values, tokens or client secrets. You add those in Settings.
3. The approval card shows what the app knows, not what the model says. For an install, the card reads the staged preview from the main process: skills, connectors with their commands or URLs, and warnings.
4. These cards offer Allow and Deny only. There is no edit box and no "always allow".

## Tools

A new tool group, `settings`, hidden until `use_tools` asks for it, in both chat types. New file: `src/main/agent/tools/settings-tools.ts`.

| Tool | Effect | Arguments | Does |
|---|---|---|---|
| `extensions_list` | read | `kind`: skills, plugins, marketplaces or connectors; `query` | Lists what is installed. For plugins, `query` also searches the catalogs. Names which env and header entries are set, never their values. |
| `skill_read` | read | `id` | The skill's `SKILL.md`. |
| `skill_preview` | read | `repo`, `ref`, `path` | Stages a GitHub skill and returns its key and fingerprint. |
| `skill_create` | customize | `name`, `description`, `body`, `scope` | Writes a new skill. |
| `skill_install` | install | `key`, `fingerprint` | Installs the previewed GitHub skill. |
| `skill_set` | customize | `id`, `enabled` | |
| `skill_remove` | install | `id` | |
| `plugin_inspect` | read | `key` | Stages a plugin and returns its contents and fingerprint. |
| `plugin_add` | install | `key`, `fingerprint` | Installs exactly what was inspected. |
| `plugin_set` | customize | `key`, `enabled` | |
| `plugin_remove` | install | `key` | |
| `marketplace_add` | install | `source` | |
| `marketplace_refresh` | customize | `name` | |
| `marketplace_remove` | install | `name` | |
| `connector_add` | install | `name`, `target` | |
| `connector_remove` | install | `name` | |

A tool has exactly one effect, so actions with different permissions are separate tools.

## Things handled

- **Project skills use the wrong folder.** `create`, `toggle`, `remove` and `read` now take the chat's folder, and refuse a skills folder that links out of the project.
- **Changes apply from the next turn.** The running agent keeps its tools and skills. Each tool result says so, so the model does not try to call a connector it just added.
- **Reload during a run.** Adding or removing a connector, or changing a plugin, calls `mcp.reload()`, which closes every client, including ones the current run is using. A run now holds the connections, and replaced ones close when no run holds any. This applies to changes made in Settings too.
- **Staged previews expire** after 15 minutes and do not survive a restart. A late approval fails with "review again", and the model inspects again.
- **Untrusted text.** Catalog and skill descriptions come from strangers. Tool results label them as data.
- **Sign-in.** A server address that turns the app away and offers a browser sign-in is saved as OAuth. A card under `connector_add` carries the Sign in button, or opens Connectors when the server needs a key.
- **Plugin connectors** can't be removed one by one. `connector_remove` returns the existing error, which names the plugin.

## Tests

- Policy: `customize` and `install` match the table above. Extend the matrix snapshot in `tests/shared/policy.test.ts`, and add both to the summary labels.
- Tools: a wrong fingerprint fails; `connector_add` has no secret fields; lists contain no secret values.
- Visibility: sub-agents, workers and roles do not get the group.
- By hand: each approval card, and an install approved after the preview expired.
