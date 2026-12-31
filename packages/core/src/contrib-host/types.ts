import type { ImportShift } from '../transfer/shift';
import type { TextFiles } from '../json-file';
/** What a `contrib/<feature>/main.ts` is given, and what it gives back. Features import their types from here. */
import type { CommentData, CoreData } from '../data/types';
import type { DeclaredDataHalf } from '../data/database/feature-data';
import type { OperationTable } from '../data/operation-table';
import type { BlobStore } from '../storage';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { Contract, FeatureManifest } from '@mempengy/shared/contrib';
import type { ContentHit } from '@mempengy/shared/ipc/chats';
import type { ThreadMode } from '@mempengy/shared/events';
import type { ModelProfile } from '../agent/profiles';
import type { ModelProvider } from '../agent/providers';
import type { RunHooks, RunOverrides } from '../run-hooks';
import type { SandboxHandle } from '../sandbox';
import type { SearchService } from '../search';
import type { Actor } from '@mempengy/shared/actor';
import type { ArtifactStore } from '../artifacts';
import type { BrowserWindow } from 'electron';
import type { WindowObserver } from '../window-observers';
import type { FileEngine } from '../file-engine';
import type { PartRules } from '../agent/tools/claim-rules';
import type { ClaimAccess } from '../agent/tools/claim-guard';
import type { ThreadStore } from '../threads';
import type { Settings } from '../settings';
import type { FrameServer } from '../frame-scheme';
import type { TranscriptStore } from '../transcript-store';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { SkillInfo } from '@mempengy/shared/ipc';
import type { PrivilegedParts } from './privileged';
import type { FeatureSecrets } from '../settings/secrets';
import type { GitCredential } from '../git-credentials';

export type { SandboxHandle };

export interface FeatureGitAuth {
  list(): Promise<GitCredential[]>;
  tokenFor(host: string, path?: string): Promise<{ credential: GitCredential; token: string } | null>;
  tokenById(credentialId: string): Promise<{ credential: GitCredential; token: string } | null>;
  markNeedsSignIn(credentialId: string): Promise<void>;
  /**
   * Authenticated `fetch` for a git host's API.
   * On Desktop and the control plane, resolves the user's token and attaches `Authorization: Bearer ...` (marking `needsSignIn` on 401).
   * In containers, routes through the control-plane `git-account` gateway so tokens never leave the control plane.
   */
  fetchFor(host: string, baseFetch?: typeof fetch): typeof fetch;
}

export interface FeatureSkills {
  list(workspace?: string | null): SkillInfo[];
  read(id: string, workspace?: string | null): string;
}

/** The app's own stores. Only a feature with the `core-stores` capability is given them. */
/** What the pages a chat opens may reach on this machine. */
export interface LocalAccess {
  /** The ports only this chat's running jobs listen on. */
  listeningPorts(threadId: string): Promise<ReadonlySet<number>>;
  /** The chat's commands have no network, so neither do the pages made from what they produce. */
  isOffline(threadId: string): boolean;
  /** The folders whose files the chat may open, its main one first. Empty when it has none. */
  rootsOf(threadId: string): Promise<string[]> | string[];
  /** Never served, whichever folder they are in. */
  deniedPaths: readonly string[];
}

export interface CoreAccess {
  /** The app's data operations. */
  appData: CoreData;
  threads: ThreadStore;
  transcripts: TranscriptStore;
  settings: Settings;
  /** The chats' documents: text, blocks and Office files, with their versions. */
  artifacts: ArtifactStore;
  /** The comments on the chats' documents. */
  comments: CommentData;
  /** The app's sandboxed page scheme, `com.mempengy.work.frame://`: its pages reach no network. The feature that keeps such pages answers its requests. */
  frames: FrameServer;
  /** Who a chat's writes to documents are signed by. */
  actorOf: (threadId: string) => Actor;
  /** The claims on documents' parts, when a feature gives them. Read when used. */
  claims: () => ClaimAccess | undefined;
  /** The app's folder for what is made for projects, outside the chats' history. */
  workspacesDir: string;
  /** Shows a system notification when the user is in another app. */
  notifyWhenAway: (title: () => string, body: string) => void;
  /** What a chat's pages may reach on this machine: its jobs' ports and its folders' files. */
  localAccess: LocalAccess;
}

export interface FeatureContext {
  /** The app's own stores, for a feature with the `core-stores` capability; undefined for any other. */
  core?: CoreAccess;
  /** The feature's own settings file, one per user, so it needs no field in the app's `Settings`. */
  settings: {
    read<Value extends object>(defaults: Value): Value;
    write(value: object): void;
    onChange?(listener: () => void): () => void;
  };
  /** The feature's own keys, stored encrypted beside the app's and never sent to a window. "Clear data" leaves them. */
  secrets: FeatureSecrets;
  /** Shared Git provider credentials (OAuth & PAT) managed by Core, with automatic OAuth token refresh. */
  gitAuth?: FeatureGitAuth;
  /**
   * A folder for what belongs to chats; "Clear data" empties it with the history, and export and import carry its files.
   * A file may therefore come from someone else's export: validate what you read. Created when first asked for.
   */
  dataDir(): string;
  /**
   * A user-private OS cache folder for disposable feature data (e.g. bare git caches). Excluded from chat exports and
   * OS backups, hidden from sandboxed chat shell commands, and wiped on "Clear data". Created with 0700 on POSIX.
   */
  cacheDir(): string;
  /** Where small files of the feature's own go when this machine's disk is not where they are kept (a user's container). */
  keptFiles?: TextFiles;
  /**
   * The feature's data half (`MainFeature.dataHalf`), the only way to what it keeps. `operations` is the table that half declares. Every
   * call reads and writes this user's rows only, and is refused while acting for another. The feature owns cleanup of deleted chats
   * and orphaned rows.
   */
  dataClient<Families>(operations: OperationTable<Families>): Families;
  /**
   * The feature's own scoped binary object store, backed by the app's configured BlobProvider.
   */
  blobs: BlobStore;
  /**
   * The folder on this machine for what a window or a saved record names: a folder, or the address of a project's repository, which is
   * cloned if it is not here yet. Throws unless the user may work in it: on a shared server a folder may be another user's, or the
   * server's own. Call it before opening, or running git in, any folder a window or a chat names, and use what it returns.
   */
  openFolder(source: string): Promise<string>;
  /** Whether the chat is the caller's. Use it for an id that comes from the window and is not a contract's chat argument (the host checks those). */
  isOwnChat(threadId: string): boolean;
  /** Throws `Chat not found` unless the chat is the caller's. */
  assertChat(threadId: string): void;
  /** The chat with this id, or undefined when there is none or it is someone else's. Check ids that come from the window with it. */
  chat(threadId: string): { id: string; mode: ThreadMode; title: string } | undefined;
  /** The chat that owns what this one works on: its own id, or for a side chat or helper the chat it shares documents with. */
  resourceIdOf(threadId: string): string;
  /**
   * Runs `work` as the chat's owner. Use it in a timer, a listener or anything else that acts on a chat when no request is behind it, so
   * what it writes belongs to the chat's owner and not to nobody. The host already does this for hooks and `listen`. Throws
   * `Chat not found` for another user's chat.
   */
  runForChat<Result>(threadId: string, work: () => Result): Result;
  /**
   * Whether another live process is running the chat (several servers on one database). Ask before resetting work that looks left over:
   * setup also runs when a user's container opens here while their chat runs elsewhere.
   */
  isRunningElsewhere(threadId: string): Promise<boolean>;
  /** The folder the chat works in, or null when it cannot be found. */
  rootOf(threadId: string): Promise<string | null> | string | null;
  /** The app window that made the call being answered, for a handler that needs to know which window asked. Only meaningful at the start of a handler. */
  senderWindow(): BrowserWindow | undefined;
  /** Sends one of the contract's events to every window, and gives how many windows it reached. */
  push<Api, Events, Name extends keyof Events & string>(contract: Contract<Api, Events>, name: Name, payload: Events[Name]): number;
  /** Starts a program with stdin and stdout open, in the sandbox the chats' shell commands use but with no network, and the folder as its working directory. */
  spawnIsolated(cwd: string, command: string): SandboxHandle;
  /** The app's structural code search (ast-grep), or null when it does not work on this machine. */
  astGrep: SearchService['astGrep'];
  /** Call after a change to which tools the feature offers, so the next run builds its agent again. */
  invalidateAgents(): void;
  /** Read-only access to installed skills (`Plugins -> Skills`). */
  skills: FeatureSkills;
  /** Creates a chat model using the user's configured provider & usage tracking. Omit `modelRef` for the active default model. */
  createChatModel(modelRef?: string | null): Promise<BaseLanguageModel>;
  /** Opens a verified `https://` URL in the system browser (e.g. for OAuth 2.0 sign-in). */
  openExternal(url: string): void;
  /** The active persona name (may be renamed by the user or theme). */
  personaName(): string;
  /** The kind of chat (e.g. `'chat'`, `'huddle'`, `'worker'`), or undefined when not owned or unknown. */
  chatKind(threadId: string): string | undefined;
  /** What a chat's pages may reach on this machine: its jobs' ports and its folders' files. */
  localAccess?: LocalAccess;
  /** Reverse RPC bridge from a user's container to their connected Desktop client(s), when running in a container. */
  clientBridge?: FeatureClientBridge;
  /** The app's sandboxed page scheme (`com.mempengy.work.frame://`), when available. */
  frames?: FrameServer;
  /** Whether any of the user's transcripts still mentions `id` (e.g. before pruning shared visual assets). */
  mentionsInTranscripts(id: string): Promise<boolean>;
  /** Host runtime facts so features do not sniff `process.versions` or parse directory paths. */
  runtime: {
    readonly isDesktop: boolean;
    readonly partitionName?: string;
  };
}

export type FeatureHandlers<Api> = {
  [Method in keyof Api]: Api[Method] extends (...args: infer Args) => infer Result ? (...args: Args) => Result | Promise<Result> : never;
};

export interface FeatureIpc {
  id: string;
  handlers: Record<string, (...args: unknown[]) => unknown>;
  /** Where each method takes chat IDs, from the contract. The host checks them before the handler runs. */
  chats?: Readonly<Partial<Record<string, readonly number[]>>>;
}

/** The handlers of a contract; a missing or mistyped one is a compile error. */
export const implement = <Api, Events>(contract: Contract<Api, Events>, handlers: FeatureHandlers<Api>): FeatureIpc => ({
  id: contract.id,
  handlers: handlers as unknown as FeatureIpc['handlers'],
  chats: contract.chats
});

/**
 * A feature's hooks may change the model, add to the prompt and make a chat stricter. They cannot loosen its permission,
 * give it a role, or turn off its folder snapshots: those belong to the core.
 */
export type FeatureHooks = Omit<
  RunHooks,
  'options' | 'takeMessage' | 'beforeMessage' | 'onComment' | 'isInternalLine' | 'describeWork' | 'finishedWork' | 'isBackground' | 'onAnswers'
> & {
  options?: (threadId: string) => Pick<RunOverrides, 'model' | 'promptExtra' | 'permissionCap'> | undefined;
};

export interface FeatureClientBridgeCall {
  feature: string;
  method: string;
  threadId: string;
  args: unknown[];
  signal?: AbortSignal;
}

export interface FeatureClientBridge {
  /** Whether a connected Desktop client offers `capability` globally or for `threadId`. */
  has(capability: string, threadId?: string): boolean;
  /** Subscribes to changes in available Desktop bridge capabilities. */
  onChange(listener: () => void): () => void;
  /** Invokes a handler registered by `feature` on the user's connected Desktop client. */
  call<Result = unknown>(request: FeatureClientBridgeCall): Promise<Result>;
}

export interface DesktopClientBridgeHost {
  /** Opens (or reuses) a loopback tunnel to a container's listening job port for a scoped cloud chat. */
  openTunnel(scopedThreadId: string, remotePort: number): Promise<{ localPort: number; url: string }>;
  /** Stops a running cloud chat (used by global Stop shortcuts and overlays). */
  stopRemoteRun(scopedThreadId: string): Promise<void>;
  /** Whether a scoped cloud thread belongs to a connected cloud that has opted into `capability`. */
  isAllowedForThread(scopedThreadId: string, capability: string): boolean;
  /** Re-advertises bridge capabilities to all connected clouds (e.g. after a local setting changes). */
  syncCapabilities(): void;
}

export interface DesktopClientBridgeContext {
  scopedThreadId: string;
  signal: AbortSignal;
}

export interface DesktopClientBridgeHandler {
  /** Capability name advertised over the bridge. */
  capability: string;
  /** True when this capability is toggled per chat in addition to the per-cloud trust gate. */
  isPerThread?: boolean;
  /** Whether this Desktop machine can currently provide this capability. */
  isAvailable?: () => boolean;
  /** Additional capabilities to advertise while this handler is opted in and available (e.g. mode hints). */
  extraCapabilities?: () => readonly string[];
  /** Methods callable by the container over the client bridge. `scopedThreadId` is already scoped to its place. */
  handlers: Record<string, (context: DesktopClientBridgeContext, ...args: unknown[]) => unknown | Promise<unknown>>;
  /** Called when Desktop observes an `interrupt` event from a remote cloud chat. */
  onRemoteInterrupt?: (scopedThreadId: string, requests: unknown[]) => void;
  /** Called when Desktop sends `agent:resume` decisions for a remote cloud chat. */
  onRemoteResume?: (scopedThreadId: string, decisions: unknown[]) => void;
  /** Called when a cloud is disconnected, removed, or this capability is toggled off for that cloud. */
  onPlaceDisabled?: (placeId: string) => void;
  /** Called once when Desktop attaches its bridge host helpers. */
  attachHost?: (host: DesktopClientBridgeHost) => void;
}

export interface FeatureRuntime extends Omit<PrivilegedParts, 'tools' | 'hooks' | 'describeChat'> {
  /** Read every time an agent is built. Each tool needs an entry in the manifest's `tools`. */
  tools?: () => StructuredToolInterface[];
  /** Desktop-side reverse RPC handler exposed to connected cloud containers when the user opts in. */
  clientBridge?: DesktopClientBridgeHandler;
  /** Told when an app window is made, navigates, is about to close, and when the last one has closed. A window that exists when the feature starts counts as made. */
  windows?: WindowObserver;
  hooks?: FeatureHooks;
  ipc?: FeatureIpc;
  onThreadDeleted?: (threadId: string) => void | Promise<void>;
  /** A chat was forked: copy what you keep for it. Side chats share the original's documents and are not forks. */
  onThreadForked?: (fromThreadId: string, toThreadId: string) => void | Promise<void>;
  /** What the feature says about a chat it made, in a few words ("member:CFO [idle]"): shown where chats are listed and read. Undefined for any other chat. */
  describeChat?: (threadId: string) => string | undefined;
  /**
   * Chats of the feature's own that match what the user typed in the search box, best first. The app joins them with the hits in the
   * chats' transcripts, so a feature finds what it keeps in its own database and the core joins none of its tables. Keep it quick: it
   * runs on every key press. Return at most `limit`, each with a `snippet` where HIT_START and HIT_END (`src/shared/search.ts`) mark the match.
   */
  search?: (query: string, limit: number) => ContentHit[];
  /** What of the feature's own data goes into an export: JSON-serializable. Leave out for a feature that keeps nothing worth moving. */
  exportData?: () => unknown;
  /**
   * What `exportData` gave, from an export being imported. `importedChatIds` are the chats the import brought in: chats already here
   * are left as they are, so ignore what belongs to any other. `shift` says where the app's own documents and comments went, for what
   * points to them. Whoever wrote the file may not be this app: validate what you read.
   */
  importData?: (exported: unknown, importedChatIds: ReadonlySet<string>, shift: ImportShift) => void | Promise<void>;
  /** Called once at start with the ids of every chat that exists: delete what belongs to any other (a crash can leave rows behind). */
  sweepOrphans?: (liveChatIds: ReadonlySet<string>) => void | Promise<void>;
  /** Wait for writes scheduled by synchronous hooks before completing an IPC request or closing. */
  flush?: () => Promise<void>;
  /**
   * Work under way that closing would cut off (a run of the feature's own, a child process mid-task, a sign-in waiting for its answer).
   * The user's container is not closed while this is true.
   */
  isBusy?: () => boolean;
  /** This user's container is closing: stop timers, child processes and listeners. Called before the database closes. */
  onQuit?: () => void | Promise<void>;
  /** Hooks that decide more than the restricted ones above (a role, who takes a message). Needs the `full-hooks` capability. The parts above that need a capability (see `CAPABILITIES`) are ignored without it. */
  fullHooks?: RunHooks;
}

/** What a feature gives the e2e check for its tools: they join the check's agent, and the check asks for a report when the run is over. */
export interface DevBench {
  tools: () => StructuredToolInterface[];
  /** Lines saying what the run left behind (the browser's open tabs), for the chat with this id. */
  report: (threadId: string) => string[];
  destroy: () => void;
}

/** What a feature kept for the user, as the gateway reads it. */
export interface KeptByFeature {
  secret(name: string): string | undefined;
  /** A file of the settings folder, whole. */
  file(name: string): string | undefined;
}

export interface GatewaySecretRule {
  kind: 'feature' | 'git-account';
  /** The headers to add and the origins they may be sent to, for the secret `id` names. Nothing when the user has none. */
  find(request: { id: string; target: URL }, kept: KeptByFeature): { origins: readonly string[]; headers: Record<string, string> } | undefined;
}

/** `implement` for the methods one side of a server answers: the control plane's, which are `data`, `secret` and `live` at rest. */
export const implementPart = <Api, Events>(contract: Contract<Api, Events>, handlers: Partial<FeatureHandlers<Api>>): FeatureIpc => ({
  id: contract.id,
  handlers: handlers as unknown as FeatureIpc['handlers'],
  chats: contract.chats
});

/**
 * What a feature is given where no agent is: the control plane of a server whose users have containers. Everything in it reads and
 * writes kept data; nothing is kept in memory from one call to the next unless the feature does that itself.
 */
export interface ControlContext extends Pick<
  FeatureContext,
  'settings' | 'secrets' | 'gitAuth' | 'dataClient' | 'chat' | 'isOwnChat' | 'assertChat' | 'resourceIdOf' | 'skills' | 'openExternal' | 'personaName' | 'push'
> {
  /** Small files of the feature's own, kept with the user's documents. A name may not repeat one of another feature's. */
  files: TextFiles;
  /** How anything outside is asked: an address a person typed must not reach the server's own network. */
  fetch: typeof fetch;
  /** The sandboxed pages this feature serves from what is kept. */
  frames: FrameServer;
  /** The app's stored data, for a feature with the `core-stores` capability. */
  core?: Pick<CoreAccess, 'appData' | 'threads' | 'settings' | 'artifacts'>;
}

export interface ControlHalf {
  /** Handlers of the `data` and `secret` methods, and of the `live` ones as answered when no container is ready. */
  ipc?: FeatureIpc;
  isNameTaken?: (name: string) => boolean | Promise<boolean>;
  search?: (query: string, limit: number) => ContentHit[] | Promise<ContentHit[]>;
  /** Ends what a call left going, such as a sign-in waiting for the person, when the server closes. */
  dispose?: () => void | Promise<void>;
}

export interface MainFeature {
  manifest: FeatureManifest;
  /** The feature's side in the control plane. Set up once for each user, apart from `setup`, which runs where the agent is. */
  controlSetup?: (context: ControlContext) => ControlHalf | Promise<ControlHalf>;
  /** Serves the feature's sandboxed pages in the control plane, from what is kept, for each user. */
  controlPages?: (context: ControlContext) => void;
  /** Asked before anything else is made, because settings need to know every provider. */
  providers?: () => ModelProvider[];
  profiles?: readonly ModelProfile[];
  /** What to do with the files of the formats the feature owns, by format: see `FileEngine`. Code and no state, registered once per process. */
  fileEngines?: Record<string, FileEngine>;
  /**
   * What the parts of the feature's kinds of artifact are called, by kind, for claims. A kind with none has only its page. Code and no
   * state, registered once per process.
   */
  partRules?: Record<string, PartRules>;
  /**
   * Which files the feature's working half writes with `settings` or `keptFiles` and wants kept, where the agent works in a user's
   * container. Its settings file is `<id>.json`.
   */
  agentDocuments?(name: string): boolean;
  /** Which of the feature's secrets the gateway may add to a container's request, on a server whose users have containers. */
  gatewaySecrets?: GatewaySecretRule;
  /** What the feature keeps and the operations on it: `packages/features/src/<id>/data/`. Its database is opened before `setup`. */
  dataHalf?: DeclaredDataHalf;
  /**
   * Runs once for each user, maybe many times in one process. What it makes is that user's alone, so state belongs inside it and never
   * at module level.
   */
  setup?: (context: FeatureContext) => FeatureRuntime | Promise<FeatureRuntime>;
  /**
   * Stand-alone checks for developers, by the name given in `PENGY_SPIKE`: each runs instead of the app and ends it. Load what a check
   * needs inside it, so a normal launch never reads it.
   */
  devChecks?: Record<string, () => Promise<void>>;
  /** The feature's tools for the e2e check (`PENGY_SPIKE=e2e`), which has no app around it: made with the window the check opens. */
  devBench?: (window: BrowserWindow) => Promise<DevBench>;
}
