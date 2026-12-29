// One user's side of the control plane: what answers their windows from data alone. What holds something that goes on between calls
// (a sign-in under way, what was last read of an account) lives as long as this; what mirrors rows is read again for each call.
import { join } from 'node:path';
import type { ContribEvent } from '@mempengy/shared/contrib';
import { createBuiltinProviders, ProviderAuthManager, ProviderRegistry } from '../../agent/providers';
import { McpManager } from '../../agent/mcp';
import type { OAuthCallbackHub } from '../../agent/mcp-auth';
import { createUserStores } from '../../boot/stores';
import type { FeatureDatabases } from '../../contrib-host/feature-databases';
import type { MainFeature } from '../../contrib-host/types';
import type { DatabaseData } from '../../data/database';
import type { CoreData } from '../../data/types';
import type { AppDb } from '../../domains';
import { DEFAULT_EGRESS_POLICY, type EgressPolicy } from '../../git-egress/egress';
import type { GitApprovals } from '../../git-egress/approvals';
import type { GitCredentials } from '../../git-credentials';
import { createControlHandlers, type ControlDeps, type ControlHandlers } from '../../ipc/control';
import { runAsOwner } from '../../ownership';
import { ProjectStore } from '../../projects';
import { ProviderConnections } from '../../provider-connections';
import { SessionStore } from '../../sessions';
import { Settings, type Cipher } from '../../settings';
import type { BlobStore } from '../../storage';
import { ThreadStore } from '../../threads';
import { TranscriptStore } from '../../transcript-store';
import type { UserDocuments } from './documents';
import { createControlFeatureHost } from './feature-host';
import { UserFolder } from './user-folder';

export interface UserControlParts {
  appDb: AppDb;
  records: DatabaseData;
  /** The same with the documents and uploads, as features read it. */
  core: CoreData;
  features: readonly MainFeature[];
  featureDatabases: FeatureDatabases;
  rootBlobs: BlobStore;
  documents: UserDocuments;
  cipher: Cipher;
  /** A folder of this server's own, for the copies of users' documents. */
  scratchDir: string;
  git: { credentials: GitCredentials; approvals: GitApprovals; policy?: EgressPolicy };
  runningChats: (ownerId: string) => readonly string[];
  sendToWindows: (ownerId: string, senderId: string | null, channel: string, payload: unknown) => void;
  /** Where a connector's sign-in comes back to, on a server that has a public address. */
  oauthCallback?: { url: string; hub: OAuthCallbackHub };
}

const notYet = (what: string) =>
  new Proxy({}, { get: () => () => Promise.reject(new Error(`This server cannot yet change ${what} without a running container.`)) });

/** What goes on between calls: settings as read, sign-ins under way, connectors. */
function openServices(parts: UserControlParts, ownerId: string, folder: UserFolder) {
  const { cipher } = parts;
  const openExternal = (url: string) => parts.sendToWindows(ownerId, null, 'app:openExternal', url);
  const saveLater = () => void folder.persist().catch((error: unknown) => console.warn('[control] Could not save a user’s documents:', error));

  const settings = new Settings(folder.dir, cipher);
  settings.persisted.on(saveLater);
  const providers = new ProviderRegistry(settings, {
    providers: [...createBuiltinProviders(), ...parts.features.flatMap((feature) => feature.providers?.() ?? [])]
  });
  const providerAuth = new ProviderAuthManager(settings, providers, { openExternal });
  providerAuth.onStateChange((state) => parts.sendToWindows(ownerId, null, 'providers:authState', state));
  const connections = new ProviderConnections(settings, providers, providerAuth);
  // Commands run in the user's container, so the connectors that start one may be set up here. Nothing here ever starts them.
  const mcp = new McpManager(join(folder.dir, 'mcp.json'), {
    cipher,
    open: openExternal,
    callbackUrl: parts.oauthCallback?.url,
    callbackHub: parts.oauthCallback?.hub,
    canRunCommands: true
  });
  mcp.changed.on(saveLater);
  const atRestMcp = Object.assign(Object.create(mcp) as McpManager, { list: async () => mcp.configured() });

  return { settings, providers, providerAuth, connections, mcp, atRestMcp, openExternal };
}

type Services = ReturnType<typeof openServices>;

/** The stores a call reads and writes, made new so that they hold nothing a container has changed since. */
function storesOpener(parts: UserControlParts, ownerId: string, folder: UserFolder, { settings, openExternal }: Services) {
  const { records, rootBlobs } = parts;
  const databases = parts.featureDatabases;
  const projectFolders = join(parts.scratchDir, 'projects');
  let isSeeded = false;
  const openProjects = () => {
    const projects = new ProjectStore(records.projects, projectFolders, [], { isSeeding: !isSeeded, mayUse: () => false });
    isSeeded = true;

    return projects;
  };

  return async () => {
    const threads = new ThreadStore(records.threads, records.threads);
    const transcripts = new TranscriptStore(records.transcripts, threads);
    const stores = createUserStores(
      { rootBlobs, blobs: rootBlobs.scope('blobs') },
      { appDb: parts.appDb, appData: records },
      { projects: openProjects(), frames: { serve: () => undefined } }
    );
    const sessions = new SessionStore(threads, transcripts);
    const features = await createControlFeatureHost({
      ownerId,
      features: parts.features,
      databases,
      rootBlobs,
      files: folder.files,
      core: { appData: parts.core, threads, settings, artifacts: stores.artifacts },
      skills: notYet('skills') as never,
      secretsOf: (feature) => settings.featureSecrets(feature),
      send: (event: ContribEvent) => {
        parts.sendToWindows(ownerId, null, 'contrib:event', event);

        return 1;
      },
      openExternal
    });

    return { threads, transcripts, sessions, stores, features };
  };
}

type Opened = Awaited<ReturnType<ReturnType<typeof storesOpener>>>;

function controlDeps(parts: UserControlParts, ownerId: string, services: Services, opened: Opened): ControlDeps {
  const { records, rootBlobs } = parts;
  const { settings, providers, providerAuth, connections, atRestMcp } = services;
  const { threads, transcripts, sessions, stores, features } = opened;

  return {
    settings,
    providers,
    providerAuth,
    connections,
    usage: records.usage,
    isNameTaken: features.isNameTaken,
    threads,
    transcripts,
    projects: stores.projects,
    attachments: stores.attachments,
    artifacts: stores.artifacts,
    comments: stores.comments,
    sessions,
    searchFeatures: features.search,
    isBusy: (threadId) => parts.runningChats(ownerId).includes(threadId),
    gitCredentials: {
      credentials: parts.git.credentials,
      approvals: parts.git.approvals,
      policy: parts.git.policy ?? DEFAULT_EGRESS_POLICY,
      changed: async () => undefined
    } as unknown as ControlDeps['gitCredentials'],
    transfer: {
      usage: async () => {
        const chats = await threads.list();

        return { history: await rootBlobs.size(), workspaces: 0, chats: chats.length };
      },
      status: () => null
    } as unknown as ControlDeps['transfer'],
    mcp: atRestMcp,
    skills: notYet('skills') as ControlDeps['skills'],
    plugins: notYet('plugins') as ControlDeps['plugins'],
    sinkFor: () => ({ send: () => undefined, alive: () => false })
  };
}

export async function openUserControl(parts: UserControlParts, ownerId: string) {
  const folder = new UserFolder(parts.documents, ownerId, join(parts.scratchDir, Buffer.from(ownerId).toString('base64url')));
  await folder.hydrate();
  const services = openServices(parts, ownerId, folder);
  const open = storesOpener(parts, ownerId, folder, services);
  const { settings, providers, providerAuth, mcp } = services;

  return {
    /** Runs `work` with handlers over the user's data as it is now, and saves what they changed. */
    use<Result>(work: (handlers: ControlHandlers) => Promise<Result>): Promise<Result> {
      return runAsOwner(ownerId, async () => {
        await folder.hydrate();
        settings.reload();
        const opened = await open();
        const handlers = createControlHandlers(controlDeps(parts, ownerId, services, opened));
        opened.features.registerIpc((name, listener) => {
          handlers.answers[name] = listener;
          handlers.atRest[name] = listener;
        });
        try {
          return await work(handlers);
        } finally {
          await opened.transcripts.flushAll();
          await opened.sessions.flush();
          await folder.persist();
        }
      });
    },
    close(): void {
      providerAuth.dispose();
      providers.dispose();
      void mcp.close();
    }
  };
}

export type UserControl = Awaited<ReturnType<typeof openUserControl>>;
