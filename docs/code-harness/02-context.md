# B · Prompts and reads

Use the [common instructions](../code-harness-implementation-plan.md). For model-visible assertions use the `Probe` in `tests/main/profiles.test.ts` or the scripted `harness` in `tests/main/agent-run.test.ts`. The latter needs an explicit Code mode override. Keep test assertions on observable behavior and key phrases, avoiding full prompt snapshots.

### B1 Correct misleading tool guidance

**Needs** A2. **Edit** `agent/prompts.ts`, `agent/guarded-backend.ts`, `contrib/lsp/shared.ts`, `src/shared/contrib.ts` and `src/shared/policy.ts`. **Test** `profiles, lsp, edit-tools, tool-groups` and architecture.

1. Find the hidden `grep` and `glob` in `agent/agent-factory.ts` and the registered names in `contrib/lsp/tools.ts`. Remove the hidden tools from the Code path example. Remove the hard-coded `symbols(...)` hint in capped reads. Retain total, shown lines and the offset/limit remedy.
2. Add optional `codeHint?: string` to `ContribTool` and the policy entry. Follow `forReview` through the registry. Give each navigation tool its own short hint about when to use it. Key by the real registry name, for example `lsp_references` for callers before changing a signature. Do not name the feature inside core.
3. Test the actual tool list, hint metadata and capped read. Keep a generic search fallback and remove instructions to invoke bare `symbols`, `definition` or `references` as tools. Keep the Work path list unchanged.

**Done when** no stale names remain in Code guidance or large-file hints. B2 connects the registered hints to actual requests.

### B2 Build guidance from available capabilities

**Needs** B1. **Edit** `agent/agent-factory.ts`, `agent/prompts.ts`, `agent/helpers.ts`, `agent/subagents.ts` and `agent/tool-groups.ts`. **Test** `profiles, tool-groups, subagents, plan-mode, agent-run`.

1. Split `codingPrompt` into stable behavior and optional guidance. Keep paths, approvals, user instructions, report rules, artifact destinations, untrusted content and sandbox notes intact. Align planning with three or more steps or multiple tasks. Use the short task guidance in section 2 of the [proposal](../code-harness-plan.md).
2. Add a pure renderer taking visible names and available helpers. Include only applicable tool hints, in stable order. Render on the model request after filters using the installed middleware types. Avoid mutating cached prompt strings or accumulating sections. Apply per-role restrictions to helpers too. Keep the group catalog in the existing `use_tools` description and list only groups with eligible tools. Preserve loaded-group replay and execution guards.
3. Capture bound tools and system content for an ordinary chat, excluded navigation tool, restricted role, no-vision build, builder, explorer and a group before/after loading. Check absent helpers are never prescribed. Assert repeated identical requests have one copy of every hint. Check the Work prompt and tools separately.

**Done when** suggestions and bound tools agree for each scenario and filtering never grants a permission. Verify the provider request, since a correct static string alone cannot prove middleware order.

### B3 Resolve instructions for a target directory

**Needs** none. **Edit** new `agent/scoped-instructions.ts`. **Read** `src/main/instructions.ts`, `agent/roots.ts`, `agent/workspace-path.ts` and `agent/project-backend.ts`. **Test** `scoped-instructions` (new), `project-context`.

1. Export `resolveScopedInstructions` taking main root, added roots, path and target kind (file or directory). Return ordered records with root, relative directory, instruction path, content version, bounded text and truncation flag. Use `rootFor` first. Exclude root-level instructions already provided by `promptContext`, virtual routes, Git metadata and unrelated roots.
2. Walk existing ancestors only, shallowest first. Check the nearest existing parent for a new target and every candidate file before reading. Never follow a symlink out of the permitted root. Use `AGENTS.md` first and `CLAUDE.md` only if absent. Do not search home directories or scan siblings. Reuse `MAX_INSTRUCTIONS` as an aggregate upper bound for the new block. Prefer deeper guidance on overflow and label omitted paths.
3. Test a new nested file, directory listing, two conflicting siblings, a similarly prefixed added root, changed guidance, a read-only root, missing folders, oversized instructions and an escaping symlink. Keep root discovery and app settings unchanged.

**Done when** the resolver deterministically returns only applicable guidance and makes no writes. No agent wiring in this card.

### B4 Deliver local guidance before writing

**Needs** A3, B3. **Edit** `agent/scoped-instructions.ts`, `agent/agent-factory.ts` and `agent/helpers.ts`. **Test** `scoped-instructions, agent-run, plan-mode, delegation-gate`.

1. Add Code middleware for `ls`, `read_file` and file edits identified by `editedPath`. Append labeled directory guidance on successful reads. Use an explicit app-owned marker for the path and version. File contents and command output cannot create trusted markers. Project rules never override explicit user constraints or policy.
2. Use the current agent's visible message suffix for deduplication. On a direct edit with unseen applicable guidance, return a recoverable result containing the guidance before writing. Require a fresh model decision. Do not consume an approval as permission for a revised call. Guard against repeated deferrals when text was truncated. Keep ordinary denials authoritative.
3. Install on the lead and builder, and verify the guarded general-purpose helper cannot silently miss the same context. Cover same path twice, rule update, re-entry after compaction, refusal and retry, read-only root, plan mode and independent helper histories.

**Done when** the first unprepared write leaves bytes unchanged, a permitted retry succeeds once and unchanged visible instructions are not repeated. Document that generic shell commands do not offer reliable path discovery.

### B5 Require a known unchanged read

**Needs** A2 for factory tests. **Edit** `agent/file-stamps.ts`, `agent/read-dedup.ts`, `agent/agent-factory.ts`. **Test** `read-dedup, clear-results, edit-tools, profiles`.

1. Add a positive freshness query. Missing stamps, missing files and uncertain identity require a real read. Keep `staleMessage` semantics for new files. Ensure a newer stamp from a different range cannot validate earlier content after an external change. Associate read version with the particular result or invalidate older ranges when the version changes.
2. Pass the effective `keepRecent` from the profile into file deduplication. Respect `_summarizationEvent.cutoffIndex`, subtract the number of pending tool results from the retained count and treat zero slots as empty. Avoid `slice(-0)`. Match root, path, offset and limit. Reject errors, cleared previews and deduplication placeholders.
3. Test `forgetStamps()` with saved messages, another thread, range A then external edit then range B then A, a batch crossing the boundary and a keep count of two. Keep the ordinary unchanged case fast. Run existing artifact-read tests too.

**Done when** only a visible, matching read of a known version can replace a real call. A false negative costs a read and is preferable to stale context.

### B6 Check the final projection before omitting text

**Needs** B4, B5. **Edit** `agent/history-limits.ts`, `agent/read-dedup.ts`, `agent/scoped-instructions.ts` and `agent/agent-factory.ts` as needed. **Test** `read-dedup, clear-results, sub-compaction, tool-results, agent-run`.

1. Script a repeat read while the previous result is visible, then cause clearing or summarization immediately before the next model request. Assert that the model never receives only an “unchanged” pointer with no source. Repeat for local rules.
2. Prefer a conservative fix. If retention cannot be proven until after projection, keep the original successful result and shorten only the outgoing copy once its source is present. Do not duplicate disk reads in the final model hook. Preserve call IDs, content blocks, approval state and saved history.
3. Exercise forced and automatic compaction, parallel reads and changed instructions. Assert call/result adjacency and a single copy of every required rule in the projected context. Manual compaction itself must not run tools.

**Done when** a scripted model can recover the target text and applicable rule in every boundary case, without changing the saved transcript or mutating the workspace.
