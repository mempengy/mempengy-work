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
import type { GitCredentials } from '../../git-credentials';
import { createHeadlessFrameServer, type FrameServer } from '../../frame-scheme';
import { createControlHandlers, type ControlDeps, type ControlHandlers } from '../../ipc/control';
import type { TextFiles } from '../../json-file';
import { offerManagedModels } from '../../managed-offer';
import { runAsOwner } from '../../ownership';
import { ProviderConnections } from '../../provider-connections';
import { SessionStore } from '../../sessions';
import type { Cipher, Settings } from '../../settings';
import type { BlobStore } from '../../storage';
import { ThreadStore } from '../../threads';
import { TranscriptStore } from '../../transcript-store';
import { netOver } from '../../plugins/net';
import type { UserArchives } from './archives';
import { checkedFetch } from './checked-fetch';
import { needsSignIn } from './connector-probe';
import type { Rows } from './document-rows';
import { DOCUMENTS_DIR, filesOver, type UserDocuments } from './documents';
import { ExtensionReader } from './extension-index';
import { createControlFeatureHost } from './feature-host';
import { CallStores, scopedStore } from './feature-stores';
import type { AddressPolicy } from './network';
import type { OAuthPendingStates } from './oauth-states';
import { ControlProjectStore } from './projects';
import { RowOAuthStore } from './row-oauth-store';
import { ControlPlugins } from './plugins';
import type { ManagedProvider } from './managed-secrets';
import { ControlSkills, type BuiltinSkill } from './skills';
import { openLockedSettings } from './user-settings';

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
  git: { credentials: GitCredentials; policy?: EgressPolicy; changed: (ownerId: string) => void };
  runningChats: (ownerId: string) => Promise<readonly string[]>;
  sendToWindows: (ownerId: string, senderId: string | null, channel: string, payload: unknown) => void;
  /** Where a connector's sign-in comes back to, on a server that has a public address. */
  oauthCallback?: { url: string; hub?: OAuthCallbackHub };
  /** Shared PostgreSQL store for pending connector OAuth and provider device-code sign-ins. */
  oauthStates?: OAuthPendingStates;
}

interface RequestDocuments {
  files: TextFiles;
  scratch: TextFiles;
  queueWrite: (save: () => Promise<unknown>) => void;
  flushBackground: () => Promise<void>;
}

/** Per-call `TextFiles` backed by `CallStores`, so concurrent requests never share mutable document buffers. */
function openRequestDocuments({
  documents,
  ownerId,
  cipher,
  callStores,
  initialRows
}: {
  documents: UserDocuments;
  ownerId: string;
  cipher: Cipher;
  callStores: CallStores;
  initialRows: Rows;
}): RequestDocuments {
  let backgroundTail: Promise<unknown> = Promise.resolve();
  let backgroundError: unknown;
  const rowsOf = () => callStores.currentOrUndefined()?.rows ?? initialRows;
  const queueWrite = (save: () => Promise<unknown>) => {
    const active = callStores.currentOrUndefined();
    if (active) {
      active.queueWrite(save);
    } else {
      backgroundTail = backgroundTail.then(save).catch((error: unknown) => {
        backgroundError ??= error;
      });
    }
  };

  const files: TextFiles = {
    read: (file) => filesOver(rowsOf(), cipher).read(file),
    write: (file, text) => filesOver(rowsOf(), cipher, (changes) => queueWrite(() => documents.write(ownerId, changes))).write(file, text)
  };
  const scratch: TextFiles = {
    read: (file) => filesOver(rowsOf(), cipher).read(file),
    write: (file, text) => filesOver(rowsOf(), cipher, () => undefined).write(file, text)
  };

  return {
    files,
    scratch,
    queueWrite,
    async flushBackground() {
      await backgroundTail;
      if (backgroundError !== undefined) {
        const error = backgroundError;
        backgroundError = undefined;
        throw error;
      }
    }
  };
}

/** What goes on between calls: settings view, sign-ins, connectors. */
function openServices(parts: UserControlParts, ownerId: string, requestDocuments: RequestDocuments) {
  const { cipher, documents } = parts;
  const fetchFn = parts.fetch ?? checkedFetch(parts.addresses);
  const openExternal = (url: string) => parts.sendToWindows(ownerId, null, 'app:openExternal', url);

  const contributed = [...parts.features.flatMap((feature) => feature.providers?.() ?? []), ...(parts.managedProviders ?? [])];
  const settings = openLockedSettings({
    documents,
    ownerId,
    scratch: requestDocuments.scratch,
    queueWrite: requestDocuments.queueWrite,
    cipher,
    contributed
  });
  const providers = new ProviderRegistry(settings, {
    providers: [...createBuiltinProviders(), ...contributed],
    fetch: fetchFn
  });
  const providerAuth = new ProviderAuthManager(settings, providers, { openExternal, fetch: fetchFn });
  providerAuth.onStateChange((state) => {
    // Nobody is told a sign-in worked before it is saved.
    void requestDocuments.flushBackground().then(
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
  const plugins = new ControlPlugins({ ownerId, archives: parts.archives, reader, net: netOver(fetchFn), files: requestDocuments.files });
  const callbackHub = parts.oauthStates
    ? { waitForCallback: (expectedState: () => string, timeoutMs?: number) => parts.oauthStates!.waitForConnector(expectedState, timeoutMs) }
    : parts.oauthCallback?.hub;
  // Commands run in the user's container, so the connectors that start one may be set up here. Nothing here ever starts them.
  const mcp = new McpManager(join(DOCUMENTS_DIR, 'mcp.json'), {
    files: requestDocuments.files,
    oauth: new RowOAuthStore(requestDocuments.files, cipher),
    atRest: { fetch: fetchFn, needsSignIn: (url) => needsSignIn(url, fetchFn) },
    open: (url) => openExternal(url),
    callbackUrl: parts.oauthCallback?.url,
    callbackHub,
    ...(parts.oauthStates && parts.oauthCallback
      ? {
          onRedirect: (redirect) =>
            parts.oauthStates!.saveConnector({
              ownerId,
              connectorName: redirect.name,
              state: redirect.state,
              payload: {
                serverUrl: redirect.serverUrl,
                callbackUrl: parts.oauthCallback!.url,
                authConfig: redirect.authConfig,
                verifier: redirect.verifier,
                discovery: redirect.discovery as never
              }
            }),
          onCancelSignIn: (name) => parts.oauthStates!.cancelConnector(ownerId, name)
        }
      : {}),
    canRunCommands: true,
    extra: () => plugins.connectors()
  });

  return { settings, providers, providerAuth, connections, mcp, openExternal, reader, skills, plugins, fetchFn };
}

type Services = ReturnType<typeof openServices>;

/** The features' side, set up once: what they hold goes on between calls. */
interface FeatureSide {
  files: TextFiles;
  services: Services;
  stores: CallStores;
  frames: FrameServer;
}

async function openFeatures(
  parts: UserControlParts,
  ownerId: string,
  { files, services: { settings, openExternal, skills, fetchFn }, stores, frames }: FeatureSide
) {
  return createControlFeatureHost({
    ownerId,
    features: parts.features,
    databases: parts.featureDatabases,
    rootBlobs: parts.rootBlobs,
    frames,
    files,
    core: {
      appData: parts.core,
      settings,
      threads: scopedStore(() => stores.get().threads),
      artifacts: scopedStore(() => stores.get().stores.artifacts)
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

type FeatureHost = Awaited<ReturnType<typeof createControlFeatureHost>>;

interface CallSide {
  services: Services;
  callStores: CallStores;
  features: FeatureHost;
}

function controlDeps(parts: UserControlParts, ownerId: string, { services, callStores, features }: CallSide): ControlDeps {
  const { records, rootBlobs } = parts;
  const { settings, providers, providerAuth, connections, mcp, skills, plugins } = services;
  const threads = scopedStore(() => callStores.get().threads);
  const transcripts = scopedStore(() => callStores.get().transcripts);
  const sessions = scopedStore(() => callStores.get().sessions);
  const projects = scopedStore(() => callStores.get().stores.projects);
  const attachments = scopedStore(() => callStores.get().stores.attachments);
  const artifacts = scopedStore(() => callStores.get().stores.artifacts);
  const comments = scopedStore(() => callStores.get().stores.comments);

  return {
    settings,
    providers,
    providerAuth,
    connections,
    usage: records.usage,
    isNameTaken: features.isNameTaken,
    threads,
    transcripts,
    projects,
    attachments,
    artifacts,
    comments,
    sessions,
    searchFeatures: features.search,
    isBusy: async (threadId) => {
      const running = await parts.runningChats(ownerId);

      return running.includes(threadId);
    },
    gitCredentials: {
      credentials: parts.git.credentials,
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
function offerManaged(handlers: ControlHandlers, settings: Settings, managed: readonly ManagedProvider[]): void {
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
  const initialRows = await runAsOwner(ownerId, () => parts.documents.rows(ownerId));
  // Before the first call, and waited for: what is left running when a call has been answered writes to a database that may be gone.
  await runAsOwner(ownerId, () => parts.records.projects.seed());
  const callStores = new CallStores();
  const requestDocuments = openRequestDocuments({ documents: parts.documents, ownerId, cipher: parts.cipher, callStores, initialRows });
  const services = openServices(parts, ownerId, requestDocuments);
  const frames = createHeadlessFrameServer();
  const features = await runAsOwner(ownerId, () => openFeatures(parts, ownerId, { files: requestDocuments.files, services, stores: callStores, frames }));
  const open = storesOpener(parts);
  const { settings, providers, providerAuth, mcp } = services;

  // Build control handlers once for this user instead of rebuilding on every window call.
  const handlers = createControlHandlers(controlDeps(parts, ownerId, { services, callStores, features }));
  if (parts.oauthStates) {
    const oauthStates = parts.oauthStates;
    const startDefault = handlers.answers['providers:startDeviceAuth'];
    handlers.answers['providers:startDeviceAuth'] = async (senderId, providerId, ...rest) => {
      const provider = providers.get(String(providerId));
      if (provider?.deviceCodeFlow) {
        return oauthStates.startProviderDeviceAuth(ownerId, String(providerId), provider.deviceCodeFlow);
      }

      return startDefault(senderId, providerId, ...rest);
    };

    const cancelDefault = handlers.answers['providers:cancelDeviceAuth'];
    handlers.answers['providers:cancelDeviceAuth'] = async (senderId, providerId, ...rest) => {
      if (providerId && (await oauthStates.cancelProviderAuth(ownerId, String(providerId)))) {
        return undefined;
      }

      return cancelDefault(senderId, providerId, ...rest);
    };
  }

  if (parts.managedProviders?.length) {
    offerManaged(handlers, settings, parts.managedProviders);
  }

  features.registerIpc((name, listener) => {
    handlers.answers[name] = listener;
    handlers.atRest[name] = listener;
  });

  return {
    /** `GET /frames/*`: a page a feature shows in a chat, served from what is kept. */
    frame: (pathname: string, search?: string) => runAsOwner(ownerId, () => frames.handleRequest(pathname, search)),
    /** Runs `work` with handlers over the user's data as it is now. What it changed is saved before this returns. */
    use<Result>(work: (activeHandlers: ControlHandlers) => Promise<Result>): Promise<Result> {
      return runAsOwner(ownerId, async () => {
        const rows = await parts.documents.rows(ownerId);
        let writeTail: Promise<unknown> = Promise.resolve();
        let writeError: unknown;
        const queueWrite = (save: () => Promise<unknown>) => {
          writeTail = writeTail.then(save).catch((error: unknown) => {
            writeError ??= error;
          });
        };

        await services.reader.load();
        const opened = open();

        return callStores.run({ ...opened, rows, queueWrite }, async () => {
          settings.reload();
          try {
            return await work(handlers);
          } finally {
            await opened.transcripts.flushAll();
            await opened.sessions.flush();
            await writeTail;
            if (writeError !== undefined) {
              throw writeError;
            }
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
