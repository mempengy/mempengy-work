// What the control plane and a user's container say to each other (docs/container-contract.md). Both sides import this file and nothing
// else of each other. Everything a container sends is untrusted: the agent runs as the same user and can say whatever the loop can.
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
  savedWork: '/api/container/saved-work'
} as const;

/** The chat a gateway or git request is made for. A guide for usage and lent keys, never a proof: the agent can name another. */
export const CHAT_HEADER = 'x-pengy-chat';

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
  | { type: 'call'; id: string; channel: string; senderId: string; args: unknown[] }
  | { type: 'cancel'; id: string }
  /** Something the container holds a copy of changed. Not kept for later: after a reconnect everything is read again. */
  | { type: 'notice'; topic: NoticeTopic; payload?: unknown }
  /** Events up to this number arrived. */
  | { type: 'received'; sequence: number }
  /** Finish what runs until the deadline, save the work, exit. */
  | { type: 'stop'; reason: 'idle' | 'upgrade' | 'shutdown' | 'replaced'; deadlineAt: number }
  | { type: 'ping' };

export type NoticeTopic = 'settings' | 'connectors' | 'extensions' | 'projects' | 'chat' | 'approvals';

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
  z.strictObject({ type: z.literal('pong') })
]);
/** Container to control plane. Checked with `containerFrame` on arrival. */
export type ContainerFrame = z.infer<typeof containerFrame>;

/** Who answers a window's call. */
export type Placement =
  /** The control plane, from its data. */
  | 'data'
  /** The control plane, with a stored secret. */
  | 'secret'
  /** The container if one is running, else the control plane from its data. Never starts one. */
  | 'live'
  /** The container. Starts one. */
  | 'container'
  /** First a data part in the control plane, then a working part in the container with what the first gives it. */
  | 'split'
  /** Nobody on a server: Desktop's own. */
  | 'desktop';

/** A model provider as a container knows it: whether it can be used, never with what. */
export interface ContainerProvider {
  id: string;
  isConnected: boolean;
  /** Where its requests may go. */
  origins: string[];
}

/** A connector the user set up. One that runs a command also brings the values it was given: it cannot work without them. */
export type ContainerConnector =
  | { id: string; name: string; isEnabled: boolean; kind: 'http'; url: string }
  | { id: string; name: string; isEnabled: boolean; kind: 'command'; command: string; args: string[]; env: Record<string, string> };

export interface ContainerArchive {
  kind: 'skill' | 'plugin';
  name: string;
  /** sha256 of the packed content, and the name it is fetched by. */
  hash: string;
  isEnabled: boolean;
}

export interface ContainerSetup {
  /** The settings as `settings.json` holds them. No secret is among them. */
  settings: Record<string, unknown>;
  providers: ContainerProvider[];
  connectors: ContainerConnector[];
  archives: ContainerArchive[];
  /** The hosts served at `<git>/<host>/`, such as `github.com`: git in the container is pointed at the control plane for these. */
  gitHosts: string[];
}

/** What a `chat` notice carries: the chat as it is now, or null when it is gone. The other notices carry nothing: what they name is read again. */
export interface ChatNotice {
  id: string;
  chat: unknown;
}

/**
 * An archive is a zip of the folder's files, without the folder itself. A plugin's also holds this file at its root: its record as
 * `plugins/records.ts` writes it.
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
  };
  savedWork: {
    /** What is saved of a project, newest first. The parts are fetched over HTTP. */
    list(projectId: string): Promise<SavedWork[]>;
    /** Makes parts that were uploaded the project's saved work, in place of what was saved for that folder. */
    commit(projectId: string, work: Omit<SavedWork, 'savedAt'>): Promise<void>;
    clear(projectId: string, folder: string): Promise<void>;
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
