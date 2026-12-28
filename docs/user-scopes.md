# One container per user

Status: **being built** on `dev-b17mh5`. Extends [hub-tenancy.md](hub-tenancy.md) and [hub-tenancy-features.md](hub-tenancy-features.md).

## Why

Features and services were made once, when the process started, with no user around. Whatever such an object kept in a field was shared by every user: memory notes, experts, huddle settings, OAuth refreshes, sign-in codes, usage limits. Looking the user up on each call does not help an object that looked once. And work with no user behind it quietly became the `local` user, so nothing failed.

The rule now: **an object that can hold something of a user's is made for that user.** A feature is never told whose it is, and has no way to reach another user's.

## The two scopes

**Process scope**, one per process, a short reviewed list. Holds nothing of a user's except behind an explicit owner or a chat ID whose owner is checked: database pool, feature database connections (and their migrations), blob store, thread cache, transcripts, sessions, run leases, checkpointer, cluster, sandbox, job processes, compute runtimes, git egress, provisioning, snapshots, plugins and skills on disk, lent keys (`TurnKeys`), managed (operator) providers.

**User scope**, one per user, made on first use: settings, connectors (MCP), provider registry with its own built-in provider instances, provider sign-in, artifact/comment/attachment stores and event bus (features attach to them), every feature, agent service, run coordinator, message submission, comment asks, usage recorder, IPC handlers.

Process code never holds a user object. When it has something to tell a user (a job ended, a computer gave up, another server asks), it finds the container by owner and enters it.

## Contract

These names are fixed, so that pieces built separately fit.

```ts
// packages/core/src/boot/user-containers.ts
export interface UserContainer {
  readonly ownerId: string;
  /** Runs work as this user. Everything a container starts is started inside it, so timers and listeners keep the user. */
  run<Result>(work: () => Result): Result;
  readonly handlers: Record<string, (senderId: string, ...args: unknown[]) => unknown>;
  /** Whether a run, job, timer or sign-in is under way, so it must not be closed. */
  isBusy(): boolean;
  close(): Promise<void>;
}
export class UserContainers<Container extends UserContainer = UserContainer> {
  constructor(open: (ownerId: string) => Promise<Container>, options?: { idleMs?: number });
  /** The user's container, opened on first use. Concurrent calls share one opening; a failed opening is not kept. */
  of(ownerId: string): Promise<Container>;
  /** Only if it is open already: for telling a user something that matters only while they have one. */
  ifOpen(ownerId: string): Container | undefined;
  all(): Container[];
  closeAll(): Promise<void>;
}

// packages/core/src/ownership.ts
/** What work with no user does. 'single-user' (Desktop, CLI, unit tests): it is `local`'s. 'log': as that, with one warning per place. 'refuse': it throws. */
export type MissingOwnerPolicy = 'single-user' | 'log' | 'refuse';
export function setMissingOwnerPolicy(policy: MissingOwnerPolicy): void;
/** The plugin takes an owner it is bound to: a query made while acting for someone else is refused; with nobody acting it is the bound owner's. */
new OwnerScopePlugin(map, { boundTo?: string })

// packages/core/src/contrib-host
/** Process scope: opens each feature's database once and migrates it once. */
export function createFeatureDatabases(open: OpenFeatureDatabase): FeatureDatabases;
interface FeatureDatabases { viewFor<Schema>(ownerId: string, featureId: string, migrations: FeatureMigrations): Promise<FeatureDb<Schema>>; close(): Promise<void> }
/** Process scope: what a feature gives that is code and no state. Once per process. */
export function registerFeatureStatics(features: readonly MainFeature[]): void;
/** User scope. `deps.ownerId` says whose; settings, secrets, folders and database are bound to it. Does not close databases. */
createFeatureHost(features, { ...deps, ownerId, databases })
host.isBusy(): boolean

interface MainFeature { fileEngines?; partRules?; providers?; setup? /* once per user */ }   // the first two move here from FeatureRuntime
interface FeatureRuntime { /** Work under way that closing would cut off. */ isBusy?(): boolean; onQuit? /* this user's container closes */ }
```

- `ownerDirectory(dir, ownerId)` takes the owner explicitly; `scopeStoreToOwner` and its Proxy go away.
- Settings changed by another server are read again **in place** (`Settings.reload()`), since containers hold direct references.
- `CoreRuntime.handlers[channel](sender, ...args)` stays as it is for callers: it finds the current user's container and calls its handler inside it. The `local` container opens at start, which gives the channel list and surfaces a broken set-up at once.
- Cluster `serve` handlers and IPC registration happen once per process and route by owner.
- Desktop opens one container, `local`, through the same code.

## Rules for features

1. Keep state in what `setup` makes, never at module level.
2. `setup` runs once per user, maybe many times in a process, and may run again for the same user after an idle close. It must not assume it is the only one, bind a fixed port or path, or reset rows another live process owns.
3. `onQuit` stops timers, child processes and listeners. `isBusy` says when closing would lose work.
4. No imports from `ownership`.
