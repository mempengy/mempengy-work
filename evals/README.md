# Code agent evals

These runs measure the code agent on real models. Each task is a small Node project with a request and a check. The runner uses the same `AgentService`, tools, middleware and model providers as the app, in a throwaway git folder. The check looks at the finished folder, not at what the model said.

Use it to answer two questions: does a change to the harness make the agent pass more or fewer tasks, and does it make a run cost more or less.

## Before you start

- Node and the repo's dependencies (`npm install`).
- A key for each provider you want to test, set in the environment:

| Provider | Variable | Model id example |
| --- | --- | --- |
| Anthropic | `ANTHROPIC_API_KEY` | `anthropic:claude-sonnet-5-5` |
| OpenAI | `OPENAI_API_KEY` | `openai:gpt-5` |
| Google | `GOOGLE_API_KEY` | `google:gemini-2.5-pro` |
| OpenRouter | `OPENROUTER_API_KEY` | `openrouter:<vendor>/<model>` |
| OpenCode Zen | `OPENCODE_API_KEY` | `opencode:<model>` |
| OpenCode Go | `OPENCODE_GO_API_KEY` | `opencode-go:<model>` |
| Ollama | none (local server) | `ollama:<model>` |

Model ids are `provider:model`, like in the app. The runner never reads the app's saved keys.

Real runs cost money. Start with one model, one task and one repetition.

## Run

List the tasks:

```bash
npx tsx evals/code/cli.ts list
```

Run one task once:

```bash
npx tsx evals/code/cli.ts run --model anthropic:claude-sonnet-5-5 --task fix-off-by-one
```

Run every task three times on two models:

```bash
npx tsx evals/code/cli.ts run --model anthropic:claude-sonnet-5-5 --model openai:gpt-5 --reps 3
```

Flags:

- `--model <id>`: repeat it to compare models. Required.
- `--task <id>`: repeat it to pick several. Default is all tasks.
- `--reps <n>`: runs per task and model. Default 1. Use 3 or more when comparing, since one run is noisy.
- `--profile <id>`: run with this model profile (`src/main/agent/profiles`) in place of the model's own. `auto` is the model's own, and repeating the flag compares them: `--profile auto --profile base`.
- `--keep`: leave the working folder in the system temp folder, to see what the agent did. Its path is printed and saved with the result.
- `--explore <id>`, `--research <id>`, `--quick <id>`: a model of its own for that helper work, as in the app's Settings. Without one, helpers use the run's model.
- `--prices <file>`: add costs to the report. See below.

Each run prints one line (PASS or FAIL, seconds, model calls, tokens, how it ended). A summary table follows, and every run is appended to `evals/results/<time>.jsonl`. Result files are gitignored.

## Costs

The app knows no prices, so give them in a file, in dollars per million tokens:

```json
{
  "anthropic:claude-sonnet-5-5": { "input": 1, "cachedInput": 0.1, "cacheWrite": 1.25, "output": 5 }
}
```

The numbers above are only an example: take yours from the provider's price list. `cachedInput` and `cacheWrite` are charged as `input` when left out. The report then shows the cost of each model, and `cost/pass`: what all runs of a row cost, failures included, divided by the passed ones. It shows `?` when a model has no price. The file works on saved results too:

```bash
npx tsx evals/code/cli.ts report evals/results/a.jsonl --prices prices.json
```

## Compare two runs

Put the files side by side to see the effect of a change. Run before, change the harness, run after, then:

```bash
npx tsx evals/code/cli.ts report evals/results/before.jsonl evals/results/after.jsonl
```

Each row is a model and the profile it ran with. With several files, each is shown once per file (`model@file`), so two runs of one model are two rows.

## What is recorded

For each run: pass or fail and the check's detail, how the run ended (`done`, `asked`, `stopped`, `error`, `timeout`), seconds, model calls, input, output and cached tokens (in total and by model), the largest single input, tool calls by name, tool errors, loop-guard warnings and refusals, and compactions.

How to read it:

- **Pass rate** is the main result. A task a good model fails in 3 of 5 runs says more about the task than the model.
- **Input tokens** grow with every call, so compare medians. Cached tokens show prompt-cache use.
- **Loop warnings and refusals** above zero mean the agent repeated an identical call. A rise after a change is a regression.
- **Compactions** should appear only on `find-bug-in-large-project`, which uses a small window on purpose.
- **`asked`** means the agent stopped to ask the user. The run is still judged on the folder.

## Tasks

Defined in `evals/code/tasks.ts`, `feature-tasks.ts` and `repair-tasks.ts`. Each has the project files, the prompt, a check, and a reference solution.

| Id | What it checks |
| --- | --- |
| `fix-off-by-one` | Find a bug from a failing test and fix the code, not the test. |
| `implement-from-spec` | Write a function from a written spec. |
| `rename-across-files` | Rename a function in code and docs, and leave a similar name alone. |
| `find-bug-in-large-project` | Find one bug among 22 long files with a 24k window. |
| `answer-from-code` | Answer a question about the code without changing any file. |
| `multi-rule-edit` | Apply discount, tax and rounding rules in one file. |
| `root-cause-in-helper` | Fix a shared helper, not the module where the symptom shows. |
| `fix-async-race` | Fix a race without blocking other accounts or jamming after a failure. |
| `add-by-convention` | Add a command the way the others are done. |
| `field-through-layers` | Add a field to the model, storage, command line and listing. |
| `change-signature-callers` | Change what a shared function takes and follow it into every caller. |
| `one-rule-for-three` | Replace three different checks with one shared one. |
| `new-status-everywhere` | Add an order status and handle it in stock, messages and revenue. |
| `make-storage-async` | Move to an asynchronous backend and await it all the way up. |
| `add-export-format` | Add an export format with its registry entry, help and errors. |
| `one-unit-throughout` | Convert seconds to milliseconds once and rename what carries them. |
| `wrong-suspect` | The request blames the cache, but the writers are at fault. |

`root-cause-in-helper`, `fix-async-race`, `add-by-convention` and the eight below them are also checked by tests the agent never sees. Those eight change several files.

To add a task, add an `EvalTask` to `TASKS`. Keep it small, plain Node with no installs, and give it a `solution`. `tests/main/eval-runner.test.ts` then checks automatically that the task fails at the start and passes with the solution.

## Checking the runner itself

The runner is tested with a scripted model, so this needs no key and costs nothing:

```bash
npx tsx --test tests/main/eval-runner.test.ts
```

## Limits

- The harness features (tool deferral, result clearing, loop guard) are on or off only as a profile sets them; anything a profile cannot set is compared one commit against another.
- Tasks run in Code mode only. Work-chat tool deferral is not covered.
- Seventeen small tasks are few. Expect them to show regressions and cost better than they rank models or profiles.
- A run stops after 15 minutes, and the agent's own token ceiling applies.
