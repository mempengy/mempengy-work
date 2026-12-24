# Plan: Orchestrator in Code chats

Status: steps 1 to 6 are on `main` (2026-12-24). The baseline and the release evals have not been run, and the eval runner has no `--design` or `--build` options yet.

Spec: [Orchestrator: agent handover plan](https://claude.ai/artifact/5N7gXJpFx22SB7WFgAXJnQ). The spec holds the behaviour, the decided items and the traps. This file does not repeat them. It says how to build each step, and where the code asks for more than the spec says.

Checked against `0bc518d` (one commit past the spec's `433652b`; that commit touches only computer use) and `deepagents` 1.17.3. The findings below come from reading the code. None was reproduced with a test run.

## What the spec misses

| #   | Finding                                                                                                                                                                           | Effect                                                                  | Plan                                                                                                                     |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1   | A tool call that stops on an approval card runs again from its start on resume. The gate wraps `task`, so it would take the "before" tree again, after the builder's first edits. | Checks skipped on a change that was made, in `ask` mode.                | Keep the baseline by `task` call id until the call returns a result. Release the slot on any throw, interrupts included. |
| 2   | An app-defined `general-purpose` loses the harness profile's additions: a prompt suffix for some Claude models, a different description for `openai:gpt-6.1-sol`.                 | Behaviour changes with plan mode off.                                   | Read them with `getHarnessProfile` and apply them.                                                                       |
| 3   | A profile can limit `subagents`. If that filter drops our `general-purpose`, the framework adds its unguarded one back.                                                           | The plan mode gap returns.                                              | Never filter it. No profile sets the list today; add a test with one that does.                                          |
| 4   | The spec's builder list has no `shellGuard`.                                                                                                                                      | The builder can drive other apps through `bash`, which the lead cannot. | Attach it to the builder.                                                                                                |
| 5   | `onlyTools` refuses with "You can only read: …".                                                                                                                                  | Wrong message for a builder.                                            | Make the wording depend on the list's purpose.                                                                           |
| 6   | `runNotes` counts only the lead's edits.                                                                                                                                          | After delegated work the "ask the reviewer" note never appears.         | Count a builder result that changed files as an edit.                                                                    |
| 7   | `task` returns a `Command` holding the `ToolMessage`, not a bare message.                                                                                                         | A gate that only handles `ToolMessage` appends nothing.                 | Handle both, as `noteSteering` does.                                                                                     |
| 8   | A worker has the same settings as its parent, so "Build differs from Design" would offer it a builder.                                                                            | Workers delegate, against step 6.                                       | Decide once per run whether the chat is orchestrated (below).                                                            |
| 9   | Nothing in the repository knows model prices, and the release test is cost per passed task.                                                                                       | The 20% target cannot be computed.                                      | The eval report takes a price file, with a separate price for cached input.                                              |

## One design choice to make first

Add `isOrchestrated?: boolean` to `RunOptions`. `optionsFor` sets it when the chat is a Code chat, the setting is on, no hook chose a model or a role, and the chat is not a worker. The service reads the three models from a new `orchestrator` dependency, beside `helperModels`, and uses them only when the flag is set.

This keeps Work chats, huddle experts and workers out in one place. The alternative, testing each condition again inside the service and the factory, needs the service to know about workers.

## Step 1: close the plan mode gap

Branch: `fix/plan-mode-helper`.

- `agent-factory.ts`, `subagentsFor`: in Code chats without a role, define `general-purpose` from `GENERAL_PURPOSE_SUBAGENT`. Do not set `tools`, so it inherits the same list, external tools included. Set `skills` to the skill sources and `interruptOn`.
- Middleware: `planGuard`, a summarizer from `summarizerFor` on the chat's model and window, and `subagentSteering`. Do not reuse the one from `historyLimits`: it already carries the steering hooks, and they would run twice.
- Apply findings 2 and 3.
- Also attach `shellGuard` when the chat has the computer tools. The framework's helper lacks it today, so this tightens a second gap. Say so in the pull request.

Tests, in `tests/main/subagents.test.ts`: write the failing plan mode test first, for `ask`, `edits` and `auto`. Then: tools offered before and after are equal, steering arrives once, approval cards still show with plan mode off, and a profile with a `subagents` list still gets the guarded helper.

## Step 2: measure before building

Branch: `evals/orchestrator-baseline`.

- `evals/code/run.ts`: add `helperModels` to `RunOptions` and pass it to `AgentService`.
- Meter: record tokens per model, input, cached and output, keyed from the metadata in `handleChatModelStart`. A call with no model name goes to `unknown`, so the parts still add up.
- `cli.ts`: `--explore`, `--research`, `--quick`, `--prices <file>`.
- `report.ts`: tokens and cost per model, cost per passed task, median time.
- `tasks.ts`: eight tasks across several files, each with a `solution`, one with a misleading obvious plan. `tests/main/eval-runner.test.ts` proves fail-then-pass.
- The `--design`, `--build` options arrive with step 3, since the release runs need them.

Stop before the baseline run and ask for the models and the cost.

## Step 3: setting, builder, picker

Two pull requests: 3a (setting and agent, no way to turn it on in the app) and 3b (picker).

### 3a

- `shared/ipc/settings.ts`: `Orchestrator = { isOn, design, build, explore }`, where `''` in `build` or `explore` means "Same as Design". Patch takes a partial.
- `settings/stored.ts`: default off; merge by hand in `readStored`.
- `provider-catalog.ts`: validate in `update`, clear in `normalize`, turn off in both `update({ activeModel })` and `selectModelVariant`.
- `runs.ts`: `optionsFor` sets the flag and the Design model, with `hooked.model` first.
- `agent/service.ts`: resolve Design with variant `''`, Build and Explore; put all three ids, their context limits and the flag in `keyFor`. A failed Build or Explore falls back to Design. A failed Design is an error like any missing model.
- `subagents.ts`: add `BUILDER` and correct the file's opening comment.
- `agent-factory.ts`: offer `builder` when orchestrated, Build is set and differs from Design, and there is no role. Its tools are the read tools (without `grep` and `glob`), the edit tools, the shell tools and `run_checks`, through `onlyTools`. Its middleware is `planGuard`, `shellGuard`, a new `loopGuard`, `ignoredArguments`, diagnostics, `subagentSteering` and its own summarizer, plus `interruptOn`.
- `history-limits.ts`: `helperSummarizer` accepts `build`.
- `prompts.ts`: delegation rules only when `builder` is offered.
- "Build model unavailable" notice: there is no notice event today. Add one, emitted once per chat.
- `ipc/threads.ts`: a new Code chat stores Design when on, so its first run shows no false "model changed" line.
- `ProviderUsageMeter` and `AskAreaButton`: read Design in Code chats when on.

Extra tests beyond the spec's: turning Orchestrator off while a builder's approval card is open. The resumed run rebuilds without `builder`, and `task` would throw "invoked agent of type builder". Keep the helper offered for a resume, or answer the call with a plain refusal.

### 3b

- `ModelSelect.tsx`: a new `canOrchestrate` prop, set only by the composer in Code chats. Split the Orchestrator row and role lists into `OrchestratorPicker.tsx`; the file is already 272 lines.
- `tool-display.tsx`: `DelegationRow` shows the helper's kind, `description` and model, from `sub_model`.
- Copy in `themes/pengy-default/copy/en/`, fake backend in `renderer/src/dev/`.
- Check by hand in the preview: mouse, keyboard, search, light and dark. The spec's two design artifacts are private to their owner; ask for screenshots before settling spacing and colour.

## Step 4: the gate

Branch: `feat/delegation-gate`.

- `agent/delegation-gate.ts`, on the lead only, around `task` calls for `builder` and `general-purpose`.
- Take the slot before the first `await`. Findings 1 and 7 apply.
- Changed files: compare the tree before and after, in the main folder and each writable added folder. A folder with no git gets its checks run anyway. After a restart there is no baseline, so run them then too.
- Move `runAll` and the result formatting from `check-tools.ts` to `checks/run.ts`, used by both.
- Allowed: the same condition `diagnosticsMiddleware` gets in `workChecks`, extracted into one function, and never in plan mode.
- Pass the run's abort signal to the checks. They can take 300 seconds each and `runCheck` takes no signal today, so Stop would not end them.
- Event `sub_checks`, following `sub_model` through `stream-normalizer.ts`, `events.ts` and `transcript-events.ts`, so it survives reopening.
- Prompt: the retry-once rule. Apply finding 6.

Extra test: a builder that edits, stops on an approval, is approved and finishes still gets a check result.

## Step 5: usage

Branch: `feat/helper-usage`.

- Ceiling: a counter per chat, owned by `AgentService`, that a small middleware on every helper adds to. `runBudget` notes its value when a run starts and adds the difference to `tokensThisRun`. It counts in full, like the lead. `UsageStore.spentBy` is not used here: it weights cached reads at 0.1.
- The counter is in memory, as the ceilings already are. A helper is not paused midway; the run pauses at the lead's next call.
- `usage.ts`: totals by model for one chat. Add a `thread_id` index in `schema/index.ts` and run `npm run db:generate`.
- Context meter: the table stores no role. List by model, and label a model with a role only when exactly one current role uses it.

## Step 6: workers use Build

Branch: `feat/worker-build-model`.

- `workerThreadHooks`: an `options` hook returning the Build model while Orchestrator is on. The hook also keeps the flag off, so no builder.
- `workerStarter`: create the chat with that model too, so the first run shows no "model changed" line.
- Explorer and reviewer in a worker follow the Settings choice, since the run is not orchestrated.

## Release gate

After step 4, run the three setups from the spec, three repetitions each, after you approve the cost. If Orchestrator misses any of the three targets, report the numbers and keep steps 1, 2 and 5.

## Open questions

Each has a default, used unless you say otherwise.

| Question                                                                    | Default                                         |
| --------------------------------------------------------------------------- | ----------------------------------------------- |
| Picking a model in Settings, not the composer, also turns Orchestrator off? | Yes, as the spec says "picking a single model". |
| Design's model is removed. Does Orchestrator stay on?                       | Yes, with Design set to the single model.       |
| Explore in a worker's chat                                                  | The Settings choice.                            |
| Step 1 also adds `shellGuard` to `general-purpose`                          | Yes.                                            |
| Step 3 as two pull requests                                                 | Yes.                                            |

## Before starting

The working tree has uncommitted computer use changes. Start step 1 from a clean branch off `main` so they stay out of it.
