# Built-in skills

Plan, 2026-12-23. Built the same day, with one first skill, `create-skill`. Built-ins are on by default and a skill of the same name overrides them. The sections below describe the code as it was before.

## Goal

Ship skills with the app, in a folder of the repository. They work on a new install, update with the app, and obey the same sandbox rules as other skills.

## Assessment

It is a small change. The skill system already handles several sources (`user`, `github`, `project`, `plugin`), mounts them at `/skills/<kind>/`, and copies the enabled ones to `shared/skills` so that sandboxed commands can run their scripts. A `builtin` source fits the same pattern. The sandbox profile does not need to change.

Two problems in the current code affect built-ins and need a fix first (steps 1 and 2).

## Where the folder goes

```
skills/                      # top level, beside drizzle/
  <name>/
    SKILL.md                 # frontmatter: name (same as the folder), description
    scripts/                 # optional
    references/              # optional
```

`electron-builder.yml`:

```yaml
extraResources:
  - from: skills
    to: skills
```

This goes in the top-level `extraResources` list. `mac.extraResources` already exists, so check that the macOS build ends up with both `Resources/bin` and `Resources/skills`.

Path at run time: `process.resourcesPath/skills` when packaged, and the repository's `skills/` in development. Pass it in from boot so that tests and scripts can give their own folder.

Do not put the folder in `app.asar`. A shell cannot read inside the archive, and the copy step uses `cpSync`, which I do not trust to read from it.

## How a command reaches a script

```
Resources/skills/<name>            (shipped, never run from here)
   │  SkillMirror.sync
   ▼
<data>/shared/skills/builtin/<name>   = $PENGY_SKILLS/builtin/<name>
```

The file tools read `/skills/builtin/<name>/SKILL.md`. The shell uses `$PENGY_SKILLS/builtin/<name>/...`. `SKILL_SHELL_NOTE` already describes that rewrite, so the prompt needs no change.

The shell could read `Resources` directly, but the copy is still the better choice: one path rule for every skill, and a command approved to run without the sandbox cannot alter the signed app bundle through `$PENGY_SKILLS`.

## Sandboxing

| Concern | Position |
| --- | --- |
| Read | `shared/` is readable. `private/` stays hidden. |
| Write from the shell | The copy is outside every workspace and write path, so Seatbelt refuses. One exception: a user who picks an ancestor of the app data folder as the workspace. That is true today for all skills. |
| Write from the file tools | Needs step 1. The route must be read-only. |
| Network | Denied as for any command. Scripts must work offline, or ask for network through the normal approval. |
| Approvals | A built-in script gets no extra trust. Running it follows the chat's permission mode. Do not add built-in scripts to an allowlist. |
| Unsandboxed, and platforms without Seatbelt | A command can write to the copy. `sync` restores it when size or time differs, which catches accidents but not a deliberate edit. Linux and Windows have no sandbox yet (see `cross-platform-plan.md`). |
| Caches | Scripts write to the working folder or `TMPDIR`, never beside themselves. |

**Script runtimes.** A script can only rely on what the user's machine has. I found no code that loads the login shell's `PATH`, so an app started from Finder likely sees only the system folders: no `node`, and `python3` only with Apple's command line tools. Start with instruction-only skills that use the app's own tools. If a skill needs a script, write it for `/bin/sh`, or settle the runtime question first. Call scripts through their interpreter (`sh x.sh`): the copy's change check ignores file modes.

## Steps

### 1. Make skill routes read-only (existing gap)

`backendFor` in `agent-factory.ts` mounts `/skills/user/` and `/skills/plugins/` with a plain `FilesystemBackend`, which can write. `/skills/...` is not a sensitive path, so `write_file` there is allowed without a card in the `edits` and `auto` modes (from reading `policy.ts`; not reproduced). A prompt injection could plant text that every later chat loads.

Use `GuardedFilesystemBackend` with `readOnly: true` for all skill routes, with its own refusal message (the current one talks about background workers). Note that this stops the agent from editing user skills through these paths, which may be in use.

The guarded backend also shortens unpaged reads of files over 300 lines. Keep each `SKILL.md` under that.

### 2. Refresh the skill list in existing chats (existing bug)

`deepagents` reads the skill list once per thread and keeps it in the checkpoint. I reproduced this: a second run on the same thread with different sources still listed only the first skill. So after an app update, old chats would keep the old list, and could point at a built-in that was renamed or removed.

Send `skillsMetadata: null` with each new user turn (the library's documented way to reload). Test: two runs on one thread with different sources.

### 3. Add the source

- `skills-library.ts`: `BUILTIN_SKILLS_ROUTE = '/skills/builtin/'`, a `builtinDir` on `SkillHost`, scan it in `list()`, and put it **first** in `sources()`. Later sources win, so a user, plugin or project skill of the same name overrides a built-in.
- `pathOf` / `read`: allow reading `builtin:<name>`; refuse `remove`.
- `boot/extensions.ts`: pass the folder, and add `builtin` to the `SkillMirror` origins.
- `agent-factory.ts`: mount the route, read-only.
- `shared/ipc/plugins.ts`: add `'builtin'` to `SkillInfo`.

### 4. Settings and commands

A "Built in" group in `settings/skills.tsx`, with on/off switches and no remove button. Copy goes in the theme's `copy/en/settings.ts`. When another skill overrides a built-in, show only the winner in the `/` menu.

### 5. Package and check

- Add the `extraResources` entry and one first skill.
- Tests: every folder in `skills/` has a header whose name matches the folder, is under 300 lines, has no links and is inside the size limits.
- Extend `scripts/test-skills.ts` for order, override, disable, refused removal and refused writes.
- Build a packaged app and confirm that a sandboxed command can run `$PENGY_SKILLS/builtin/<name>` and cannot write there.

## Decisions to make

1. **Which skills ship first?** This sets whether the runtime question matters now. I suggest one or two instruction-only skills.
2. **On or off by default?** I suggest on. Every enabled skill adds its name and description to each system prompt, so keep the set small.
3. **May a project skill override a built-in?** It can today for user skills. A cloned repository could replace a trusted-looking built-in with its own text. I suggest keeping the override for consistency and showing the source in the list.

## Not in scope

The `explorer` and `reviewer` helpers get no skills today, and this plan does not change that. Office and image tools do not resolve `/skills/` paths as far as I checked, so a skill that ships a template file would need that first.
