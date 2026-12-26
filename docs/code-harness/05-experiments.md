# E · One experiment per run

Use the [common instructions](../code-harness-implementation-plan.md). **Every E card needs D1–D3.** Extra prerequisites and when to try each experiment are listed below. Start only when the named symptom is observed in a reproducible trace. If no such trace exists, add or run a focused scripted probe and report the finding. Leave behavior off if there is no evidence of the problem.

For E1–E7, use the indicated candidate ID in `eval/candidates.ts` and one optional profile setting in `agent/profiles/types.ts`. Test both arms. The default path must remain unchanged. Use temporary fixtures and scripted models. End with `EXPERIMENT OFF` and the E9 comparison command. Do not turn on a candidate in a production profile as part of these cards.

### E1 One completion reminder

**Needs** C8 and premature completion despite C6. **ID** `finish-once`. **Edit** `agent/verification-middleware.ts`, `agent/agent-factory.ts` and `agent/stream-normalizer.ts`. **Test** `agent-run, run-budget, plan-mode, verification-middleware`.

1. First prove a proposed answer cannot leak twice. Script edit → unsupported “done” → check → corrected answer. Capture tokens, stored messages and transcript. If the framework cannot safely defer the tentative text, stop with the failing characterization and retain advisory feedback.
2. For an eligible unresolved code change, use the existing steering hook pattern for one return to the model with a concise gap. Persist the attempt marker with the request. Recheck pending user input before retrying. Do not run tools directly from the hook.
3. Cover cancellation, budget stop, denial, pending approval, manual compaction, plan mode, explicit skip, known blocker and a normal clean answer. None may trigger a retry. Test a model that ignores the reminder.

**Done when** there is one final answer, at most one corrective prompt per request across restarts, no automated approval and no extra call or delayed streaming for unaffected turns.

### E2 Find callers with fewer reads

**Needs** B2, B6 and observed missed callers or unproductive lookups. **ID** `reference-view`. **Edit** `contrib/lsp/tools.ts` and its feature-local tests. **Test** `lsp, ast-grep, profiles` and architecture.

1. Add a feature-local optional compact rendering of existing reference results. Group by file, return definition and direct callers first and identify likely tests separately. Start with at most 20 places, one short line each. Include omitted counts, ambiguity and the supported way to narrow the query. Preserve the ordinary detailed result.
2. Select the rendering via a generic profile option passed through the tool runtime or an injected feature factory for evals. Core cannot name the feature. Never infer “no callers” from an unavailable server. Retain structural/text fallback and path confinement.
3. Test duplicate names, overloads, truncated results, an added folder and no server. Use `change-signature-callers` and `wrong-suspect` for E9. Compare an existing enabled graph separately. Do not enable indexing.

**Done when** the compact result preserves the fixture's required caller and test locations and gives a route to omitted entries.

### E3 Avoid stale compiler diagnostics

**Needs** C2 and measured repeated compiler waits. **ID** `batch-diagnostics`. **Edit** `agent/diagnostics-middleware.ts` and `agent/helpers.ts`. **Test** `diagnostics, verification-middleware, delegation-gate`.

1. Retain immediate cheap syntax checks. For project compilers, group eligible edits from one model batch by thread, root, command, sandbox configuration and revision. Do not share across different permissions or different revisions. Avoid waiting for sibling tool calls that may be denied or never start.
2. Run one bounded check after the batch where the installed hooks support it. Discard results for superseded inputs. Cancel on stop. Preserve the existing slow-project fallback and distinguish “pending” from “passed”. Keep project checks independent.
3. Use a deferred fake executor to finish revision A after B and to deny one sibling edit. Count actual invocations. No new server, process or background queue in this card. A warm language server is a later independent comparison if compiler time remains dominant.

**Done when** stale output cannot guide a newer edit, one eligible batch runs at most one compiler per matching group, and denied or disabled checks never start.

### E4 Avoid duplicate delegated checks

**Needs** C5 and a trace showing identical builder and lead checks. **ID** `reuse-builder-check`. **Edit** `agent/delegation-gate.ts`, `agent/subagents.ts` and `agent/verification.ts`. **Test** `delegation-gate, verification, subagents`.

1. First prefer a narrow reproducer in the builder brief. For reuse require current within-request evidence for the same root, check identity, command, relevant environment, configuration, sandbox, inputs and scope. Use ephemeral equality checks. Do not persist environment values. Treat unproven equivalence as a miss.
2. Allow only checks explicitly known to be repeatable and deterministic. Preserve explicit rerun requests, approvals, stateful scripts and uncertainty after restart. Run missing checks. Merge outcomes in declaration order and mark reused results truthfully.
3. Test same inputs, changed caller, changed configuration, partial test selection, multiple folders, explicit rerun and absent evidence. Do not trust the builder's prose or introduce cross-turn caching.

**Done when** one proven duplicate is removed and every negative case reruns or reports why it could not. If the existing helper boundary lacks trustworthy evidence, leave reuse off and identify the missing data.

### E5 Reduce sequential exploration

**Needs** B2 and traces with separate model calls for independent reads. **ID** `parallel-reads`. **Edit** `agent/prompts.ts` and `agent/subagents.ts`. **Test** `agent-run, subagents, tool-results, plan-mode`.

1. Add one optional instruction encouraging independent read calls together and dependent reads after the first result. Use the provider-facing probe to verify the hint is absent for an agent without relevant tools.
2. Use two deferred read tools and finish in reverse order. Assert actual overlap, tool/result pairing in model order, cancellation and no write racing a check. Keep the single editing helper gate.
3. Compare direct local work with explorer use for broad reading separately. Limit a helper brief to one distinct question with file references. Do not add a scheduler or change helper models in the same experiment.

**Done when** the concurrency assumption is measured. If the runtime serializes calls, report that as a separate finding and avoid promising a speedup.

### E6 Keep tool order deterministic

**Needs** B2 and unstable prefixes on repeated identical requests. **ID** `stable-tools`. **Edit** `agent/service.ts`, `agent/agent-inputs.ts` and `agent/agent-factory.ts`. **Test** `agent-key, profiles, mcp-reload, tool-groups`.

1. Capture two requests with the same MCP tools supplied in different orders. Compare the actual bound names and schema serialization. Preserve intentional core ordering. Sort unordered external inputs by stable name before key generation and binding, using copies.
2. Check real schema updates with the same name, removal, newly enabled groups and role restrictions. Reuse existing invalidation signals. Never freeze a withdrawn capability for cache performance.
3. Verify equal capabilities produce the same prefix. Record cache reads and input counts separately in E9. A cache hit alone is not a token reduction.

**Done when** a harmless permutation no longer changes the prefix or rebuilds an equivalent agent, and real capability changes take effect.

### E7 Fit a small context window

**Needs** B6, C8 and measured context pressure. **ID** `small-window`. **Edit** `agent/history-limits.ts`, `agent/context.ts` and `agent/clear-results.ts`. **Test** `clear-results, read-dedup, sub-compaction, profiles, tool-results`.

1. Measure outgoing messages, instructions, tools and images once each. Compare the estimate against reported input. Reserve room for output and a safety margin before setting the history threshold. Fall back conservatively when estimates are unavailable.
2. Protect recent verbatim ranges, active constraints, unresolved failures and call/result pairs. Clear only eligible old results. Keep stored history intact. Test windows of 16k, 24k and 32k plus a large-window control. Ensure a huge fixed prefix cannot cause an endless compact/retry loop.
3. Use `find-bug-in-large-project` for E9. Keep shorter tool schemas, grouping repeated failures and additional deferral as separate follow-up trials, each with its own candidate ID and a drill-down test. Do not change the production local profile here.

**Done when** input plus reserve fits each feasible fixture, impossible requests fail clearly and the model still sees enough evidence to finish.

### E8 Evaluate an alternative edit format

**Needs** A3 and traces of repeat exact-match failures despite the existing hints. **ID** `edit-format`. **Read** `agent/guarded-backend.ts`, `agent/tools/edit-tools.ts`, `agent/tools/edit-hints.ts`, `agent/permissions.ts` and `src/shared/policy.ts`. **Test** `edit-tools, edit-hints, permissions, plan-mode`.

1. This assignment is a feasibility test only. Add an offline replay fixture under `tests/main/` with synthetic duplicated blocks, shifted indentation, stale input and a multi-hunk change whose last hunk fails. Use existing exact edits as control.
2. Compare a small, test-local parser for one proposed single-file hunk format that produces exact replacements for `applyEdits`. Fail closed on ambiguity and unsupported syntax. Measure retry potential and serialized argument size. Do not register a tool or write workspace files.
3. Report failures and integration requirements for the selected profile, including approval for each path, stale guards, read-only roots, no partial writes, diagnostics, policy and limits. A production editing tool requires a separate reviewed assignment.

**Done when** the replay is deterministic and no ambiguous, stale or incomplete edit silently succeeds. This offline-only card does not register a live candidate or require E9.

### E9 Compare and recommend one candidate

**Needs** D4a–D4d and one implemented E1–E7 candidate. **Assignment input** candidate ID and either saved result files or explicit authorization for live runs with model IDs and a budget. No code changes.

1. Validate the evidence using `node --import tsx evals/code/cli.ts report <paired-file.jsonl>`. With no results or authorization, run the offline comparison tests and return `EXPERIMENT OFF`. Do not start a paid run.
2. Only for authorized live measurements, after D1–D3 exist, start with one task and one repetition. A paired repetition runs both arms. Check cost before scaling to the complete suite and held-out cohort. Commands below use names supplied with the assignment.

```sh
node --import tsx evals/code/cli.ts run --model "$MODEL" --candidate "$CANDIDATE" --task "$TASK" --reps 1
node --import tsx evals/code/cli.ts run --model "$MODEL" --candidate "$CANDIDATE" --reps 3
```

3. Compare matched conditions per model, including a small-window and a hosted cohort when available. Report missing cohorts and inconclusive cases. Examine every candidate-only loss and blind-review a sample of passing diffs. Reject new false passes, unauthorized edits, lost changes or reproducible quality regressions.
4. Apply the [release criteria](../code-harness-plan.md#compare-one-change-at-a-time). Quality candidates need a reproducible target improvement. For speed target at least 10% median reduction with p95 regression no greater than 5% on paired successes. For token work require preserved quality and speed and at least 10% lower tokens per success including failures. Report raw counts and uncertainty. Sparse data warrants more measurement.

**Done when** the handoff includes baseline, candidate, cohort, wins/losses, median and tail times, tokens per success, risks and a recommendation to adopt, revise or defer. Changing defaults is a separate assignment. Roll back an experiment by disabling that override, retaining A–C fixes.
