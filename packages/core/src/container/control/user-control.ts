// The control plane's window-call side, built ONCE at server startup.
// Core handlers (`threads:*`, `artifacts:*`, `settings:*`, `providers:*`, `mcp:*`, `skills:*`, `plugins:*`, etc.) run statelessly per
// request via `CallStores` with zero per-user `UserControl` instances; per-user feature hosts are opened lazily only when a feature
// channel, frame, or search is invoked and evicted by `IdleCache` when idle.
import { join } from 'node:path';
import type { ContribEvent } from '@mempengy/shared/contrib';
import { createBuiltinProviders, ProviderAuthManager, ProviderRegistry } from '../../agent/providers';
import { McpManager } from '../../agent/mcp';
import { OAuthStore, type OAuthCallbackHub } from '../../agent/mcp-auth';
import { createUserStores, type ProcessStores } from '../../boot/stores';
import type { FeatureDatabases } from '../../contrib-host/feature-databases';
import type { MainFeature } from '../../contrib-host/types';
import type { DatabaseData } from '../../data/database';
import type { CoreData } from '../../data/types';
import type { AppDb } from '../../domains';
import { DEFAULT_EGRESS_POLICY, type EgressPolicy } from '../../git-egress/egress';
import type { GitCredentials } from '../../git-credentials';
import { createHeadlessFrameServer } from '../../frame-scheme';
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
import { IdleCache } from './idle-cache';
import type { AddressPolicy } from './network';
import type { OAuthPendingStates } from './oauth-states';
import { ControlProjectStore } from './projects';
import { ControlPlugins } from './plugins';
import type { ManagedProvider } from './managed-secrets';
import { ControlSkills, type BuiltinSkill } from './skills';
import { openLockedSettings } from './user-settings';

/** Names where the folders of projects would be, which the control plane never has: nothing can be made under it. */
const NO_PROJECT_FOLDERS = '/dev/null/projects';
const MAX_SEEDED_CACHE = 10_000;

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
  now?: () => number;
}

type FeatureHost = Awaited<ReturnType<typeof createControlFeatureHost>>;

interface UserFeatureSide {
  host: FeatureHost;
  frames: ReturnType<typeof createHeadlessFrameServer>;
  ipc: Record<string, (senderId: string, ...args: unknown[]) => unknown>;
}

/** Per-call `TextFiles` and direct row-level `OAuthStore` backed by `CallStores`. */
function createRequestDocuments(documents: UserDocuments, cipher: Cipher, callStores: CallStores, fallbackOwnerId?: string) {
  const activeOr = () => callStores.currentOrUndefined();
  const ownerOf = () => activeOr()?.ownerId ?? fallbackOwnerId ?? '';
  const rowsOf = (): Rows => activeOr()?.rows ?? new Map();
  const queueWrite = (save: () => Promise<unknown>) => {
    const active = activeOr();
    if (active) {
      active.queueWrite(save);
    } else {
      void save().catch((error: unknown) => console.warn('[control] Background write failed:', error));
    }
  };

  const files: TextFiles = {
    read: (file) => filesOver(rowsOf(), cipher).read(file),
    write: (file, text) => filesOver(rowsOf(), cipher, (changes) => queueWrite(() => documents.write(ownerOf(), changes))).write(file, text)
  };
  const scratch: TextFiles = {
    read: (file) => filesOver(rowsOf(), cipher).read(file),
    write: (file, text) => filesOver(rowsOf(), cipher, () => undefined).write(file, text)
  };

  type SignInRecord = ReturnType<OAuthStore['get']>;
  const oauth = new (class extends OAuthStore {
    override reload(): void {}

    override get(name: string): SignInRecord {
      const raw = rowsOf().get(`mcp-oauth.json/${name}`);

      return raw ? (JSON.parse(raw) as SignInRecord) : {};
    }

    override set(name: string, patch: SignInRecord): void {
      const ownerId = ownerOf();
      const next = { ...this.get(name), ...patch };
      rowsOf().set('mcp-oauth.json', '{}');
      rowsOf().set(`mcp-oauth.json/${name}`, JSON.stringify(next));
      queueWrite(() => documents.putField(ownerId, 'mcp-oauth.json', name, next));
    }

    override clear(name: string): void {
      const ownerId = ownerOf();
      rowsOf().delete(`mcp-oauth.json/${name}`);
      queueWrite(() => documents.deleteField(ownerId, 'mcp-oauth.json', name));
    }

    override clearTokens(name: string): void {
      const ownerId = ownerOf();
      const current = this.get(name);
      if (current.tokens) {
        const { tokens: _cleared, ...rest } = current;
        rowsOf().set(`mcp-oauth.json/${name}`, JSON.stringify(rest));
        queueWrite(() => documents.putField(ownerId, 'mcp-oauth.json', name, rest));
      }
    }
  })('', cipher);

  return { files, scratch, oauth, queueWrite };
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

/** Builds the startup-once `ControlHandlers` with lazy `contrib:*` feature dispatch. */
function buildStartupHandlers(parts: UserControlParts, callStores: CallStores, featuresOf: (ownerId: string) => Promise<UserFeatureSide>): ControlHandlers {
  const { records, rootBlobs } = parts;
  const scopedSettings = scopedStore(() => callStores.get().settings);
  const scopedThreads = scopedStore(() => callStores.get().threads);
  const deps: ControlDeps = {
    settings: scopedSettings,
    providers: scopedStore(() => callStores.get().providers),
    providerAuth: scopedStore(() => callStores.get().providerAuth),
    connections: scopedStore(() => callStores.get().connections),
    usage: records.usage,
    isNameTaken: async (name) => {
      const side = await featuresOf(callStores.get().ownerId);

      return side.host.isNameTaken(name);
    },
    threads: scopedThreads,
    transcripts: scopedStore(() => callStores.get().transcripts),
    projects: scopedStore(() => callStores.get().stores.projects),
    attachments: scopedStore(() => callStores.get().stores.attachments),
    artifacts: scopedStore(() => callStores.get().stores.artifacts),
    comments: scopedStore(() => callStores.get().stores.comments),
    sessions: scopedStore(() => callStores.get().sessions),
    searchFeatures: async (query, limit) => {
      const side = await featuresOf(callStores.get().ownerId);

      return side.host.search(query, limit);
    },
    isBusy: async (threadId) => {
      const running = await parts.runningChats(callStores.get().ownerId);

      return running.includes(threadId);
    },
    gitCredentials: {
      credentials: parts.git.credentials,
      policy: parts.git.policy ?? DEFAULT_EGRESS_POLICY,
      changed: async (user) => parts.git.changed(user)
    },
    transfer: {
      usage: async () => {
        const chats = await scopedThreads.list();
        const storage = await parts.storageUsage?.();

        return { history: await rootBlobs.size(), workspaces: 0, chats: chats.length, ...(storage ? { storage } : {}) };
      },
      status: () => null
    },
    mcp: scopedStore(() => callStores.get().mcp),
    skills: scopedStore(() => callStores.get().skills),
    plugins: scopedStore(() => callStores.get().plugins),
    sinkFor: () => ({ send: () => undefined, alive: () => false })
  };

  const baseHandlers = createControlHandlers(deps);
  if (parts.oauthStates) {
    const oauthStates = parts.oauthStates;
    const startDefault = baseHandlers.answers['providers:startDeviceAuth'];
    baseHandlers.answers['providers:startDeviceAuth'] = async (senderId, providerId, ...rest) => {
      const { ownerId, providers } = callStores.get();
      const provider = providers.get(String(providerId));
      if (provider?.deviceCodeFlow) {
        return oauthStates.startProviderDeviceAuth(ownerId, String(providerId), provider.deviceCodeFlow);
      }

      return startDefault(senderId, providerId, ...rest);
    };

    const cancelDefault = baseHandlers.answers['providers:cancelDeviceAuth'];
    baseHandlers.answers['providers:cancelDeviceAuth'] = async (senderId, providerId, ...rest) => {
      const { ownerId } = callStores.get();
      if (providerId && (await oauthStates.cancelProviderAuth(ownerId, String(providerId)))) {
        return undefined;
      }

      return cancelDefault(senderId, providerId, ...rest);
    };
  }

  if (parts.managedProviders?.length) {
    offerManaged(baseHandlers, scopedSettings, parts.managedProviders);
  }

  const withFeatureDispatch = (table: Record<string, (senderId: string, ...args: unknown[]) => unknown>) =>
    new Proxy(table, {
      get(target, property) {
        if (typeof property === 'string' && property in target) {
          return target[property];
        }

        if (typeof property === 'string' && property.startsWith('contrib:')) {
          return async (senderId: string, ...args: unknown[]) => {
            const side = await featuresOf(callStores.get().ownerId);
            const listener = side.ipc[property];
            if (!listener) {
              throw new Error(`No handler for ${property}.`);
            }

            return listener(senderId, ...args);
          };
        }

        return undefined;
      }
    });

  return {
    answers: withFeatureDispatch(baseHandlers.answers),
    atRest: withFeatureDispatch(baseHandlers.atRest),
    firstHalves: baseHandlers.firstHalves
  };
}

/** Creates the lightweight per-call services for one request inside `CallStores`. */
function createCallServices(
  parts: UserControlParts,
  {
    ownerId,
    contributed,
    fetchFn,
    reader,
    requestDocs,
    queueWrite
  }: {
    ownerId: string;
    contributed: readonly ReturnType<typeof createBuiltinProviders>[number][];
    fetchFn: typeof fetch;
    reader: ExtensionReader;
    requestDocs: ReturnType<typeof createRequestDocuments>;
    queueWrite: (save: () => Promise<unknown>) => void;
  }
) {
  const { cipher, documents } = parts;
  const openExternal = (url: string) => parts.sendToWindows(ownerId, null, 'app:openExternal', url);
  const settings = openLockedSettings({ documents, ownerId, scratch: requestDocs.scratch, queueWrite, cipher, contributed });
  const providers = new ProviderRegistry(settings, { providers: [...createBuiltinProviders(), ...contributed], fetch: fetchFn });
  const providerAuth = new ProviderAuthManager(settings, providers, { openExternal, fetch: fetchFn });
  const connections = new ProviderConnections(settings, providers, providerAuth);
  const skills = new ControlSkills({ ownerId, archives: parts.archives, reader, settings, builtins: parts.builtinSkills });
  const plugins = new ControlPlugins({ ownerId, archives: parts.archives, reader, net: netOver(fetchFn), files: requestDocs.files });
  const callbackHub = parts.oauthStates
    ? { waitForCallback: (expectedState: () => string, timeoutMs?: number) => parts.oauthStates!.waitForConnector(expectedState, timeoutMs) }
    : parts.oauthCallback?.hub;
  const mcp = new McpManager(join(DOCUMENTS_DIR, 'mcp.json'), {
    files: requestDocs.files,
    oauth: requestDocs.oauth,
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

  return { settings, providers, providerAuth, connections, mcp, skills, plugins };
}

/** Builds the control plane's window-call side ONCE at server startup. */
export function openControlSide(parts: UserControlParts) {
  const { records, rootBlobs, cipher, documents } = parts;
  const fetchFn = parts.fetch ?? checkedFetch(parts.addresses);
  const contributed = [...parts.features.flatMap((feature) => feature.providers?.() ?? []), ...(parts.managedProviders ?? [])];
  const callStores = new CallStores();
  const seeded = new Set<string>();

  const openFeatureSide = async (ownerId: string): Promise<UserFeatureSide> => {
    const frames = createHeadlessFrameServer();
    const featureDocs = createRequestDocuments(documents, cipher, callStores, ownerId);
    const openExternal = (url: string) => parts.sendToWindows(ownerId, null, 'app:openExternal', url);
    const host = await runAsOwner(ownerId, () =>
      createControlFeatureHost({
        ownerId,
        features: parts.features,
        databases: parts.featureDatabases,
        rootBlobs,
        frames,
        files: featureDocs.files,
        core: {
          appData: parts.core,
          settings: scopedStore(() => callStores.get().settings),
          threads: scopedStore(() => callStores.get().threads),
          artifacts: scopedStore(() => callStores.get().stores.artifacts)
        },
        skills: scopedStore(() => callStores.get().skills),
        fetch: fetchFn,
        secretsOf: (feature) => ({
          get: (name) => callStores.get().settings.featureSecrets(feature).get(name),
          has: (name) => callStores.get().settings.featureSecrets(feature).has(name),
          set: (name, value) => callStores.get().settings.featureSecrets(feature).set(name, value),
          remove: (name) => callStores.get().settings.featureSecrets(feature).remove(name)
        }),
        send: (event: ContribEvent) => {
          parts.sendToWindows(ownerId, null, 'contrib:event', event);

          return 1;
        },
        openExternal
      })
    );
    const ipc: Record<string, (senderId: string, ...args: unknown[]) => unknown> = {};
    host.registerIpc((name, listener) => {
      ipc[name] = listener;
    });

    return { host, frames, ipc };
  };

  const featureCache = new IdleCache<UserFeatureSide>({ now: parts.now, dispose: (side) => side.host.dispose() });
  const featuresOf = (ownerId: string) => featureCache.get(ownerId, () => openFeatureSide(ownerId));
  const handlers = buildStartupHandlers(parts, callStores, featuresOf);

  async function ensureSeeded(ownerId: string): Promise<void> {
    if (seeded.has(ownerId)) {
      return;
    }

    await records.projects.seed();
    if (seeded.size >= MAX_SEEDED_CACHE) {
      seeded.clear();
    }

    seeded.add(ownerId);
  }

  return {
    /** `GET /frames/*`: a page a feature shows in a chat, served from what is kept. */
    frame: (ownerId: string, pathname: string, search?: string) =>
      runAsOwner(ownerId, async () => {
        const side = await featuresOf(ownerId);

        return side.frames.handleRequest(pathname, search);
      }),

    /** Runs `work` for `ownerId` with the startup-built control handlers over fresh per-call stores and documents. */
    use<Result>(ownerId: string, work: (activeHandlers: ControlHandlers) => Promise<Result>): Promise<Result> {
      return runAsOwner(ownerId, async () => {
        await ensureSeeded(ownerId);
        const rows = await documents.rows(ownerId);
        let writeTail: Promise<unknown> = Promise.resolve();
        let writeError: unknown;
        const queueWrite = (save: () => Promise<unknown>) => {
          writeTail = writeTail.then(save).catch((error: unknown) => {
            writeError ??= error;
          });
        };

        const requestDocs = createRequestDocuments(documents, cipher, callStores, ownerId);
        const reader = new ExtensionReader(parts.archives, ownerId);
        await reader.load();

        const threads = new ThreadStore(records.threads, records.threads);
        const transcripts = new TranscriptStore(records.transcripts, threads);
        const stores = createUserStores(
          { rootBlobs, blobs: rootBlobs.scope('blobs') },
          { appDb: parts.appDb, appData: records },
          { projects: new ControlProjectStore(records.projects, NO_PROJECT_FOLDERS), frames: { serve: () => undefined } }
        );
        const sessions = new SessionStore(threads, transcripts);
        const placeholder = { ownerId, rows, queueWrite, threads, transcripts, sessions, stores } as unknown as Parameters<CallStores['run']>[0];

        return callStores.run(placeholder, async () => {
          const services = createCallServices(parts, { ownerId, contributed, fetchFn, reader, requestDocs, queueWrite });
          Object.assign(placeholder, services);
          try {
            return await work(handlers);
          } finally {
            await transcripts.flushAll();
            await sessions.flush();
            await writeTail;
            services.providerAuth.dispose();
            services.providers.dispose();
            await services.mcp.close();
            if (writeError !== undefined) {
              throw writeError;
            }
          }
        });
      });
    },

    sweep: () => featureCache.sweep(),
    close: () => featureCache.close()
  };
}

export type ControlSideHost = ReturnType<typeof openControlSide>;
