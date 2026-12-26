# A · Reliable results

Use the [common instructions and test commands](../code-harness-implementation-plan.md). This file contains six separate assignments. Preserve exact user-facing error detail where tests already assert it.

### A1 Keep every check result

**Needs** none. **Edit** `checks/run.ts`. **Read** `checks/detect.ts` and `agent/tools/check-tools.ts`. **Test** `checks, java-checks`.

1. In `checks.test.ts` reuse `dir`, `write`, `deps` and `invoke`. Configure two `test` entries in `.pengy/checks.json`, commands `node-suite` and `python-suite`. Stub exits 1 and 0. Assert one failure, the failing command exactly once in details and both commands executed. Reverse the declarations. Current counts are zero and two.
2. Replace the name-keyed map inside `runAll` with results indexed by original position. Assign the index before splitting static and other checks. Keep concurrent static checks, sequential others, compile-dependent skipping and explicit `only` behavior. Locate compile failures by the same index. Preserve the public `runChecks` and `formatChecks` output shape.
3. Add duplicate `typecheck` entries, one failing, with a subsequent `test`. Verify the normal run skips that test and `only: ["test"]` still runs both same-named test entries in the original fixture.

**Done when** declaration order controls presentation only. One failing command always yields one failure. Existing single-language snapshots and Java selection still pass. Leave structured metadata to A4.

### A2 Restore Node-only eval startup

**Needs** none. **Edit** `src/main/oauth-page.ts` and `src/main/bootstrap.ts`. **Read** `src/themes/active-tokens.ts`, `agent/mcp-auth.ts` and `agent/providers/auth/pkce.ts`. **Test** `oauth-page` (new), `delegation-gate, eval-runner, profiles, tool-groups`.

1. Reproduce with `node --import tsx evals/code/cli.ts list`. Trace the static import of `tokens.css?raw`. If already fixed, verify both Node import and desktop styling before changing anything.
2. Keep the Vite asset in the theme layer. Import the prepared CSS from the desktop bootstrap and register it before any callback server starts. A tiny initialization function in `oauth-page.ts` with a safe empty default for headless use is sufficient. Keep the three-argument renderer and both existing callback call sites. No test-only loader, Electron import in the renderer function or sign-in changes.
3. Import the renderer in plain Node. Render success and failure pages before and after injecting a distinctive CSS rule. Assert escaping for title and body, CSS inclusion once, correct badge and no new external fetch. Isolate any module state between tests.

**Done when** the list command prints every registered task (17 at baseline), all four previously blocked suites load, and `npm run build` includes the themed page. Inspect bundled output for the injected CSS and dark-mode transformation. Report any unverified packaged smoke test separately. Do not sign in or build a release.

### A3 Report failed edits as failed tool calls

**Needs** A2. **Edit** `agent/tools/edit-tools.ts`, `agent/run-notes.ts` and only if necessary `agent/diagnostics-middleware.ts`. **Test** `edit-tools, run-notes, loop-guard, diagnostics, agent-run`.

1. Invoke the tool with a LangChain call envelope containing `type: "tool_call"`, a fixed ID, `name: "multi_edit"` and `args` for a missing file. Assert a tool message with the same ID, a useful error and `status: "error"`. Keep plain `invoke(args, config)` returning the string expected by current tests.
2. Centralize the producer's failure path. Use the installed tool API's call ID when available to produce a real error message. If the wrapper obscures the ID, normalize the known producer's failure inside the tool middleware before diagnostics, loop guard and run notes consume it. Cover lead and builder. Preserve metadata when augmenting messages. Never classify arbitrary read output by its first word.
3. Test no workspace, stale read, read-only added root, failed second replacement and success. In `agent-run` use `mode: "code"` explicitly. Assert exactly one failing `tool_end`, no diagnostics, no edit credit and no reset of repeated failures. A failed reviewer must not set `reviewed`. A file starting with “Error” still reads successfully.

**Done when** failed edits leave bytes and progress unchanged, and a later valid edit succeeds. Preserve the existing exact-match and stale-write logic.

### A4 Publish structured check outcomes

**Needs** A1, A2. **Edit** `checks/run.ts`, `checks/detect.ts` if needed, `agent/tools/check-tools.ts` and `agent/delegation-gate.ts`. **Test** `checks, java-checks, delegation-gate, eval-runner`.

1. Add an ordered `outcomes` field alongside `head`, `details` and `failed`. Build check IDs from the detection source and original list position before filtering. Qualify by root at the consuming boundary. Preserve the existing `detectChecks` return shape for callers that compare it exactly. A separate indexed plan helper is acceptable.
2. Use the contract below. Derive verdict and display from the same rows. Keep `failed` numeric for compatibility. A null exit without a distinguishable cause is `incomplete`. A test skipped after compile failure is `skipped`. A completed failing test is a successful invocation with a failing check result. Put concise failing locations before long output.
3. For a partly unknown `only` selection, run valid matches and report unmatched names. Use the installed `content_and_artifact` tool pattern for `artifact.checkReport` while keeping plain calls textual. For builders attach `additional_kwargs.checkReports` to the returned task message alongside `helperEdits` and `wasChecked`. Retain `sub_checks`. Do not mark all folders passed if a changed folder had no checks.

```text
CheckReport = { root, scope: "all" | "subset", unmatched: string[], rows: CheckRow[] }
CheckRow = { id, name, status: "passed" | "failed" | "skipped" | "incomplete",
             exitCode: number | null, location?: string, diagnosticCode?: string }
```

**Done when** plain report, tool metadata and delegated summary agree for duplicate names, no checks, partial selection, mixed roots, failure, skip and stop. Never persist raw environment values or full output in the new fields.

### A5 Grade the final answer and the whole fixture

**Needs** A2. **Edit** `eval/run.ts`, `eval/tasks.ts` and `eval/checks.ts`. **Test** `eval-runner`.

1. Extend the existing scripted cases. A progress message says “5”, a tool runs and the final answer says “3”. This must fail. Also fail on edits to `config.js`, unrelated new files, deletion or a correct number with the wrong explanation.
2. Isolate final lead text after the last lead tool boundary. Exclude helper, reasoning, summary and earlier progress events. A task requiring an answer must end normally. Compare the fixture's initial path and content manifest to its final state, including untracked files. Exclude only harness-owned metadata such as `.git`. The reference-solution test creates a folder without Git.
3. Require two sentences explaining five attempts and the initial attempt plus four retries or the equivalent inclusive loop. Update both existing positive examples, including the generic reference-solution call. Test digits, words and two different correct phrasings. Keep validators for unrelated tasks unchanged.

**Done when** the flawed examples fail, alternate correct answers pass and the full no-op/reference matrix remains green.

### A6 Stop timed-out runs before grading

**Needs** A2. **Edit** `eval/run.ts`, `agent/tools/check-tools.ts` and `agent/tools/shell-tools.ts`. **Test** `eval-runner, checks, shell-status, delegation-gate`.

1. Hold a scripted response until its signal aborts. Record the order of timeout, abort, settlement, grader and cleanup with a fake promise. Avoid tests that depend on wall-clock speed.
2. On timeout call `svc.stop` with the exact thread ID passed to `send`. Await settlement before disposal or cleanup. Preserve `ended: "timeout"` even when a late event reports stopped. Skip grading the timed-out attempt. Pass the existing `ToolConfig.signal` into shell execution and direct `runChecks` as the delegation gate already does.
3. Bound shutdown separately. If work cannot settle, record the failure, retain its temporary folder for diagnosis and prevent further use of that worker. Keep normal cleanup and `--keep` semantics. No background writes may race a verifier.

**Done when** the aborted run cannot pass, later completions cannot mutate the returned result and a normal subsequent run still passes.
