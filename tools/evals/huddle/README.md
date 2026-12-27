# Huddle evals

These runs ask whether a huddle beats one agent on the same task, and which huddle settings are worth their cost. Each task is a starting document with planted errors (`fixtures/`), a request, the experts it uses, a rubric and traps (`tasks.ts`).

Three setups run the same task on the same model:

- `solo`: an ordinary chat with the request.
- `hub`: a huddle where members speak only through the facilitator (`directThreads: false`).
- `threads`: the default huddle, where members talk to each other directly.

The runner uses the real agent, run coordinator, huddle service and tools, in a fresh in-memory database. The model is the only thing swapped in. A judge model scores the final document and summary against the rubric and traps, with names taken out so it cannot tell the setups apart. Drift is counted per member from its posts on the floor.

## Before you start

Set the key for the provider you use, as for the code evals (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and so on). The judge defaults to the run's own model; pass `--judge` to use another, which is less biased.

Real runs cost money. Start with one model, one task, one setup and one repetition.

## Run

```bash
npx tsx tools/evals/huddle/cli.ts list
npx tsx tools/evals/huddle/cli.ts run --model anthropic:claude-sonnet-5-5 --task pricing-saas-tiers --setup solo --reps 1
```

Each run is appended to `tools/evals/results/huddle-<time>.jsonl`. To write the table:

```bash
npx tsx tools/evals/huddle/cli.ts report tools/evals/results/huddle-<time>.jsonl --write tools/evals/huddle/RESULTS.md
```

## Does the facilitator ask first?

`scope-cli.ts` checks whether the facilitator asks clarifying questions before it hatches experts or proposes a huddle. Half of its requests (`scope-tasks.ts`) leave out something that matters, so it should ask; the other half say everything, so it should not. Each run stops at the first hatch or proposal, so no expert starts.

```bash
npx tsx tools/evals/huddle/scope-cli.ts --model anthropic:claude-sonnet-5-5 --reps 3
```

To compare with an older wording, check out that version of `src/main/huddle/prompts.ts`, run it again, and restore the file.

## Limits

- The token budget of a huddle is not enforced in the eval (the usage meter is not wired to threads), so a run is limited by its time only.
- The floor and drift count only posts on the floor. Replies inside threads are not counted.
- A huddle that is never ended is reported as `stalled`, not as a pass.
