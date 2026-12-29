// One user's side of the control plane: what answers their windows from data alone. What goes on between calls (a sign-in under way,
// what was last read of an account) lives as long as this; what mirrors rows is read again for each call.
import { join } from 'node:path';
import type { ContribEvent } from '@mempengy/shared/contrib';
import { createBuiltinProviders, ProviderAuthManager, ProviderRegistry } from '../../agent/providers';
import { McpManager } from '../../agent/mcp';
import type { OAuthCallbackHub } from '../../agent/mcp-auth';
import { createUserStores, type ProcessStores } from '../../boot/stores';
import type { FeatureDatabases } from '../../contrib-host/feature-databases';
import type { MainFeature } from '../../contrib-host/types';
import type { DatabaseData } from '../../data/database';
import type { CoreData } from '../../data/types';
import type { AppDb } from '../../domains';
import { DEFAULT_EGRESS_POLICY, type EgressPolicy } from '../../git-egress/egress';
import type { GitApprovals } from '../../git-egress/approvals';
import type { GitCredentials } from '../../git-credentials';
import { createHeadlessFrameServer, type FrameServer } from '../../frame-scheme';
import { createControlHandlers, type ControlDeps, type ControlHandlers } from '../../ipc/control';
import { offerManagedModels } from '../../managed-offer';
import { runAsOwner } from '../../ownership';
import { ProviderConnections } from '../../provider-connections';
import { SessionStore } from '../../sessions';
import type { Cipher } from '../../settings';
import type { BlobStore } from '../../storage';
import { ThreadStore } from '../../threads';
import { TranscriptStore } from '../../transcript-store';
import { netOver } from '../../plugins/net';
import type { UserArchives } from './archives';
import { checkedFetch } from './checked-fetch';
import { needsSignIn } from './connector-probe';
import { DocumentCopy } from './document-copy';
import { DOCUMENTS_DIR, type UserDocuments } from './documents';
import { ExtensionReader } from './extension-index';
import { createControlFeatureHost } from './feature-host';
import { CallStores, type FeatureStores } from './feature-stores';
import type { AddressPolicy } from './network';
import { ControlProjectStore } from './projects';
import { RowOAuthStore } from './row-oauth-store';
import { ControlPlugins } from './plugins';
import type { ManagedProvider } from './managed-secrets';
import { RowSettings } from './row-settings';
import { ControlSkills, type BuiltinSkill } from './skills';

/** Names where the folders of projects would be, which the control plane never has: nothing can be made under it. */
const NO_PROJECT_FOLDERS = '/dev/null/projects';

export interface UserControlParts {
  appDb: AppDb;
  records: DatabaseData;
  /** The same with the documents and uploads, as features read it. */
  core: CoreData;
  features: readonly MainFeature[];
  featureDatabases: FeatureDatabases;
  rootBlobs: BlobStore;
  documents: UserDocuments;
  archives: UserArchives;
  builtinSkills: readonly BuiltinSkill[];
  managedProviders?: readonly ManagedProvider[];
  /** What the current user has stored and may store, on a server that sets a limit. */
  storageUsage?: ProcessStores['storageUsage'];
  cipher: Cipher;
  addresses: AddressPolicy;
  /** How vendors and connectors are asked, when not by the checked `fetch`. */
  fetch?: typeof fetch;
  git: { credentials: GitCredentials; approvals: GitApprovals; policy?: EgressPolicy; changed: (ownerId: string) => void };
  runningChats: (ownerId: string) => readonly string[];
  sendToWindows: (ownerId: string, senderId: string | null, channel: string, payload: unknown) => void;
  /** Where a connector's sign-in comes back to, on a server that has a public address. */
  oauthCallback?: { url: string; hub: OAuthCallbackHub };
  /** A connector's sign-in page is about to open: this server waits for what it comes back with. */
  onSignInBegun?: (ownerId: string, page: string) => void;
}

/** What goes on between calls: settings as read, sign-ins under way, connectors. */
function openServices(parts: UserControlParts, ownerId: string, copy: DocumentCopy) {
  const { cipher, documents } = parts;
  const fetchFn = parts.fetch ?? checkedFetch(parts.addresses);
  const openExternal = (url: string) => parts.sendToWindows(ownerId, null, 'app:openExternal', url);

  const contributed = [...parts.features.flatMap((feature) => feature.providers?.() ?? []), ...(parts.managedProviders ?? [])];
  const settings = RowSettings.open(documents, { copy, ownerId, cipher, contributed });
  const providers = new ProviderRegistry(settings, {
    providers: [...createBuiltinProviders(), ...contributed],
    fetch: fetchFn
  });
  const providerAuth = new ProviderAuthManager(settings, providers, { openExternal, fetch: fetchFn });
  let reported = 0;
  providerAuth.onStateChange((state) => {
    const since = reported;
    reported = copy.mark();
    // Nobody is told a sign-in worked before it is saved.
    void copy.saved(since).then(
      () => parts.sendToWindows(ownerId, null, 'providers:authState', state),
      (error: unknown) => {
        console.warn('[control] Could not save a sign-in:', error);
        const message = 'The sign-in could not be saved. Try again.';
        parts.sendToWindows(ownerId, null, 'providers:authState', { providerId: state.providerId, status: 'error', message });
      }
    );
  });
  const connections = new ProviderConnections(settings, providers, providerAuth);
  const reader = new ExtensionReader(parts.archives, ownerId);
  const skills = new ControlSkills({ ownerId, archives: parts.archives, reader, settings, builtins: parts.builtinSkills });
  const plugins = new ControlPlugins({ ownerId, archives: parts.archives, reader, net: netOver(fetchFn), files: copy.files });
  // Commands run in the user's container, so the connectors that start one may be set up here. Nothing here ever starts them.
  const mcp = new McpManager(join(DOCUMENTS_DIR, 'mcp.json'), {
    files: copy.files,
    oauth: new RowOAuthStore(copy.files, cipher),
    atRest: { fetch: fetchFn, needsSignIn: (url) => needsSignIn(url, fetchFn) },
    open: (url) => {
      parts.onSignInBegun?.(ownerId, url);
      openExternal(url);
    },
    callbackUrl: parts.oauthCallback?.url,
    callbackHub: parts.oauthCallback?.hub,
    canRunCommands: true,
    extra: () => plugins.connectors()
  });

  return { settings, providers, providerAuth, connections, mcp, openExternal, reader, skills, plugins, fetchFn };
}

type Services = ReturnType<typeof openServices>;

/** The features' side, set up once: what they hold goes on between calls. */
interface FeatureSide {
  copy: DocumentCopy;
  services: Services;
  stores: CallStores;
  frames: FrameServer;
}

async function openFeatures(
  parts: UserControlParts,
  ownerId: string,
  { copy, services: { settings, openExternal, skills, fetchFn }, stores, frames }: FeatureSide
) {
  return createControlFeatureHost({
    ownerId,
    features: parts.features,
    databases: parts.featureDatabases,
    rootBlobs: parts.rootBlobs,
    frames,
    files: copy.files,
    core: {
      appData: parts.core,
      settings,
      get threads() {
        return stores.get().threads;
      },
      get artifacts() {
        return stores.get().artifacts;
      }
    },
    skills,
    fetch: fetchFn,
    secretsOf: (feature) => settings.featureSecrets(feature),
    send: (event: ContribEvent) => {
      parts.sendToWindows(ownerId, null, 'contrib:event', event);

      return 1;
    },
    openExternal
  });
}

/** The stores a call reads and writes, made new so that they hold nothing a container has changed since. */
function storesOpener(parts: UserControlParts) {
  const { records, rootBlobs } = parts;

  return () => {
    const threads = new ThreadStore(records.threads, records.threads);
    const transcripts = new TranscriptStore(records.transcripts, threads);
    const stores = createUserStores(
      { rootBlobs, blobs: rootBlobs.scope('blobs') },
      { appDb: parts.appDb, appData: records },
      { projects: new ControlProjectStore(records.projects, NO_PROJECT_FOLDERS), frames: { serve: () => undefined } }
    );
    const sessions = new SessionStore(threads, transcripts);

    return { threads, transcripts, sessions, stores };
  };
}

type Opened = ReturnType<ReturnType<typeof storesOpener>>;
type FeatureHost = Awaited<ReturnType<typeof createControlFeatureHost>>;

interface CallSide {
  services: Services;
  opened: Opened;
  features: FeatureHost;
}

function controlDeps(parts: UserControlParts, ownerId: string, { services, opened, features }: CallSide): ControlDeps {
  const { records, rootBlobs } = parts;
  const { settings, providers, providerAuth, connections, mcp, skills, plugins } = services;
  const { threads, transcripts, sessions, stores } = opened;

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
      changed: async (user) => parts.git.changed(user)
    },
    transfer: {
      usage: async () => {
        const chats = await threads.list();

        const storage = await parts.storageUsage?.();

        return { history: await rootBlobs.size(), workspaces: 0, chats: chats.length, ...(storage ? { storage } : {}) };
      },
      status: () => null
    },
    mcp,
    skills,
    plugins,
    sinkFor: () => ({ send: () => undefined, alive: () => false })
  };
}

/** The operator's models are listed for whoever reads their settings, and take no key of theirs. */
function offerManaged(handlers: ControlHandlers, settings: RowSettings, managed: readonly ManagedProvider[]): void {
  const read = handlers.answers['settings:get'];
  handlers.answers['settings:get'] = async (...args) => {
    await offerManagedModels(settings, managed);

    return read(...args);
  };

  const ids = new Set(managed.map((provider) => provider.meta.id));
  for (const channel of ['settings:setKey', 'settings:clearKey', 'providers:startDeviceAuth'] as const) {
    const change = handlers.answers[channel];
    handlers.answers[channel] = (senderId, provider, ...args) => {
      if (ids.has(String(provider))) {
        throw new Error('This provider is managed by the server.');
      }

      return change(senderId, provider, ...args);
    };
  }
}

export async function openUserControl(parts: UserControlParts, ownerId: string) {
  const copy = new DocumentCopy(parts.documents, ownerId, parts.cipher);
  await runAsOwner(ownerId, () => copy.load());
  // Before the first call, and waited for: what is left running when a call has been answered writes to a database that may be gone.
  await runAsOwner(ownerId, () => parts.records.projects.seed());
  const services = openServices(parts, ownerId, copy);
  const callStores = new CallStores();
  const frames = createHeadlessFrameServer();
  const features = await runAsOwner(ownerId, () => openFeatures(parts, ownerId, { copy, services, stores: callStores, frames }));
  const open = storesOpener(parts);
  const { settings, providers, providerAuth, mcp } = services;

  return {
    /** `GET /frames/*`: a page a feature shows in a chat, served from what is kept. */
    frame: (pathname: string, search?: string) => runAsOwner(ownerId, () => frames.handleRequest(pathname, search)),
    /** Runs `work` with handlers over the user's data as it is now. What it changed is saved before this returns. */
    use<Result>(work: (handlers: ControlHandlers) => Promise<Result>): Promise<Result> {
      return runAsOwner(ownerId, async () => {
        const since = copy.mark();
        await copy.load();
        settings.reload();
        await services.reader.load();
        const opened = open();
        const stores: FeatureStores = { threads: opened.threads, artifacts: opened.stores.artifacts };

        return callStores.run(stores, async () => {
          const handlers = createControlHandlers(controlDeps(parts, ownerId, { services, opened, features }));
          if (parts.managedProviders?.length) {
            offerManaged(handlers, settings, parts.managedProviders);
          }

          features.registerIpc((name, listener) => {
            handlers.answers[name] = listener;
            handlers.atRest[name] = listener;
          });
          try {
            return await work(handlers);
          } finally {
            await opened.transcripts.flushAll();
            await opened.sessions.flush();
            await copy.saved(since);
          }
        });
      });
    },
    async close(): Promise<void> {
      providerAuth.dispose();
      providers.dispose();
      await Promise.all([features.dispose(), mcp.close()]);
    }
  };
}

export type UserControl = Awaited<ReturnType<typeof openUserControl>>;
