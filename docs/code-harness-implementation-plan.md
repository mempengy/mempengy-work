# Code harness implementation runbook

Use this with a fresh coding session in the Mempengy Work repository. The [design proposal](code-harness-plan.md) explains the tradeoffs. This runbook supplies the work order, interfaces and tests. No previous conversation is required. The starting revision was `c931e7ef`. Check the current tree before making assumptions.

**First assignment is A1.** Finish the deterministic fixes before tuning behavior. Optimize for correct, useful results first, elapsed time second and total tokens third. Never trade a missed failure, lost user edit or skipped permission for a faster run.

## Copy into a fresh session

```text
Implement A1 in docs/code-harness-implementation-plan.md.
Read the common instructions there and only the assigned card in its linked file.
Check prerequisites against the actual checkout. Work autonomously through the
regression test, smallest fix, focused tests and diff review. Do not start another
card. Return the handoff described there. No paid evals, commits or pushes.
```

Replace `A1` with any ready ID. Start each session in a checkout containing the docs and prerequisite changes, including any uncommitted files. For a longer independent run use this prompt instead.

```text
Execute A1 through A6 in docs/code-harness-implementation-plan.md in order.
Read the common instructions once. Load one card at a time and follow its tests.
After each card record the handoff and check the next prerequisite on disk.
If a previously known failure is explicitly addressed by a later assigned card,
continue and rerun the affected checks after that fix. Otherwise stop on a
blocked or unverified card. Stop after A6. No paid evals, commits or pushes.
```

## Work order

| File | Run in this order | Milestone |
| --- | --- | --- |
| [A · Reliable results](code-harness/01-results.md) | A1 → A2 → A3 → A4 → A5 → A6 | Correct checks, edit status and an offline runner |
| [B · Prompts and reads](code-harness/02-context.md) | B1 → B2 → B3 → B4 → B5 → B6 | Guidance matches capabilities, folder and visible history |
| [C · Verification](code-harness/03-verification.md) | C1 → C2 → C3 → C4 → C5 → C6 → C7 → C8 | Reproducible evidence for the current change |
| [D · Measurement](code-harness/04-measurement.md) | D1 → D2 → D3 → D4a → D4b → D4c → D4d | Comparable controls, realistic fixtures and rollback |
| [E · Experiments](code-harness/05-experiments.md) | E1–E7 individually, E9 for each candidate. E8 is offline only. | Measured changes, off until justified |

The table is a safe serial order. Each card's **Needs** line is the minimum for an independent start. A1, A2, B3 and C1 have no dependencies. D1 can start after A2. Use separate checkouts for concurrent changes and integrate one at a time. Even independent cards can touch the same tests. No card requires spawning agents.

### Choose a smaller delivery

| Desired outcome | Shortest sequence from the starting revision |
| --- | --- |
| Correct mixed-language check counts | A1 |
| Trust the edit status and direct or delegated check reports | A1 → A2 → A3 → A4 |
| Match prompt recommendations to the active tools | A2 → B1 → B2 |
| Apply package-specific guidance before editing | A2 → A3 → B3 → B4 |
| Prevent obsolete reads after context clearing | A2 → A3 → B3 → B4 → B5 → B6 |
| Start an independent offline evaluation improvement | A2 → A5 → A6 |

For example, an A1 handoff should state the failure count for each declaration order before and after the change, list the exact tests that passed, and confirm that the original compile-skip behavior survived. A green run of the pre-existing tests alone misses this regression.

For a small context, read the file introduction and extract just one card using this example from the repository root.

```sh
awk -v id=A1 '/^### / {seen = 1; show = ($2 == id)} !seen || show' docs/code-harness/01-results.md
```

For D4a–D4d extract `D4` and do only the requested suffix. Use the **Needs** line and the shared instructions above the first heading in each file. New files named by an earlier card should exist once that prerequisite has landed.

## Common instructions for every run

1. **Orient.** Read `CLAUDE.md` and the relevant section of [ARCHITECTURE.md](../ARCHITECTURE.md). Check `node --version` (Node 26), `git status --short --branch`, `git diff --stat` and `git diff --cached --stat`. Inspect pre-existing changes in files you will touch. Preserve them. Start with the named symbols and tests, then search for direct callers. Treat the actual types and tests as authoritative if a name moved.
2. **Confirm scope.** Check that the prerequisite behavior exists. If it does not, report the first missing card and evidence. If the assignment already passes, prove it with the listed tests and report any missing coverage. Avoid duplicate abstractions. The listed files are the intended write scope, including named tests. A necessary direct caller or type adjustment is in scope. Explain any expansion.
3. **Reproduce.** Run the focused tests first. Add the smallest regression that fails for the intended reason. For new behavior write a failing contract test. Separate a loading error from a failed assertion. Use temporary folders, fake executors, injected clocks and scripted models. No real credentials, network, user chats or model calls are needed for A–D.
4. **Change and verify.** Make one vertical change. Keep existing permission, sandbox, approval, cancellation, plan, multi-root, undo and helper boundaries. Use feature manifests and `src/feature-api/`. Core must not import individual features. Avoid migrations, new dependencies and unrelated refactors. Preserve Work behavior. Never edit generated output or loosen test baselines to get green.
5. **Conclude.** Rerun focused tests and the relevant checks below, inspect diffs and new files, then return the handoff. Diagnose failures you introduced and keep working on them. For an unrelated baseline failure, show the same failure before and after and finish unaffected checks. If a required test cannot run, report it as unverified. Never infer success from a tool call alone.

### Command conventions

Paths are relative to the repository root. Within cards, `agent/` means `src/main/agent/`, `checks/` means `src/main/checks/` and `eval/` means `evals/code/`. **Test** lists basenames under `tests/main/`. For `checks, java-checks` run the first command below, substituting the listed filenames on other cards. A test marked **new** is part of the deliverable.

```sh
node --import tsx --test tests/main/checks.test.ts tests/main/java-checks.test.ts
node --import tsx --test tests/architecture.test.ts
npm run typecheck
git diff --check
```

Run the architecture test for changes across boundaries. Follow the repository checks before handing off a change. Run `npm run format` on a clean starting tree and inspect its effects. In a shared dirty tree, use the local Prettier binary on only the files you changed to avoid rewriting unrelated work. Run `npm run lint`, `npm run typecheck` and `npm test`. Compare pre-existing failures separately. At the starting revision a CSS import blocks several suites until A2. Use `node --import tsx` for targeted tests if the `tsx` CLI cannot open its local pipe. Do not run the formatter over another contributor's edits.

### Handoff to the next run

Return this in the session response. For an assigned range, keep one entry per card. The next run uses the repository and this evidence, without relying on chat memory. Keep the plan itself unchanged during implementation unless asked to maintain progress here.

```text
ID and result  DONE / ALREADY COVERED / BLOCKED / UNVERIFIED / EXPERIMENT OFF
Base revision and changed paths
Reproduction before → observed behavior after
Tests and checks run, pass counts, baseline failures and skipped checks
Interface or flag introduced, default behavior and how to disable it
Outstanding risk or blocker, next ready ID and its prerequisite evidence
```

A blocked card does not authorize implementing missing prerequisites outside the assignment. Stop at the requested boundary. Keep experimental behavior disabled when evidence is missing.
