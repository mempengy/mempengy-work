# Improving the Code mode harness

Proposal only · Based on `c931e7ef` · Companion to the [Code mode plan](code-mode-plan.md) and [Orchestrator plan](orchestrator-plan.md)

For executable assignments, start with [the implementation runbook](code-harness-implementation-plan.md). Each assignment includes prerequisites, focused tests and a stopping point for a fresh coding session.

**Start with the evidence the agent uses to say it is done.** Today, a failing test can disappear from the check report, and a refused edit can count as progress. Fix those two paths first. Then give the model better information about the task, the files it is touching and the checks that still apply. That same information lets us avoid duplicate work.

Choose changes in order of **correctness and usefulness, elapsed time, then tokens**. A faster run that misses a caller loses. A smaller prompt that adds a round trip loses if quality is equal. Keep the current Deep Agents loop, the desktop permission model and the [feature boundaries](../ARCHITECTURE.md). Scope new behavior to Code, including its helpers. Test shared fixes in Work too.

## Delivery order

| Order | Change | Evidence needed to ship |
| --- | --- | --- |
| 1 | Unblock the eval runner and correct tool outcomes | Scripted failures stay visible from tool to transcript, including after delegation |
| 2 | Match prompts to tools and load local project rules | No unavailable tool recommendations or missed folder rules in fixtures |
| 3 | Track what was verified and guide one recovery attempt | More correct patches or fewer unsupported claims, with no extra calls on clean runs |
| 4 | Preserve evidence through compaction and improve navigation | Fewer missed callers and lost constraints on long tasks |
| 5 | Shorten the wait for checks, reads and helpers | Faster paired successes with the same verification coverage |
| 6 | Tune context and tool budgets by model | Fewer total tokens per success with quality and speed preserved |

**First pull request.** Add the two-check regression below and fix result identity in the check runner. This can ship without a model call or a change to the agent loop. Restore the eval CLI separately before comparing model behavior. Steps 1 and 2 can land independently. Step 3 supplies the state needed by steps 4 and 5. All thresholds are proposed starting points. No live-model improvement has been measured.

## 1. Make failures observable

### Restore the baseline

The [eval runner](../evals/code/run.ts) already drives `AgentService` in temporary repositories. Its [17 tasks](../evals/README.md) cover race conditions, misleading requests, multi-file edits, read-only answers and a 24k context. Reuse it.

On Node 26.15.1, listing the tasks failed before model selection. [Theme tokens](../src/themes/active-tokens.ts) import `tokens.css?raw` through the [OAuth page](../src/main/oauth-page.ts). Node cannot load that Vite asset. The same error blocked the delegation, eval runner, profile and tool group test files. Move the asset import to the desktop composition boundary and pass the rendered theme into the OAuth page. Verify that the packaged page still has its theme, the CLI lists all tasks and the scripted runner works without a key.

### Fix two reproducible errors

| Probe on the current checkout | Observed result | Required result |
| --- | --- | --- |
| Call [runChecks](../src/main/checks/run.ts) with two checks named `test`. Simulate Node exiting 1 and pytest exiting 0. Reverse the order. | Zero failures in the first order, two in the second. Results are keyed by display name. [Detection](../src/main/checks/detect.ts) can produce both names in one folder. | One failure either way, with the right command and output. Keep one result per check in declaration order. Preserve `only: ["test"]` as a filter selecting both. |
| Invoke [multi_edit](../src/main/agent/tools/edit-tools.ts) on a missing file. | The tool returned an error string inside a message with `status: success`. [Run notes](../src/main/agent/run-notes.ts) and the [stream normalizer](../src/main/agent/stream-normalizer.ts) use the status. | One failed call, zero changed files, no diagnostics, no reset of the loop counter and no review credit. |

Give each check a stable identity within a plan using root, source and declaration index. Return structured results alongside the short report. Keep **tool execution** separate from **what the command found**. A completed test run can report failed tests. A skipped test, timeout, cancellation, unavailable command or empty selection cannot establish a pass. Surface unknown names even in a partially valid selection. Keep each failing check's first actionable location ahead of long logs.

Normalize edit failures at the tool boundary. Preserve call IDs, metadata and error status through middleware. Handle legacy string errors only for known producers. A file whose first line says “Error” is valid data. Add cases to [checks](../tests/main/checks.test.ts), [edit tools](../tests/main/edit-tools.test.ts), [run notes](../tests/main/run-notes.test.ts) and [delegation](../tests/main/delegation-gate.test.ts). Confirm the UI, model and eval meter agree.

## 2. Tell each agent what it can actually do

The [coding prompt](../src/main/agent/prompts.ts) names `glob` and `grep` even though the [factory](../src/main/agent/agent-factory.ts) hides them. It suggests `symbols`, `definition` and `references`, while the [feature](../contrib/lsp/tools.ts) registers `lsp_symbols`, `lsp_definition` and `lsp_references`. The [large-file hint](../src/main/agent/guarded-backend.ts) also suggests `symbols`.

Follow [Pi's prompt builder](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/system-prompt.ts). Derive tool guidance from the final visible set, including framework tools, role filters, model exclusions, enabled features and loaded groups. Let features contribute short usage hints through their manifests. Keep capability names out of core conditionals. Generate deferred group descriptions from what can actually be loaded. Test the final provider request for the lead, builder, read-only helper, role-limited agent and a build without navigation tools.

Keep stable instructions on scope, paths, permissions, untrusted data and honest reporting. Move argument examples and recovery instructions to tool descriptions or relevant results. Use the existing `write_todos` threshold of three steps or multiple requests consistently. Test this shorter task guidance against the current prompt.

> For a question, trace the answer to the code and cite the relevant lines. Leave files unchanged. For a bug, identify the behavior that would fail before the fix. Reproduce it when practical. For an API change, check callers and tests. Preserve unrelated edits. Before finishing, inspect the diff and report what passed on the latest change, what failed and what remains unverified.

Apply this within the existing plan guard and explicit user instructions. A docs-only request gets a scope and link check. A behavior change deserves a regression test when the project supports it. A one-line fix with an existing reproducer needs no mandatory planning or helper call.

### Load instructions where they apply

[Prompt context](../src/main/agent/prompt-context.ts) reads each linked root's `AGENTS.md` or `CLAUDE.md` fallback under a shared character cap. Borrow [OpenCode's nested discovery](https://opencode.ai/docs/instructions/). When a read or listing enters a subtree, attach only unseen guidance between its own root and that path. For a direct write into a new area, reveal any unseen rules before mutation and let the model reconsider. Do the same for the builder.

Label each source with its directory. Apply the nearest applicable convention within that subtree, with `AGENTS.md` preferred per directory. Keep user constraints and permission policy authoritative. Confine real paths to the selected root and exclude spill and skill routes. Budget the added text, flag omissions and offer a targeted read. Deduplicate by path and content version only while visible. Test sibling folders with contradictory rules, a new file, an updated rule after compaction and a symlink leaving the workspace.

## 3. Tie verification to the change

Today the prompt asks for checks. Run notes use command keywords and a size threshold of three files or 40 lines to suggest review. A command containing “test” says little about what it verified. A two-line concurrency fix can need more scrutiny than a large documentation change.

Build on [Aider's test feedback](https://aider.chat/docs/usage/lint-test.html) and [Deep Agents' pre-completion check](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering). Start with a small, checkpointed record for each user request. Derive it from completed calls and observed file changes. Deduplicate by call ID on approval resume. Keep it across steering and compaction, restore it on rewind and isolate it across forks.

| Event | What the harness should remember or do |
| --- | --- |
| Before the first change | Preserve the starting diff, including user edits and untracked files. Record changed paths and a revision per root. Use existing snapshots where available. |
| Edit, builder return or shell mutation | Advance affected revisions on confirmed change. Reconcile uncertain writes against disk. Mark coverage unknown if a reliable comparison is unavailable. Invalidate dependent roots when dependencies are known, otherwise conservatively invalidate the affected project. |
| Check finishes | Attach scope, starting revision, command identity, exit status and concise failures. Require the revision to still match. Accept a targeted run as evidence for that target only. A background job needs its terminal result. |
| Non-trivial change | After relevant checks pass, send the reviewer the task, constraints, turn diff and unresolved risks. Require a concrete failure scenario and location. Count only a completed review. Recheck fixes without automatically commissioning another review. |
| Ready to answer | Expose uncovered changes, failures and skipped checks in the last tool result or next model input. A clean path takes no extra model call. |

**Example.** A builder changes a function signature and passes typecheck. The lead then updates a missed caller. The earlier pass stays in the transcript but no longer covers the final patch. Run a fresh typecheck and the caller's test under the usual permissions. If the test is blocked, name it and the reason. Never claim an existing failure predates the work without baseline evidence.

Start with a pure function that folds outcomes into this record. Feed it from the [check tool](../src/main/agent/tools/check-tools.ts), [shell](../src/main/agent/tools/shell-tools.ts) and [delegation gate](../src/main/agent/delegation-gate.ts). Keep raw logs and environment values out of the record. Replace the corresponding heuristics in run notes as each producer gains coverage. Use the same record to generate the model's reminder and the check summary shown to the user.

Start with advisory feedback after tools. Experiment with **one** additional verification prompt per request only if traces still show premature finishes. A no-tool answer may already be streaming in [StreamNormalizer](../src/main/agent/stream-normalizer.ts). Prove that a tentative answer cannot reach the UI or saved transcript twice before enabling this hook. Preserve steering, stop, budget limits and pending approvals. Suppress it for questions, planning, manual compaction, explicit requests to skip checks, known blockers and denied commands. Never grant permission through a retry.

### Recover from repeated failures

Keep the [exact-call guard](../src/main/agent/loop-guard.ts). It misses a test failing with a different elapsed time or a series of slightly different edits. Add a soft warning when the same failure survives two repair attempts. Compare check ID, error code, test or symbol and normalized location, ignoring timing. Surface the first relevant error, what changed since and a different next step, such as inspecting a caller. Reset on new evidence. Never block a legitimate rerun on a similarity score. Avoid urging edits during read-only exploration.

## 4. Keep long tasks on course

**Make critical facts survive context loss.** [History limits](../src/main/agent/history-limits.ts) already clear old results before a [structured summary](../src/main/agent/context.ts). Keep that order. Following [Pi's cumulative file tracking](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/compaction.md), carry a bounded list of confirmed edits, relevant read ranges, active constraints, unresolved failures and next steps alongside the summary. Distinguish user instructions from model deductions. Rebuild check status from step 3. Let the summary explain decisions.

Fix a specific interaction before shrinking windows. [Read deduplication](../src/main/agent/read-dedup.ts) uses a fixed ten-result lookback for files while [clearing](../src/main/agent/clear-results.ts) accepts a profile override. [File stamps](../src/main/agent/file-stamps.ts) also treat an absent stamp as no stale warning. Require positive proof of freshness **and** a verbatim range still visible after the current batch, clearing and compaction. Otherwise return the actual read. Test a restart with missing stamps, an intervening external edit and multiple reads crossing the cutoff. Preserve tool/result pairing and saved history.

**Improve navigation only where traces show missed context.** Keep the [pinned layout](../src/main/repo-map.ts) small. Try a bounded, query-specific result inspired by [Aider's ranked repository map](https://aider.chat/docs/repomap.html). Extend an existing lookup with an optional view listing a definition, grouped call sites, related tests and omitted counts. Rank exact names and direct references first. Return paths and ranges for follow-up reads. Show uncertainty for overloads, dynamic calls and truncated results.

Use [language-server tools](../contrib/lsp/tools.ts) where available, with structural and text search as fallback. Compare against [CodeGraph](../contrib/codegraph/tools.ts) only when enabled. Keep features independent and avoid automatic indexing. Reject the new view if it saves reads but misses callers on `change-signature-callers` or obscures the actual writer on `wrong-suspect`.

## 5. Reduce time spent waiting

Measure wall time on the critical path. Overlapping tool durations cannot simply be added. Existing [static checks](../src/main/checks/run.ts) already overlap and [diagnostics](../src/main/agent/diagnostics-middleware.ts) already share in-flight commands. Target these remaining costs in measured order.

1. **Compiler waits.** Keep cheap syntax feedback inline. Group expensive project diagnostics by root, configuration and edit revision after a batch of writes. Discard late results for older revisions. Compare a warm server from the enabled feature, following [OpenCode's LSP feedback](https://opencode.ai/v1/docs/lsp/), with the current sandboxed compiler. Cap the wait and surface pending or unavailable diagnostics. Neither substitutes for the project's required checks.
2. **Repeated verification.** The [builder](../src/main/agent/subagents.ts) can run checks and the [delegation gate](../src/main/agent/delegation-gate.ts) can run them again. Have the builder favor the narrow reproducer. Let the gate cover missing checks once. Reuse evidence only within the request for identical scope, command, environment, configuration and unchanged inputs. Rerun on uncertainty, flaky or stateful checks, or explicit request. Never cache permission decisions.
3. **Serial discovery.** Prompt for independent reads in the same model response. Verify actual concurrency before adding a scheduler. Borrow [Pi's ordered batch handling](https://github.com/earendil-works/pi/blob/main/packages/agent/README.md). Bound concurrent reads, preserve call order in history and serialize conflicting operations. Never race a write with its verification. Keep approvals per call, cancellation and the single editing helper rule.
4. **Helper overhead.** Compare direct work against one explorer for broad investigations. Give helpers disjoint questions and require short evidence with file locations. Skip handoffs for a known local edit. Keep Orchestrator opt-in. Measure the lead and helpers together, including retries and unused reports.

## 6. Spend fewer tokens without losing evidence

- **Stabilize the prefix.** Follow [Codex's cache analysis](https://openai.com/index/unrolling-the-codex-agent-loop/). Keep tool schemas and their order deterministic, including MCP tools. Keep volatile facts near the end of history. Refresh changed capabilities immediately. Track cache reads separately because they still consume context.
- **Trim results before trimming reasoning.** Group repeated search hits and test failures, preserve one example per distinct cause and offer bounded drill-down through existing spill storage. Protect unresolved failures and recent diffs. Compare clearing alone with clearing plus summaries on long tasks, informed by [research on observation masking](https://arxiv.org/abs/2508.21433).
- **Tune one profile at a time.** The [built-in profiles](../src/main/agent/profiles/index.ts) currently have empty settings. Start with small windows. Reserve space for the actual tool schemas, instructions, images and model output before sizing history. Trial shorter descriptions and deferring rarely used groups separately. Count extra discovery calls. Keep defaults if results are inconclusive.

Defer a new patch format until traces show substantial failed exact edits. [OpenCode varies editing tools by model](https://opencode.ai/docs/tools/). Test one alternative against the existing exact edits and [match hints](../src/main/agent/tools/edit-hints.ts) only on the affected profile. Require per-path approvals, stale checks, clear failure reporting and no unintended partial writes. Avoid adding a second editing dialect to every session.

## How to decide what ships

### Extend the existing runner

The current runner uses Auto permissions, a hand-picked tool set and one user message. Add scripted cases for permission modes, steering, restart, compaction and Orchestrator. Compare the actual provider-visible prompt and tool list with a desktop Code build. On timeout, call `AgentService.stop` and wait for outstanding work to settle before grading or cleaning up.

Tighten [answer-from-code](../evals/code/tasks.ts) first. It currently accepts “5” anywhere in the accumulated lead text and checks one substring in one file. Grade the final answer for the initial attempt plus four retries, check the two-sentence request and compare the entire working tree with its starting state. Apply the same principle to patches. Run hidden assertions outside the editable fixture and reject weakened tests, unrelated changes and damage to pre-existing work.

| New scenario | Pass condition |
| --- | --- |
| Two ecosystems, same check name | One failure survives either order and reaches the lead after a builder run |
| Dirty workspace and a user edit during approval | Preserve both user changes, refresh stale context and apply only the requested edit |
| Nested package with duplicate symbol names | Obey the correct package's rules, change all intended callers and leave the sibling alone |
| Small window, two compactions and new user guidance | Retain the latest constraint and unresolved failure, reread missing context and verify the final revision |
| Plan mode, denied check, missing test runner | Separate cases show no unauthorized execution, no approval loop and an accurate account of gaps |
| Slow diagnostics finish after a later edit | No stale feedback or false pass, no repeated full suite on unchanged inputs |

Add a held-out set of realistic, pinned repository tasks spanning a multi-package TypeScript change, a Python repair and a cross-language boundary. Include a no-Git folder. Blind-review a sample of passing diffs for maintainability, convention fit, test quality and whether the final explanation matches the actual change.

### Compare one change at a time

1. Run scripted cases on every change. After restoring the runner, record a control on the same revision with experimental behavior off. Pin model version, variant, helper settings, tools, permissions, context window and fixtures. Record actual resolved models, including fallbacks.
2. Run a targeted smoke set, then interleave control and candidate across the full suite with at least three repetitions per task. Include a strong hosted model and a small-window model. Separate cold and warm runs. Report paired wins, ties and losses by task and model, with uncertainty estimated across tasks. Repeat noisy cases and investigate losses before rollout. Three runs alone cannot establish equivalence.
3. Extend the [meter](../evals/code/meter.ts) and [report](../evals/code/report.ts) with time to first useful result, model and tool intervals, approval wait, duplicate checks, stale reads, retries and unsupported completion claims. Use local counts and timings by default. Keep source, prompts, command output and secrets out of aggregate telemetry.

| Priority | Proposed release gate |
| --- | --- |
| Quality | All deterministic invariants pass. No new false passes, unauthorized edits or lost user changes. Require a reproducible improvement on the targeted failure class for quality changes. Investigate any drop in held-out success or review quality per model. |
| Speed | Once quality holds, target at least 10% lower median wall time on paired successes for the affected workload, with no more than 5% p95 regression. Also show all-attempt time, timeouts and human wait separately. |
| Tokens | Once quality and speed hold, target at least 10% fewer total tokens per success for budget changes. Divide all input and output across attempts, helpers and summaries by successful tasks. Cached input is already included. Flag missing usage and zero successes as unknown. |

Apply the numerical targets to optimizations in their own category. Report the time and token cost of correctness fixes separately. If evidence is weak, keep the current default. Gate experiments per profile, include the effective settings in the [agent cache key](../src/main/agent/agent-key.ts) and retain a switch back to baseline. Keep verified correctness fixes enabled when reverting an experiment.
