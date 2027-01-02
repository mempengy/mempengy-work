// What the control plane and a user's container say to each other (docs/container-contract.md). Both sides import this file and nothing
// else of each other. Everything a container sends is untrusted: the agent runs as the same user and can say whatever the loop can.
import type { GitAuthMethod, GitServerInfo } from '@mempengy/shared/git-hosting/types';
import type { LentModel } from '../chat-lends';
import { z } from 'zod';

/** Raised when a message changes in a way an older side cannot read. The control plane also speaks the version before. */
export const CONTAINER_PROTOCOL_VERSION = 1;

export const CONTAINER_PATHS = {
  /** `POST`: trades a join token for a credential. */
  join: '/api/container/join',
  /** `POST`: one data operation, as `data/wire.ts` writes it. */
  operations: '/api/container/operations',
  /** WebSocket: calls, answers, events and notices. */
  events: '/api/container/events',
  /** Any method: `<gateway>/<kind>/<id>/<scheme>/<host>/<path>`. */
  gateway: '/api/container/gateway',
  /** Git over HTTP: `<git>/<host>/<path>`. */
  git: '/api/container/git',
  /** `GET`: a packed skill or plugin, `<archives>/<hash>`. */
  archives: '/api/container/archives',
  /** `PUT`, `GET`, `DELETE`: saved work of a project, `<savedWork>/<projectId>/<part>`. */
  savedWork: '/api/container/saved-work',
  /** WebSocket: raw TCP tunnel leg opened by the container for a waiting Desktop connection, `<tunnel>/<id>`. */
  tunnel: '/api/container/tunnel'
} as const;

/** The chat a gateway or git request is made for. A guide for usage and lent keys, never a proof: the agent can name another. */
export const CHAT_HEADER = 'x-pengy-chat';

/** The key a Desktop lent for a chat, encrypted by the control plane. Sent back with each request to its provider's models. */
export const LENT_KEY_HEADER = 'x-pengy-lent-key';

/** Whose secret a gateway request needs: a model provider's, a connector's, a feature's (`search`) or a git host account's. */
export type GatewayKind = 'provider' | 'connector' | 'feature' | 'git-account';

/**
 * The address on the control plane that stands for `target`. The gateway adds the secret only when the target's origin is one the
 * secret was saved for, so this is a way to write an address and gives no rights.
 */
export function gatewayUrl(serverUrl: string, kind: GatewayKind, id: string, target: string | URL): string {
  const url = new URL(target);
  const scheme = url.protocol.slice(0, -1);

  return new URL(`${CONTAINER_PATHS.gateway}/${kind}/${encodeURIComponent(id)}/${scheme}/${url.host}${url.pathname}${url.search}`, serverUrl).toString();
}

const id = z.string().min(1).max(200);

export const joinRequest = z.strictObject({ joinToken: z.string().min(1).max(500), protocolVersion: z.number().int(), imageVersion: z.string().max(200) });
export type JoinRequest = z.infer<typeof joinRequest>;

export interface JoinAnswer {
  containerId: string;
  ownerId: string;
  /** Goes up each time a container is started for the user. Everything a container with a lower number asks is refused. */
  epoch: number;
  /** Sent as `Authorization: Bearer` with every request after this one. Kept in memory only. */
  credential: string;
  /** The address of the server that holds this container. All further requests go there. */
  serverUrl: string;
  /** A container that cannot reach any server for this long, with nothing running, exits. */
  orphanExitMs: number;
}

/** Why a request is refused at the door, as `{ code, message }` with the status. */
export type RefusalCode =
  | 'bad_token'
  /** The image speaks another protocol: the control plane starts a newer one. */
  | 'version'
  /** A newer container has the user: this one stops at once and saves nothing. */
  | 'replaced'
  | 'not_allowed'
  | 'over_limit'
  | 'unavailable';

const failure = z.strictObject({ name: z.string().max(200), message: z.string().max(100_000), details: z.record(z.string(), z.unknown()).optional() });

/** Control plane to container. Values inside are written as `data/wire.ts` writes them. */
export type ControlFrame =
  | { type: 'welcome' }
  /** A window's call. Sent once; an unanswered one is sent again after a reconnect and has to be known by its ID. */
  | { type: 'call'; id: string; channel: string; senderId: string; args: unknown[]; lentModel?: LentModel }
  | { type: 'cancel'; id: string }
  /** Something the container holds a copy of changed. Not kept for later: after a reconnect everything is read again. */
  | { type: 'notice'; topic: NoticeTopic; payload?: unknown }
  /** Events up to this number arrived. */
  | { type: 'received'; sequence: number }
  /** Finish what runs until the deadline, save the work, exit. */
  | { type: 'stop'; reason: 'idle' | 'upgrade' | 'shutdown' | 'replaced'; deadlineAt: number }
  /** Open an outbound WebSocket to `<serverUrl><CONTAINER_PATHS.tunnel>/<id>` and pipe it to `127.0.0.1:<port>` if owned by `threadId`. */
  | { type: 'tunnel'; id: string; threadId: string; port: number; serverUrl?: string }
  /** Answer to a container's `clientCall` forwarded to the user's connected Desktop client. */
  | { type: 'clientAnswer'; id: string; isOk: true; value?: unknown }
  | { type: 'clientAnswer'; id: string; isOk: false; error: { name: string; message: string; details?: Record<string, unknown> } }
  | { type: 'ping' };

export type NoticeTopic = 'chat' | 'setup' | 'client';

/** Hard server-side resource bounds for the Desktop client bridge. */
export const CLIENT_BRIDGE_LIMITS = {
  maxFrameBytes: 16 * 1024 * 1024,
  maxSocketsPerUser: 8,
  maxInFlightPerUser: 16,
  callTimeoutMs: 120_000
} as const;

/** What a user's connected Desktop client(s) currently offer to their cloud container. */
export interface ClientBridgeSnapshot {
  capabilities: string[];
  threadCapabilities: Record<string, string[]>;
}

/** Control plane to Desktop over `/api/client-bridge`. */
export type BridgeServerFrame =
  { type: 'call'; id: string; feature: string; method: string; threadId: string; args: unknown[] } | { type: 'cancel'; id: string };

/** Desktop to control plane over `/api/client-bridge`. */
export const bridgeClientFrame = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('register'),
    capabilities: z.array(id).max(64),
    threadCapabilities: z.record(id, z.array(id).max(64)).optional()
  }),
  z.discriminatedUnion('isOk', [
    z.strictObject({ type: z.literal('answer'), id, isOk: z.literal(true), value: z.unknown().optional() }),
    z.strictObject({ type: z.literal('answer'), id, isOk: z.literal(false), error: failure })
  ])
]);
export type BridgeClientFrame = z.infer<typeof bridgeClientFrame>;

export const containerFrame = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('hello'), protocolVersion: z.number().int(), workspaceRoot: z.string().max(10_000) }),
  z.strictObject({ type: z.literal('ready') }),
  // Nested, so that `type` picks the answer and `isOk` picks which kind: two members with one `type` cannot be told apart.
  z.discriminatedUnion('isOk', [
    z.strictObject({ type: z.literal('answer'), id, isOk: z.literal(true), value: z.unknown().optional() }),
    z.strictObject({ type: z.literal('answer'), id, isOk: z.literal(false), error: failure })
  ]),
  // To one window, or to all of the user's. Numbered from 1; kept and sent again until received.
  z.strictObject({ type: z.literal('event'), sequence: z.number().int().positive(), senderId: id.nullable(), channel: id, payload: z.unknown() }),
  z.strictObject({
    type: z.literal('status'),
    runningChats: z.array(id).max(10_000),
    runningJobs: z.number().int().nonnegative(),
    waitingTimers: z.number().int().nonnegative(),
    /** Git projects whose work is not saved yet. */
    unsavedProjects: z.array(id).max(10_000)
  }),
  z.strictObject({ type: z.literal('clientCall'), id, feature: id, method: id, threadId: id, args: z.array(z.unknown()).max(32) }),
  z.strictObject({ type: z.literal('clientCancel'), id }),
  z.strictObject({ type: z.literal('pong') })
]);
/** Container to control plane. Checked with `containerFrame` on arrival. */
export type ContainerFrame = z.infer<typeof containerFrame>;

export type { Placement } from '@mempengy/shared/contrib';

/**
 * A file of a chat's folders, read in parts for a download. The server makes this call itself: it is no window's channel. The arguments
 * are the path, the chat or null, and where the part starts.
 */
export const FILE_PART_CHANNEL = 'files:part';
/** Internal call before a message is accepted. It can be cancelled without starting a turn. */
export const PREPARE_CHAT_CHANNEL = 'chat:prepare';
export const FILE_PART_BYTES = 4 * 1024 * 1024;

export interface FilePart {
  name: string;
  /** Of the whole file, and when it was changed: parts that disagree are not of one file. */
  size: number;
  modifiedMs: number;
  bytes: Uint8Array;
}

/** A model provider as a container knows it: whether it can be used, never with what. */
export interface ContainerProvider {
  id: string;
  isConnected: boolean;
  /** Where its requests may go. */
  origins: string[];
  /** A provider the operator configured, which the container cannot know about otherwise. */
  managed?: ManagedContainerModels;
}

export interface ManagedContainerModels {
  label: string;
  baseUrl: string;
  /** Each model's configured ID and the name the operator's service knows it by. */
  models: { id: string; model: string }[];
  /** When true, the provider auto-populates models from `/models` and unlisted IDs pass through to the gateway for admission. */
  isAutoPopulated?: boolean;
}

/** A connector the user set up. One that runs a command also brings the values it was given: it cannot work without them. */
export type ContainerConnector =
  | { id: string; name: string; isEnabled: boolean; kind: 'http'; url: string }
  | { id: string; name: string; isEnabled: boolean; kind: 'command'; command: string; args: string[]; env: Record<string, string> };

/** What an archive may be at most. A skill is smaller: what a window may upload. */
export const ARCHIVE_LIMITS = { bytes: 20_000_000, unpackedBytes: 100_000_000, files: 8000 };

export interface ContainerArchive {
  /** A marketplace's name is its own, a plugin's is its folder (`<marketplace>__<plugin>`). A skill from GitHub is named by its folder. */
  kind: 'skill' | 'githubSkill' | 'plugin' | 'marketplace';
  name: string;
  /** sha256 of the packed content, and the name it is fetched by. */
  hash: string;
  isEnabled: boolean;
}

/** A git account as a container knows it, so the agent can ask for one and features can call its server. Never its secret. */
export interface ContainerGitAccount {
  id: string;
  serverId: string;
  providerId: string;
  method: GitAuthMethod;
  label: string;
  host: string;
  pathPrefix: string;
  /** Whether the person is asked before a chat uses it. The control plane takes the yes from their answer itself. */
  isAsked: boolean;
}

export interface ContainerSetup {
  /** The settings as `settings.json` holds them. No secret is among them. */
  settings: Record<string, unknown>;
  providers: ContainerProvider[];
  connectors: ContainerConnector[];
  archives: ContainerArchive[];
  /** The hosts served at `<git>/<host>/`, such as `github.com`: git in the container is pointed at the control plane for these. */
  gitHosts: string[];
  /** The servers the person can use, for the features' providers to call. */
  gitServers: GitServerInfo[];
  gitAccounts: ContainerGitAccount[];
  /** The built-in marketplaces that were added once, so one that the user removed does not come back. */
  addedBuiltins: string[];
  /** Features' own small files by name: each one's settings (`<feature>.json`) and what a feature keeps beside them. */
  documents: Record<string, string>;
  /** What the user's connected Desktop client(s) currently bridge to this container. */
  clientBridge?: ClientBridgeSnapshot;
}

/** An entry of a list in a feature's file, told apart from the others by its number. */
export type DocumentEntry = { id: number } & Record<string, unknown>;

/** One change of a feature's file, made on the file as the control plane holds it when the change arrives. */
export type DocumentChange =
  | { type: 'set'; key: string; value: unknown }
  | { type: 'delete'; key: string }
  | { type: 'addEntry'; key: string; entry: DocumentEntry }
  | { type: 'putEntry'; key: string; entry: DocumentEntry }
  | { type: 'removeEntry'; key: string; id: number }
  | { type: 'clear' };

/** A connector the agent adds: an address or a command, never a key. */
export type NewConnector = { url: string } | { command: string; args: string[] };

/** What a `chat` notice carries: the chat as it is now, or null when it is gone. The other notices carry nothing: what they name is read again. */
export interface ChatNotice {
  id: string;
  chat: unknown;
}

/**
 * An archive is a zip of the folder's files, without the folder itself. A plugin's and a marketplace's also hold this file at their
 * root: its record as `plugins/records.ts` writes it (`InstalledRecord`, `MarketplaceRecord`), as does a GitHub skill's, whose record
 * says where it came from (`GithubSource` of `skills-library.ts`). A marketplace's holds its catalog,
 * `marketplace.json`, and may hold its repository, `repo/`; without it the container fetches it again from the record's source. A link,
 * or a path that leaves the folder, refuses the whole archive.
 */
export const PLUGIN_RECORD_FILE = 'pengy-record.json';

/** The name of an uploaded part of saved work: chosen by the container, new for every upload. */
export const SAVED_PART_NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** What only containers ask, beside the core's and the features' data operations and in the same kind of table. */
export interface ContainerData {
  setup: {
    /** Everything the loop starts from: the settings as saved, with no secret in them. */
    read(): Promise<ContainerSetup>;
    /** Skills the agent made or changed, packed. The user's own changes come from the window. */
    putSkill(name: string, archive: Uint8Array): Promise<{ hash: string }>;
    removeSkill(name: string): Promise<void>;
    /** A skill the person installed from GitHub, packed with where it came from. */
    putGithubSkill(name: string, archive: Uint8Array): Promise<{ hash: string }>;
    removeGithubSkill(name: string): Promise<void>;
    /** A plugin the container installed or updated. Whether it is switched on stays what the user last chose. */
    putPlugin(folder: string, archive: Uint8Array): Promise<{ hash: string }>;
    removePlugin(folder: string): Promise<void>;
    /** A marketplace the container added or refreshed. */
    putMarketplace(name: string, archive: Uint8Array): Promise<{ hash: string }>;
    removeMarketplace(name: string): Promise<void>;
    setBuiltinMarketplaces(repos: string[]): Promise<void>;
    /** What a feature's working half changed in one of the files it declares (`agentDocuments`). */
    changeDocument(name: string, changes: DocumentChange[]): Promise<void>;
    /** A skill the agent switched off or on. */
    setSkillEnabled(id: string, isEnabled: boolean): Promise<void>;
    setPluginEnabled(folder: string, isEnabled: boolean): Promise<void>;
    /** Refused when the name is taken, or a sign-in is still kept for it: an address can never take over another's secrets. */
    addConnector(name: string, connector: NewConnector): Promise<void>;
    removeConnector(name: string): Promise<void>;
  };
  savedWork: {
    /** What is saved of a project, newest first. The parts are fetched over HTTP. */
    list(projectId: string): Promise<SavedWork[]>;
    /**
     * Makes parts that were uploaded the project's saved work, in place of what was saved for that folder. `replaces` is the version
     * that is there (`files.part`), or null where there is none. Another one refuses the call: only a container that restored, or
     * saved, exactly what is kept may replace it.
     */
    commit(projectId: string, work: Omit<SavedWork, 'savedAt'>, replaces: string | null): Promise<void>;
    /** Drops the saved work of a folder, if it is still the version named. */
    clear(projectId: string, folder: string, replaces: string): Promise<void>;
  };
}

export interface SavedWork {
  /** The repository's folder in the project, `.` for the project itself. */
  folder: string;
  remoteUrl: string;
  branch: string;
  head: string;
  /** The uploaded parts: the bundle, and the changed files as they are. */
  bundle: { part: string; bytes: number };
  files: { part: string; bytes: number };
  savedAt: number;
}
