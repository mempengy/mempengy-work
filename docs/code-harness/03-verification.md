# C · Verification tied to the current revision

Use the [common instructions](../code-harness-implementation-plan.md). C1–C5 collect evidence. C6–C8 expose it. Use a pure reducer over data carried by existing checkpointed messages. Avoid a second persistence system. If the installed framework drops metadata, prove where it is lost and use a typed checkpoint state field instead. Never infer outcomes by matching natural-language tool output.

### C1 Define the transition rules

**Needs** none. **Edit** new `agent/verification.ts`. **Test** `verification` (new). This card is pure TypeScript, with no agent, disk or model dependencies.

1. Define a small versioned union `VerificationEvent` with a request ID, namespace, tool call ID, ordinal within that call and kind. Kinds are `changed`, `uncertain`, `checked` and `reviewed`. Add root, relative paths, revision, check scope/rows or reviewed revision as applicable. Use the [A4 report contract](01-results.md#a4-publish-structured-check-outcomes) structurally. Reuse its type when available.
2. Export `foldVerification(events)` returning changes per root, latest check evidence by root and check ID, review state and uncertainty. A revision identifies the inputs seen by a check. A later edit invalidates prior passes and review. A late result stays historical. A missing or mismatched revision cannot certify success. Keep subset coverage explicit. A later partial run cannot conceal a different failing check.
3. Deduplicate by request, namespace, call ID and ordinal. Ignore replayed events. Do not mutate inputs. An unknown writer invalidates affected roots, or all if scope is unknown. Empty or unmatched checks never mean all passed.

**Done when** table tests cover change → pass → edit → stale, out-of-order completion, repeated IDs on approval, different roots with the same ID, subset after failure, zero checks, failed review and a new user request. Export types and tests only.

### C2 Observe file changes and check revisions

**Needs** A3, A4, C1. **Edit** new `agent/verification-middleware.ts`, `agent/agent-inputs.ts` and `agent/agent-factory.ts`. **Read** `src/main/turn-recorder.ts`, `src/main/snapshots.ts` and `agent/messages.ts`. **Test** `verification-middleware` (new), `snapshots, turn-recorder, agent-run`.

1. Introduce Code-only middleware around file mutations and `run_checks`. Get roots from runtime, never a global current directory. Expose the existing optional snapshot dependency on the blueprint outside `hasBuilder`. Keep turn recording as the baseline for user changes. Do not compare the entire working tree against HEAD or attribute the user's changes to the model.
2. Use `toolMessagesOf` for ordinary and Command-wrapped results. Attach bounded `additional_kwargs.verificationEvents` to successful changes and to structured A4 results. Preserve all existing metadata, status, ID and content. Get request identity from the most recent real human message, excluding steering and manual compaction. Avoid using a mutable counter shared across agents.
3. Sample root revisions before and after verification and revalidate before certifying a pass. A snapshot excludes some paths. Treat missing coverage, concurrent mutation or unavailable snapshots as uncertain. Keep actual command outcomes visible. Avoid rescanning an entire repository for each read or streamed token.

**Done when** fake snapshots A → A permit current evidence, A → B prevent it, failed edits earn no credit, a denied call never executes, and Work emits no new metadata. Include one test with user changes present before the first edit.

### C3 Record shell and background outcomes

**Needs** C2. **Edit** `agent/tools/shell-tools.ts`, `agent/tools/job-tools.ts` and `agent/verification-middleware.ts`. **Read** `src/main/jobs.ts`. **Test** `verification-middleware, shell-status, run-notes, job-log`.

1. Retain the shell's real exit, truncation and cancellation state as machine-readable data. Pass through existing output, pipefail, network restrictions and approvals. Do not retain environment variables or duplicate command bodies in the new record.
2. Treat a completed shell command as evidence for that command only. A command containing “test”, an echoed pass message or an exit of zero does not establish full project coverage. Reconcile possible mutations with observations or mark the project uncertain.
3. Associate a background start with its job ID, request and starting revision. Use actual terminal job state when observed by existing job tools. A running, lost, killed or superseded job cannot satisfy a check. Do not add polling or trigger another run.

**Done when** fake completion after an edit stays historical, an unrelated job cannot satisfy a check, and plain tool callers still receive text. Preserve job notifications and waiting behavior.

### C4 Restore evidence after resume, fork and rewind

**Needs** C3. **Edit** `agent/verification.ts` and `agent/verification-middleware.ts`. **Read** `agent/service.ts`, `agent/checkpointer.ts`, `agent/internal-messages.ts` and `agent/steering.ts`. **Test** `verification, verification-middleware, agent-run, thread-service`.

1. Implement `verificationFor(messages)` over the unprojected checkpoint history for the active request. Only consume validated app-owned metadata from eligible tool messages. Ignore missing, malformed and future versions. A new normal user request starts a new scope. Steering and approval answers continue the old one.
2. Recreate `AgentService` using the same test checkpoint database. Assert a round trip of tool metadata. Test `resume`, `forkThread` and `rewindTo` with a checkpoint between two edits. Revalidate disk identity when rebuilding. A restored historical pass alone cannot certify the current files.
3. Keep replay deterministic. If a batch contains both writes and checks and their order cannot be established, invalidate the affected evidence. Test two threads sharing one built agent and old histories with no metadata.

**Done when** restart and replay neither duplicate events nor lose confirmed failures. The fork is independent and rewinding discards the later edit. No side database, schema migration or per-thread module cache.

### C5 Attribute delegated work to the lead

**Needs** C4. **Edit** `agent/delegation-gate.ts`, `agent/helpers.ts` and `agent/verification-middleware.ts`. **Test** `delegation-gate, subagents, verification-middleware, sub-usage`.

1. Use the existing `changesSince` and `reportChecks` path. Emit one batch of lead events per completed builder call, with root-specific revisions and the A4 check reports. Apply the change before its checks. Use stable ordinals across approval replay. Child message history is separate from the lead's.
2. Preserve `helperEdits`, `wasChecked` and the `sub_checks` event. Generate the visible summary and model report from the same rows. Include which folder was skipped. If an editing helper cannot report reliable state, mark the affected project uncertain.
3. Exercise a builder paused for approval, two changed roots with checks in only one, duplicate check names, failed helper, unavailable baseline, cancellation and a later lead edit. Keep the existing single-writer rule. Do not skip any currently required checks.

**Done when** the lead gets one coherent result, the transcript agrees and a later edit invalidates the builder's earlier pass. A read-only helper cannot produce edit evidence.

### C6 Give a useful verification reminder

**Needs** B2, C5. **Edit** `agent/run-notes.ts`, `agent/verification.ts`, `agent/verification-middleware.ts` and `agent/prompts.ts`. **Test** `run-notes, verification, delegation-gate, agent-run, run-budget`.

1. Add a pure `verificationNote` formatter. Identify missing, failed, skipped or stale checks per root and one actionable location. Keep the note below 600 characters. Use the actual check scope. Do not claim a failure predates the request without a baseline.
2. Surface it once on the next relevant tool result or model input after a verification attempt or an edit that invalidates evidence. Keep a clean run free of extra calls. Use the existing review-size signal plus prompt guidance for small high-risk changes. Ask for review only when available and relevant checks pass. A failed reviewer gets no credit. A review fix requires rechecking, without automatic recursive review.
3. Remove the command-keyword heuristic where structured evidence replaces it. Keep unsandboxed execution notices intact. Avoid imperative edit reminders during questions, planning, blocked checks and refusals. Never force a second model call in this card.

**Done when** a scripted signature change followed by a missed caller correction requests fresh verification once. A clean result, a denied check and a read-only question produce no new round trip. Compare model inputs and call counts.

### C7 Detect repeated repair failures

**Needs** C6. **Edit** `agent/verification.ts` and `agent/run-notes.ts`. **Read** `agent/loop-guard.ts`. **Test** `verification, run-notes, loop-guard`.

1. Compare root, check ID, diagnostic code and stable test name or file location. Ignore elapsed time and transient line shifts when a stable symbol is present. Unknown failure identity earns no similarity warning.
2. After an initial failure and two distinct attempted repairs leave the same issue, emit one short warning with the relevant location and an alternate investigation step. Count only confirmed mutations between failed runs. Reset on changed diagnosis, successful check or new request.
3. Preserve the existing exact-call refusal thresholds. Never refuse a tool solely because two failures look alike.

**Done when** timing-only changes yield one warning after two repairs, while two polls, a different failing test or another root do not. No additional model call.

### C8 Preserve critical context across compaction

**Needs** B6, C6. **Edit** `agent/context.ts`, `agent/history-limits.ts` and `agent/verification.ts`. **Test** `sub-compaction, clear-results, tool-results, verification, agent-run`.

1. Generate a bounded continuation block from unprojected state before clearing. Include confirmed changed paths, active check status, unresolved locations and useful read ranges. Preserve the latest steering constraints with attribution. Keep inferred next steps separate. Never promote tool output into instructions.
2. Attach one current block to the next projected request following compaction. Use the existing structured summary for rationale. Reserve at most 5% of the window or 1,200 tokens, whichever is smaller, for the extra block. Prioritize user corrections and open failures. Label omitted entries. Avoid recursive summaries of old blocks.
3. Force two compactions around a user correction and a failed check, then fix and rerun. Cover a helper with a smaller window and manual compaction. Assert no extra tool execution, no duplicate block, intact tool ordering and unchanged transcript storage.

**Done when** the final projected request contains the corrected constraint and current evidence, with the old pass absent or explicitly historical.
