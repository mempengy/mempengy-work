# Contributing

Thank you for helping. Read [ARCHITECTURE.md](ARCHITECTURE.md) for the map of the code. This page is how to work in it.

## Set up

You need macOS and Node.js 26.

```sh
npm install
npm run dev
```

## Before you open a pull request

Run all four. CI runs the same ones.

```sh
npm run format      # Prettier
npm run lint        # Oxlint: add no new warnings or errors
npm run typecheck
npm test
```

Keep a change to one purpose. A refactor and a behaviour change go in separate commits, so each can be reviewed and reverted alone.

## Adding a feature

Put it in `contrib/` and follow [`contrib/README.md`](contrib/README.md). If the feature needs an extension point that does not exist yet, add the extension point to `src/` first, as its own change.

## Naming

The full rules are in [CLAUDE.md](CLAUDE.md). The short version:

- Name things by what they hold or do: `pendingApprovals`, not `data`.
- Spell words out: `message`, `response`, `member`, also for callback parameters. `i`, `j`, `e` and `_` are fine.
- Booleans start with `is`, `has`, `can` or `should`. Functions start with a verb. Types and classes are nouns.
- Every `if`, `else`, `for` and `while` has braces; statements end with a semicolon.
- `tests/short-names.test.ts` fails when a file declares more abbreviated names (`cfg`, `ctx`, `ev`, `err`, `opts`, `msg`, `res`, `req`, `cb`, `fn`, `wc`, `idx`, `val`) than the baseline allows. Rename what you touch. When you have lowered a count, run `UPDATE_NAMES_BASELINE=1 npm test` and commit the new baseline. The same applies to `any` and `UPDATE_ANY_BASELINE`.
- Text that people read goes in the theme's copy files, never in JSX or in a string next to the logic.

## Writing tests

- Tests are `node:test` files in `tests/`, named `<subject>.test.ts`, in `main/`, `renderer/` or `shared/` by where the code lives.
- Name each test as a sentence about behaviour: `a failed run holds the waiting messages instead of sending them`.
- Use the fakes in `tests/support/` instead of mocks, and no Electron in unit tests. A feature can be run without Electron with `createFeatureHost` (see `tests/main/contrib.test.ts`).
- Put pure logic in `src/shared/` or a pure module so it can be tested without setup.
- `scripts/test-*.ts` are older checks that run as programs. Do not add to them; write a `node:test` file instead.

## File size

Oxlint warns above 400 lines per file and 80 per function. Treat the warning as a prompt to look for a seam: a responsibility that can move to its own module. Do not cut a class in two only to get under the number.

## Performance

The app must stay smooth. If you change the stream path, the transcript, the stores or the IPC layer, run `npm run bench` before and after and put both numbers in the pull request. `bench/README.md` says what each number means and what to do about a regression.

## Pull requests

Describe what changed and why in the first lines. Mention anything that changes a public extension point (`src/shared/contrib.ts`, the contract types, `OPEN_TO_CONTRIB`).
