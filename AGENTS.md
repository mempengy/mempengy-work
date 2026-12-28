# Agent Instructions

Follow [CLAUDE.md](./CLAUDE.md) for code style, naming, layout, and the checks to run before you finish.

## Read in this order

1. [ARCHITECTURE.md](./ARCHITECTURE.md): the repository layout, the processes, how a message travels, how servers and computers fit together, and the table "Changing things properly" that says where each kind of change goes.
2. The README of the package you will touch (`packages/*/README.md`, `apps/*/README.md`).
3. [docs/README.md](./docs/README.md): the index of design notes. Use it to find the note behind an area (provisioning, sign-in, storage, computer use, features).
4. The tests beside the code you are changing. They show the intended behavior and the shapes the seam expects.

## Work within the architecture

- Put a change where `ARCHITECTURE.md` says it goes. If no row fits, extend the seam (a hook, a registry entry, an operation in the workspace table, a provisioner interface) and say so in the commit. Do not add a special case, a flag or a one-off branch inside the thing you are fixing.
- The core never names a feature. Features reach the core only through `packages/feature-api`. Text people read lives in `packages/themes`. Packages import each other only along the table in `ARCHITECTURE.md`.
- Tools reach files, commands, search, jobs and git only through the `Workspace` interface (`packages/core/src/workspace/`). A tool must not import `node:fs` or the sandbox, and must not know whether the workspace is local or remote.
- Anything written on behalf of a run goes through the run's lease fence. Secrets (model keys, BYOK keys, connector tokens, git tokens) never go to a computer, a log, an audit row or a command line.
- Prefer a registry to an `if (kind === …)` chain, a hook to an event when you change a result, and a small interface to the whole services bag.
- Do not rename unrelated code, weaken or skip a test to get green, or add lint warnings. The code already has some; add none.
- When behavior or an admin setting changes, update the doc that describes it in the same commit: `docs/provisioning-guide.md` for server and computer settings, `docs/helm-guide.md` and the example values files in `deploy/kubernetes/mempengy/examples/` for the chart (a new server setting that admins set through Helm needs a chart value and a test in `tests/helm-chart.test.ts`), the package README for a package, `ARCHITECTURE.md` for structure.
- Say plainly what you did not verify. No Docker engine, Kubernetes cluster, NFS server or git host has been used in tests.

## Checks

Run `npm run format`, `npm run lint`, `npm run typecheck` and `npm test` (CLAUDE.md lists them). Tests that need Postgres read `PENGY_TEST_POSTGRES`; without it they skip.

## UI & Motion

- Every interactive UI surface (popovers, menus, dialogs, drawers, state transitions) must include meaningful, smooth animations consistent with the rest of the app.
- Prefer shared primitives in `packages/ui/src/components/ui/` (`Menu` / `MenuContent` with `popover-motion`, `Modal`, `Tip`, etc.) over hand-rolled un-animated overlays.
