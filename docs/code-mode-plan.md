# Coding mode (ROADMAP item 7: Mempengy Code)

A second mode beside Work. It is an app-wide switch (Work or Code, like Claude Desktop): each mode has its own chats and projects, and both share the same workspaces. It is a preset of the existing harness plus a few new tools, not a second harness. A code project and its chats must have a linked folder.

## Status (updated 20 Dec 2026)

| Done | Notes |
|---|---|
| Mode plumbing | `threads.mode` and `projects.mode`, app-wide switch, per-mode sidebar and starters, `agentKey` includes mode, `codingPrompt` |
| Search | `search`, `find_files` and `ast_search` behind `SearchService`; ripgrep bundled through `@vscode/ripgrep` (Node fallback), ast-grep bundled through `@ast-grep/cli` |
| Editing | `multi_edit`, read-before-write stale guard, no writes inside `.git`, sensitive files (`.env`, workflows, `package.json`, `.pengy/`) ask in Edits mode |
| Git | Read tools (`git_status`, `git_diff`, `git_log`, `git_show`, `git_blame`); gated write tools `git_add`, `git_commit`, `git_switch` (hooks off, no push, reset or force) |
| Verify loop | `run_checks` (detected or `.pengy/checks.json`); a bracketed type or syntax note on the edited file after every edit (project `tsc` or Python syntax, in the sandbox) |
| Permissions | Per-project command allowlist ("Always allow `npm test`"), plan mode with `exit_plan` approval, code projects with chats cannot be deleted |
| Artifacts | Kept in code chats (docs, flows, mermaid, Word and Excel), so the agent can write design docs and reports |
| Models | One chat model for Work and Code (the earlier separate Code model was removed). Settings → Models has helper models: code reading and review (explorer, reviewer), web research (researcher) and quick tasks (titles; summaries when the window is as large as the chat's). Each falls back to the chat model, and runs at the model's default variant |
| Code navigation | `symbols`, `definition`, `references` from language servers over a small JSON-RPC client: TypeScript through TypeScript 7's own `tsc --lsp --stdio` (no new dependency), Python through pyright or pylsp when installed. Servers run in the sandbox with no network, start on first use, stop after 5 idle minutes, and are told about files changed on disk (via git) before each question |
| Context | `CLAUDE.md` is read when there is no `AGENTS.md`; a small repo map (languages, folders, notable files, tests) is added to the code prompt; `propose_instructions` adds one approved line to the instructions file under its own heading; a huge tool result is checked to reach the model as a preview |
| Network and builds | With network off, commands can still reach package registries (npm, PyPI, Maven, Gradle, Go, Cargo, RubyGems) through a loopback proxy that tunnels HTTPS to those hosts only (Settings → Advanced); `bash` takes `timeout_sec` up to 600; 8 background jobs per chat |
| UI | Branch badge with a worktree marker; a Changes tab (summary, line counts, diffs) opened from the badge; line counts in change lists; terminal-style cards for shell calls; a detected dev-server port with an Open button in Background tasks |

**Left:** a real end-to-end run with a model, harness profiles per model, hypergrep graph tools (only if its folder writes are fixed), the viewer and editor split experiment, the ACP spike, third-party notices, packaging (unpack the ripgrep binary from the asar, and ship the TypeScript native binary for navigation). Not built: language servers for Python bundled with the app, symbol rename, network rules for other hosts, a stand-alone staged/unstaged split in the Changes tab.

## Already in place

| Need | Where |
|---|---|
| Agent loop, todos, subagents, summarization | `deepagents`, `src/main/agent/agent-factory.ts` |
| File tools confined to the workspace; `/.git/**` writes denied | `FilesystemBackend` (virtual mode) |
| Sandboxed shell, network and unsandboxed escalation | `agent/tools/shell-tools.ts`, `sandbox/` |
| Long-running processes | `jobs.ts`, `agent/tools/job-tools.ts` |
| Per-turn diffs and rewind without a `.git` | `snapshots.ts`, `TurnDiffTab` |
| Approval modes | `agent/permissions.ts` |
| Projects with a linked folder, instructions, MCP, skills, browser | `projects.ts` and others |

## Mode plumbing

1. Add `mode: 'work' | 'code'` to the `threads` table (drizzle migration), `RunOptions`, `AgentBlueprint` and `agentKey`.
2. `modes.ts` picks the tool set by mode. Work keeps today's tools. Code gets all of them plus search, git, checks and plan tools; artifact, doc, flow and Office tools stay so the agent can write deliverables outside the repo.
3. `prompts.ts` gets a `codingPrompt`: plan, edit, verify; minimal diffs; honest reporting; repo files with `write_file`, other deliverables as artifacts.
4. `interruptFor(mode, ..., allowed)` covers the code tools (git writes, `run_checks`, file edits) and honors the per-project allowlist.
5. Worktree per thread when the project folder is a git repo (decision below; not built).

## Search: pluggable backend, hypergrep preferred, ripgrep fallback

Hypergrep (Rust daemon: indexed text search, live code graph, compressed results) is the preferred backend. Its benchmarks (about 87% fewer tokens) are self-reported and the project is very young, so it is never the only path.

- `SearchBackend` interface: `text`, `files`, and optional `symbols`, `callers`, `impact`. The agent sees stable tools (`search`, `find_symbol`, `callers`) whatever the backend.
- **Bundled** in the app, arm64 and x64, signed and notarized with the app. Pin a version and record its checksum. Build or fetch it in the release script; update it on our release cadence.
- A `SearchService` in main owns the daemon: start per workspace on first use, stop on idle and on quit, restart on crash. The index lives in app data (like `snapshots/`), never in the user's folder.
- The daemon runs read-only on the workspace, with no network, under the same sandbox profile family as shell commands. It honors `.gitignore` and the file tools' ignore rules.
- Freshness: refresh after every agent edit and on file-watch events. If the index is stale, unhealthy or times out, that call falls back to ripgrep. Ripgrep is also bundled (small) so the fallback needs no install.
- Graph tools register only while hypergrep is healthy for that workspace.
- Do not run hypergrep's agent setup scripts (they write Claude Code, Cursor and other configs). Integrate through our own tool layer.
- Setting: "Use hypergrep" (default on once benchmarked; off until then). Kill switch in Advanced settings.
- Benchmark before default-on: token use, latency and task success against ripgrep on 3 or 4 repos, including a large one, as a `scripts/test-*.ts` style script. **Script written and run on 3 repos** (`scripts/eval-search.ts`, hypergrep through `PENGY_HYPERGREP`). Plain text search, one process per query: hypergrep was not faster than ripgrep (19 vs 12 ms on a 335-file repo, 36 vs 31 on a 1500-file one, 60 vs 55 on a 3300-file one) and gave the same answer size on the first two; on the largest it found 69% of the files the plain walk finds, cause not yet found. Its token savings are claimed for structural and layered modes (`-s`, `--layer`), which this run did not test. Findings that change the plan: it writes `.hypergrep/` into the folder it searches and appends it to that folder's `.gitignore`, and it has no `-i`, `-F`, `-g` or `-n` flags and prints absolute paths. Bundling it as a drop-in text backend is not worth it; its value would be the graph and structural tools, and the folder writes would need a fix or a sandbox first. Not measured: task success.

## Code intelligence (LSP)

Native LSP with diagnostics after edits is now common in other harnesses. Vendor and CircleCI measurements show fewer tokens than grep and read (the larger figures are self-published, input tokens only). Hypergrep's graph covers some of this, but diagnostics need a language server.

- Add `symbols`, `definition`, `references` and `diagnostics` to the `SearchBackend` interface, backed by language servers when available and by hypergrep or tree-sitter otherwise.
- Return diagnostics in the `edit_file` and `multi_edit` result, so the agent sees breakage right away. **Built a first version without language servers:** TypeScript 7 is the native compiler with no JS language-service API, so the edit result gets the edited file's problems from a sandboxed run of the project's own `tsc`, or `py_compile` for Python. It runs only where the chat may run commands unasked, and is skipped for projects whose check takes over 15 seconds. Symbols, definition and references still need real servers.
- Start with TypeScript and Python. Servers run in the same sandbox profile as the search daemon.
- Before committing to bundling language servers, test on one of our own repos. No independent benchmark of post-edit diagnostics was found.

## Harness profiles and evals

- Research shows the best harness design depends on the model. Extend the per-model variant (`variantOf`) into a harness profile: tool set, edit tool, planning, output caps and context limits.
- Tool design is tested, not guessed: cap and shape tool output, write precise descriptions, and add an eval script that runs a fixed task set and records success and tokens. The hypergrep benchmark uses the same script.
- Experiment, behind a profile flag and not as the default: a viewer and editor subagent split (one paper reports +2.1% on SWE-bench Verified and 17.9% lower cost).

## Other tools

- **Edit quality:** fail loudly on non-unique or stale matches; `multi_edit` (atomic, several edits per file); read-before-write guard so a user edit during a run is never overwritten.
- **Git:** read tools `git_status`, `git_diff`, `git_log`, `git_show`, `git_blame`; gated write tools `git_add`, `git_commit`, `git_switch` (done). Push and PR go through `gh` in the shell, behind approval and `network: true`.
- **Verification loop:** project-level test, lint and typecheck commands (auto-detected from `package.json`, `pyproject.toml` and similar); `run_checks` tool that runs them in the sandbox and returns parsed failures; prompt rule to run checks after edits and not claim done while they fail; dev-server job with a detected port that the browser pane can open.
- **Permissions:** command allowlist by prefix, stored per project (done); plan mode (done: per-chat toggle, a guard refuses changing tools, `exit_plan` asks through the question card); network limited to package registries (not built); higher job limit and `bash` timeout for builds (not built).
- **Safety (from the auto-mode critiques):** keep the deterministic sandbox as the main control; a model classifier is at most an extra layer. Path rules apply to every file write, not only shell commands, because file edits can bypass a shell-focused check (done). Never let an approval answer add or remove allow or deny rules; rules change only in Settings. Tool output stays untrusted data; consider a cheap injection screen for web and MCP results later.
- **Context:** auto-load `AGENTS.md` or `CLAUDE.md` plus a small repo map. Let the agent propose additions to project instructions, with approval (like `memory_save`). Check that summarization and spilling cope with big search and test output.
- **Subagents:** `explorer` (read-only, cheap model) and `reviewer`, next to `researcher`. Allow several to run in the background in parallel, each in its own worktree when they write files (this is what makes worktrees worth offering).
- **Later:** Agent Control Protocol is shipping in several harnesses; spike it with roadmap item 3 (remote workspace) and for editors hosting the agent.

## UI

App-wide Work and Code switch in the sidebar. Code layout: branch badge in the header (done), uncommitted changes against HEAD at the top of the Files tab (done, reuses `DiffView`), jobs tab. Not built: a dedicated Changes tab, per-file line counts, terminal-style tool cards, a worktree badge.

## Order

1. Mode plumbing (thread field, key, prompt, tool filter). Shippable alone.
2. `SearchBackend` with ripgrep (bundled), plus `multi_edit` and the stale-file guard.
3. Eval script (fixed task set, success and tokens), then hypergrep: bundling and signing, `SearchService` lifecycle, index freshness, fallback, benchmark, then default-on.
4. LSP for TypeScript and Python: symbols, references, and diagnostics in edit results. Test on one of our repos first.
5. Git read tools, then worktree isolation.
6. `run_checks` and project config; verify-loop prompt rules.
7. Plan mode, allowlist permissions and the file-write path rules.
8. Harness profiles per model.
9. Code UI.
10. Parallel background subagents in worktrees; viewer and editor split experiment; ACP spike.

## Open decisions

- Worktrees: opt-in per thread (toggle at creation, default off). Offer it when another running thread uses the same folder. Snapshots already give undo, and a worktree costs disk and dependency installs.
- Models (Settings → Models, built): one chat model, plus three optional helper models (explore and review, research, quick tasks). Empty means the chat model; a helper that cannot be built (no key, removed) also falls back to it.
- ROADMAP item 3 (remote workspace): route all file, shell and search calls through one backend interface now, so a remote backend can replace it later. `SandboxProvider` is already close to that.
- Hypergrep license: MIT allows bundling. Before shipping, check the repo's LICENSE file (not only the README badge) and its dependencies' licenses, include the copyright and license text in the app's third-party notices, and do the same for ripgrep.
