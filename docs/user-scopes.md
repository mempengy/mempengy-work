# One container per user

Extends [hub-tenancy.md](hub-tenancy.md) and [hub-tenancy-features.md](hub-tenancy-features.md).

## Why

Features and services used to be made once, when the process started, with no user around. Whatever such an object kept in a field was shared by every user: memory notes, experts, huddle settings, OAuth refreshes, sign-in codes, usage limits. Looking the user up on each call does not help an object that looked once. And work with no user behind it quietly became the `local` user's, so nothing failed.

The rule now: **an object that can hold something of a user's is made for that user.** A feature is never told whose it is, and has no way to reach another user's.

## The two scopes

**Process scope**, one per process. It holds nothing of a user's except behind an explicit owner, or a chat ID whose owner is checked: the database pool, the feature database connections and their migrations, the blob store, the thread cache, transcripts, sessions, run leases, the checkpointer, the cluster, the sandbox, job processes, compute runtimes, git egress, provisioning, snapshots, plugins and skills on disk, lent keys (`TurnKeys`) and the operator's (managed) providers. See `ProcessScope` in `boot/user.ts`.

**User scope**, one per user, made on first use: settings, connectors (MCP), the provider registry with its own built-in provider instances, provider sign-in, the artifact, comment and attachment stores and their event bus (features attach to them), every feature, the agent service, the run coordinator, message submission, comment asks, the usage recorder and the IPC handlers.

Process code never keeps a user's object. When it has something to tell a user (a job ended, a computer gave up, another server asks), it finds the container by owner and enters it (`boot/routing.ts`).

## Containers

`UserContainers` (`packages/core/src/boot/user-containers.ts`) opens and closes them. `boot/user.ts` says what one is made of; `apps/server/src/boot-user.ts` and `apps/desktop/src/bootstrap.ts` add what their app needs.

- A container is opened on first use, as its user, outside the request that asked for it, so that nothing it starts keeps what that request lent. Calls that arrive together share one opening. A failed opening is not kept.
- `CoreRuntime.handlers[channel]` finds the caller's container and calls its handler inside it. The `local` user's container opens at start: it gives the list of channels, and a broken set-up shows at once.
- A server closes a container after 30 idle minutes, never the `local` one, and never one that is busy (a run, a job, a timer or a sign-in under way) or has a call in it. Desktop opens one container, `local`, through the same code.
- Closing waits for the runs being got ready and the turns being recorded, for up to half of the time the whole closing has. From then on no waiting message is sent and no chat is woken. A run that was got ready meanwhile is not sent to the model: the next start finds it cut off.
- When another server changes a user's settings or connectors, an open container reads them again in place, since things hold them directly.

## Ownership

- Every database query is narrowed to the owner of the work it is made in (`ownership.ts`). Work carries its owner through `await`s, timers and listeners.
- A server refuses work with no user behind it (`setMissingOwnerPolicy('refuse')`). Desktop, the CLI and tests take it as `local`'s. System work that is meant to see every user's rows says so with `runUnscoped`.
- Each user's settings, connectors, feature settings and feature folders are in `ownerDirectory(dir, ownerId)`. The `local` user keeps `dir` itself.
- Each feature database is opened and migrated once. A user's feature gets a view bound to them: a query made while acting for someone else is refused.
- File engines and part rules are code with no state. They are registered once per process.
- On a server with many users, only `local`, the one user of a server that has one, may clear or reset everything. Others are told only what they have stored themselves.

## Rules for features

1. Keep state in what `setup` makes, never at module level.
2. `setup` runs once per user, maybe many times in a process, and may run again for the same user after an idle close. It must not assume it is the only one, bind a fixed port or path, or reset rows another live process owns.
3. `onQuit` stops timers, child processes and listeners. `isBusy` says when closing would lose work.
4. Do not import from `ownership`. In a timer or a listener that acts on a chat, use `context.runForChat`.

## What the lint checks

`tools/lint/user-scopes.js`, switched on in `.oxlintrc.json`:

- `no-ownership`: nothing in `packages/features/src` imports `ownership` or names `currentOwnerId`, `runAsOwner` or `runUnscoped`.
- `no-module-state`: no top-level `let`, and no top-level value that a function in the same file changes, in the core, the server and the server half of features. What is rightly one per process has a disable comment that says why it is nobody's. The rule does not see a change made from another file, or one made through a method it does not know, such as `register`.

## Still shared

Plugins, user skills, snapshots and workspace folders on disk. See the known gaps in [hub-tenancy.md](hub-tenancy.md).
