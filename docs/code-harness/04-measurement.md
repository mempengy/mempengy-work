# D · Measurement and rollback

Use the [common instructions](../code-harness-implementation-plan.md). Read the matching sections of [the eval guide](../../evals/README.md). All four cards run offline. Preserve compatibility with older JSONL reports. Test CLI behavior with local data and scripted providers.

### D1 Isolate candidates from the default profile

**Needs** A2. **Edit** `agent/profiles/types.ts`, `agent/agent-inputs.ts`, `agent/agent-key.ts`, `eval/cli.ts`, `eval/run.ts` and new `eval/candidates.ts`. **Test** `profiles, agent-key, eval-runner`.

1. Add an eval-only lookup that clones the model's normal resolved profile, applies one named override and retains the same effective context, helper choices and reasoning variant. Add a single optional `--candidate <id>` for paired runs. Reject unknown names and conflicting explicit profile comparisons before model setup. Do not register experimental profiles in the app's default matching array.
2. Fingerprint effective settings and IDs for the lead and distinct helpers in `keyFor`. Ensure `blueprintFor` uses the same resolution. Canonicalize object keys, retain ordered arrays, exclude functions, credentials and timestamps. Test two profiles sharing a model but differing only in `keepRecent`. Equivalent settings share an agent and a changed setting rebuilds it.
3. For each task, model and repetition produce a control and candidate in alternating order, each in a fresh fixture. Expose this scheduling as a pure function. Record candidate, arm, fixture version, model, resolved profile and repetition separately in results. Keep the ordinary CLI path unchanged. Exercise the path with an injected test candidate.

**Done when** each pair differs only in the assigned override, all default settings are unchanged and an unrecognized candidate cannot initiate a run. Future cards register an ID in `eval/candidates.ts` and add only the setting they need.

### D2 Measure time and missing evidence

**Needs** A5, A6, C6, D1. **Edit** `eval/run.ts` and `eval/meter.ts`. **Test** `eval-runner, usage-unreported`.

1. Add optional numeric timings and counters to `RunResult`. Use a monotonic clock relative to run start. Record first nonempty lead output, first completed useful tool, wall time, time waiting for approval if observed, model intervals and tool intervals keyed by namespace and call ID. Distinguish lead and helper calls. Record helper fallback where observable.
2. Count failed edits, repeated checks on the same known revision, stale results, retries and verification gaps from typed outcomes. If a field is missing at the eval boundary, add a narrow optional observer or event field. Do not infer missing facts as zero. Unsupported claims require a scripted assertion or manual label. Track this separately from unverified edits.
3. Use overlapping fake intervals of 0–100 ms and 30–120 ms. Report 120 ms elapsed and 190 ms aggregate work, without double counting in elapsed time. Test missing usage, stopped runs and a helper that uses the lead's model. Keep existing `Meter` totals as the source of token counts.

**Done when** results can explain a slow or incomplete run without adding raw file contents, prompts, arguments, logs, keys or environment values to telemetry.

### D3 Compare paired runs without hiding failures

**Needs** D2. **Edit** `eval/report.ts`, `eval/cli.ts` and `evals/README.md`. **Test** `eval-runner` and new `eval-comparison`.

1. Group by comparable model, variant, helper configuration, fixture version, task and repetition. Match control/candidate by those fields before formatting labels. Keep separate cohorts for warm and cold runs. Flag missing, duplicate or mismatched pairs. Preserve old single-arm summaries.
2. Report candidate-only passes, control-only passes, both passed and both failed. Show success counts per task and model. Compute median and nearest-rank p95 wall times on both-passed pairs. Show timeouts and all-attempt time separately. For sparse tails show the sample count and mark p95 descriptive.
3. For each arm divide all reported input plus output by total successes, including failed attempts and helpers. Cached input is already included. Use unknown for zero passes or incomplete counts. Test one success using 100 input (including 40 cached) and 20 output plus a failure using 50 input and 10 output. The answer is 180 tokens per success.
4. Document `--candidate` and save a local synthetic JSONL fixture in a temporary test directory. Run `node --import tsx evals/code/cli.ts report <fixture>` against it. Check older JSONL still prints.

**Done when** a candidate that stops early on difficult tasks shows the losses explicitly and cannot win a speed comparison by dropping those tasks.

### D4 Add one held-out scenario per run

**Needs** A5, C8, D3. **Edit** `eval/tasks.ts`, `eval/run.ts`, new `eval/held-out.ts` and `evals/README.md`. **Test** `eval-runner` plus the relevant scenario test. Use IDs `D4a` through `D4d` as separate assignments. Run them in order. A bare D4 means D4a only.

- **D4a** Create an explicit held-out selection separate from the default 17 tasks. Add a local multi-package TypeScript fixture with two identically named exports and conflicting package instructions. Change one signature. Test public behavior and untouched sibling bytes. Provide a reference fix.
- **D4b** Add a Python repair in a non-Git folder. Make Git initialization optional per task with the existing default preserved. Exercise the hidden behavioral test using an available interpreter, or report the missing runtime as unavailable.
- **D4c** Add a cross-language fixture with a JavaScript writer and Python reader sharing a units contract. Include a misleading symptom, two same-named checks and a user-owned dirty file. Test round-trip values, exactly one conversion and preservation of unrelated work.
- **D4d** Add a scripted scenario suite using `AgentService` with the harness in `tests/main/agent-run.test.ts`. Cover denial in plan mode, steering across two compactions, approval after a user edit and a late check. Assert event order, final bytes and evidence. Keep scripted controls separate from live scores.

For each repository fixture, pin inputs in source, avoid dependency downloads, give the grader an independent copy of hidden assertions and keep it inside the normal sandbox when executing generated code. Show that doing nothing fails, changing the visible test alone fails and a reference solution passes. Record toolchain and fixture version. Avoid tuning prompts against these examples.

**Done when** all four assignments have evidence and can be selected explicitly. An unavailable toolchain cannot count as a pass. A session assigned one suffix stops after that suffix.
