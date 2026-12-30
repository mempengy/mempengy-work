// The control plane's window-call side, built ONCE at server startup.
// Core data stores (`ThreadStore`, `TranscriptStore`, `SessionStore`, `ArtifactStore`, `AttachmentStore`, `ControlProjectStore`,
// `CommentData`, `UsageData`) and `ControlHandlers` are constructed once at boot and run statelessly per request via `runAsOwner`.
// Per-user feature hosts are opened lazily only when a feature channel, frame, or search is invoked and evicted by `IdleCache`.
import { AsyncLocalStorage } from 'node:async_hooks';
import { basename } from 'node:path';
import type { ContribEvent } from '@mempengy/shared/contrib';
import { createBuiltinProviders, ProviderAuthManager, ProviderRegistry } from '../../agent/providers';
import { McpManager, parseMcpConfig, type McpServerConfig } from '../../agent/mcp/mcp';
import { OAuthStore, type OAuthCallbackHub } from '../../agent/mcp/mcp-auth';
import { createUserStores, type ProcessStores } from '../../boot/stores';
import type { FeatureDatabases } from '../../contrib-host/feature-databases';
import type { ControlContext, MainFeature } from '../../contrib-host/types';
import type { DatabaseData } from '../../data/database';
import type { CoreData } from '../../data/types';
import type { AppDb } from '../../domains';
import { DEFAULT_EGRESS_POLICY, type EgressPolicy } from '../../git-egress/egress';
import { createFeatureGitAuth, GitAuthService } from '../../git-auth';
import type { GitCredentials } from '../../git-credentials';
import { createHeadlessFrameServer } from '../../frame-scheme';
import { createControlHandlers, type ControlDeps, type ControlHandlers } from '../../ipc/control';
import type { TextFiles } from '../../json-file';
import { offerManagedModels } from '../../managed-offer';
import { currentOwnerId, runAsOwner } from '../../ownership';
import { ProviderConnections, type SettingsMutator } from '../../provider-connections';
import { SessionStore } from '../../sessions';
import type { Cipher, Settings } from '../../settings';
import type { BlobStore } from '../../storage';
import { ThreadStore } from '../../threads';
import { TranscriptStore } from '../../transcript-store';
import { netOver } from '../../plugins/net';
import type { UserArchives } from './archives';
import { checkedFetch } from './checked-fetch';
import { needsSignIn } from './connector-probe';
import { applyRowChanges, diffDocumentText, diffObjectRows, readDocumentText, readObjectRows, type Rows, type UserDocuments } from './documents';
import { ExtensionReader } from './extension-index';
import { createControlFeatureHost } from './feature-host';
import { IdleCache } from './idle-cache';
import type { AddressPolicy } from './network';
import type { OAuthPendingStates } from './oauth-states';
import { ControlProjectStore } from './projects';
import { ControlPlugins } from './plugins';
import type { ManagedProvider } from './managed-secrets';
import { ControlSkills, type BuiltinSkill } from './skills';
import { mutateUserSettings, openSettingsFromRows } from './user-settings';

/** Names where the folders of projects would be, which the control plane never has: nothing can be made under it. */
const NO_PROJECT_FOLDERS = '/dev/null/projects';
const MAX_SEEDED_CACHE = 10_000;
const MAX_CACHED_THREADS = 10_000;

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

interface RequestScope {
  ownerId: string;
  rows: Rows;
  queueWrite: (save: () => Promise<unknown>) => void;
  settings: Settings;
  providers: ProviderRegistry;
  providerAuth: ProviderAuthManager;
  connections: ProviderConnections;
  mcp: McpManager;
  skills: ControlSkills;
  plugins: ControlPlugins;
}

function forwardTo<Target extends object>(resolve: () => Target): Target {
  return new Proxy({} as Target, {
    get(_target, property) {
      const instance = resolve();
      const value = Reflect.get(instance, property, instance);

      return typeof value === 'function' ? value.bind(instance) : value;
    }
  });
}

/** Direct row-level `OAuthStore` for `mcp-oauth.json/<name>` backed by `UserDocuments`. */
function createRowOAuthStore({
  documents,
  cipher,
  ownerId,
  rows,
  queueWrite
}: {
  documents: UserDocuments;
  cipher: Cipher;
  ownerId: string;
  rows: Rows;
  queueWrite: (save: () => Promise<unknown>) => void;
}): OAuthStore {
  type SignInRecord = ReturnType<OAuthStore['get']>;

  return new (class extends OAuthStore {
    override reload(): void {}

    override get(name: string): SignInRecord {
      const raw = rows.get(`mcp-oauth.json/${name}`);

      return raw ? (JSON.parse(raw) as SignInRecord) : {};
    }

    override set(name: string, patch: SignInRecord): void {
      const next = { ...this.get(name), ...patch };
      rows.set('mcp-oauth.json', '{}');
      rows.set(`mcp-oauth.json/${name}`, JSON.stringify(next));
      queueWrite(() => documents.putField(ownerId, 'mcp-oauth.json', name, next));
    }

    override clear(name: string): void {
      rows.delete(`mcp-oauth.json/${name}`);
      queueWrite(() => documents.deleteField(ownerId, 'mcp-oauth.json', name));
    }

    override clearTokens(name: string): void {
      const current = this.get(name);
      if (current.tokens) {
        const { tokens: _cleared, ...rest } = current;
        rows.set(`mcp-oauth.json/${name}`, JSON.stringify(rest));
        queueWrite(() => documents.putField(ownerId, 'mcp-oauth.json', name, rest));
      }
    }
  })('', cipher);
}

/** The operator's models are listed for whoever reads their settings, and take no key of theirs. */
function offerManaged(handlers: ControlHandlers, mutateSettings: SettingsMutator, managed: readonly ManagedProvider[]): void {
  handlers.answers['settings:get'] = async () =>
    mutateSettings(async (locked) => {
      await offerManagedModels(locked, managed);

      return locked.public();
    });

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

interface StartupStores {
  threads: ThreadStore;
  transcripts: TranscriptStore;
  sessions: SessionStore;
  stores: ReturnType<typeof createUserStores>;
}

/** Builds the startup-once `ControlHandlers` over stateless data stores and lazy `contrib:*` feature dispatch. */
function buildStartupHandlers(
  parts: UserControlParts,
  {
    startup,
    requireScope,
    mutateSettings,
    featuresOf,
    gitAuth
  }: {
    startup: StartupStores;
    requireScope: () => RequestScope;
    mutateSettings: SettingsMutator;
    featuresOf: (ownerId: string) => Promise<UserFeatureSide>;
    gitAuth: GitAuthService;
  }
): ControlHandlers {
  const { records, rootBlobs } = parts;
  const deps: ControlDeps = {
    settings: forwardTo(() => requireScope().settings),
    mutateSettings,
    providers: forwardTo(() => requireScope().providers),
    providerAuth: forwardTo(() => requireScope().providerAuth),
    connections: forwardTo(() => requireScope().connections),
    usage: records.usage,
    isNameTaken: async (name) => {
      const side = await featuresOf(currentOwnerId());

      return side.host.isNameTaken(name);
    },
    threads: startup.threads,
    transcripts: startup.transcripts,
    projects: startup.stores.projects,
    attachments: startup.stores.attachments,
    artifacts: startup.stores.artifacts,
    comments: startup.stores.comments,
    sessions: startup.sessions,
    searchFeatures: async (query, limit) => {
      const side = await featuresOf(currentOwnerId());

      return side.host.search(query, limit);
    },
    isBusy: async (threadId) => {
      const running = await parts.runningChats(currentOwnerId());

      return running.includes(threadId);
    },
    gitCredentials: {
      credentials: parts.git.credentials,
      auth: gitAuth,
      policy: parts.git.policy ?? DEFAULT_EGRESS_POLICY,
      changed: async (user) => {
        parts.git.changed(user);
        parts.sendToWindows(user, null, 'gitCredentials:changed', null);
      }
    },
    transfer: {
      usage: async () => {
        const chats = await startup.threads.list();
        const storage = await parts.storageUsage?.();

        return { history: await rootBlobs.size(), workspaces: 0, chats: chats.length, ...(storage ? { storage } : {}) };
      },
      status: () => null
    },
    mcp: forwardTo(() => requireScope().mcp),
    skills: forwardTo(() => requireScope().skills),
    plugins: forwardTo(() => requireScope().plugins),
    sinkFor: () => ({ send: () => undefined, alive: () => false })
  };

  const baseHandlers = createControlHandlers(deps);
  if (parts.oauthStates) {
    const oauthStates = parts.oauthStates;
    const startDefault = baseHandlers.answers['providers:startDeviceAuth'];
    baseHandlers.answers['providers:startDeviceAuth'] = async (senderId, providerId, ...rest) => {
      const { ownerId, providers } = requireScope();
      const provider = providers.get(String(providerId));
      if (provider?.deviceCodeFlow) {
        return oauthStates.startProviderDeviceAuth(ownerId, String(providerId), provider.deviceCodeFlow);
      }

      return startDefault(senderId, providerId, ...rest);
    };

    const cancelDefault = baseHandlers.answers['providers:cancelDeviceAuth'];
    baseHandlers.answers['providers:cancelDeviceAuth'] = async (senderId, providerId, ...rest) => {
      const ownerId = currentOwnerId();
      if (providerId && (await oauthStates.cancelProviderAuth(ownerId, String(providerId)))) {
        return undefined;
      }

      return cancelDefault(senderId, providerId, ...rest);
    };
  }

  if (parts.managedProviders?.length) {
    offerManaged(baseHandlers, mutateSettings, parts.managedProviders);
  }

  const withFeatureDispatch = (table: Record<string, (senderId: string, ...args: unknown[]) => unknown>) =>
    new Proxy(table, {
      get(target, property) {
        if (typeof property === 'string' && property in target) {
          return target[property];
        }

        if (typeof property === 'string' && property.startsWith('contrib:')) {
          return async (senderId: string, ...args: unknown[]) => {
            const side = await featuresOf(currentOwnerId());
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

/** Creates the lightweight per-call document and extension services for one request. */
function createRequestServices(
  parts: UserControlParts,
  {
    ownerId,
    contributed,
    fetchFn,
    reader,
    rows,
    queueWrite,
    mutateSettings
  }: {
    ownerId: string;
    contributed: readonly ReturnType<typeof createBuiltinProviders>[number][];
    fetchFn: typeof fetch;
    reader: ExtensionReader;
    rows: Rows;
    queueWrite: (save: () => Promise<unknown>) => void;
    mutateSettings: SettingsMutator;
  }
) {
  const { cipher, documents } = parts;
  const openExternal = (url: string) => parts.sendToWindows(ownerId, null, 'app:openExternal', url);
  const settings = openSettingsFromRows(rows, cipher, contributed, (changes) => queueWrite(() => documents.write(ownerId, changes)));
  const providers = new ProviderRegistry(settings, { providers: [...createBuiltinProviders(), ...contributed], fetch: fetchFn });
  const providerAuth = new ProviderAuthManager(settings, providers, { openExternal, fetch: fetchFn });
  const connections = new ProviderConnections(settings, providers, providerAuth, mutateSettings);
  const skills = new ControlSkills({
    ownerId,
    archives: parts.archives,
    reader,
    disabledSkills: () => settings.disabledSkills,
    setDisabledSkills: (disabled) =>
      mutateSettings((locked) => {
        locked.setDisabledSkills(disabled);
      }),
    builtins: parts.builtinSkills
  });
  const plugins = new ControlPlugins({ ownerId, archives: parts.archives, reader, net: netOver(fetchFn), documents });
  const callbackHub = parts.oauthStates
    ? { waitForCallback: (expectedState: () => string, timeoutMs?: number) => parts.oauthStates!.waitForConnector(expectedState, timeoutMs) }
    : parts.oauthCallback?.hub;
  const mcp = new McpManager('', {
    configStorage: {
      read: () => parseMcpConfig(JSON.stringify({ mcpServers: readObjectRows(rows, 'mcp.json') })),
      write: (servers: Record<string, McpServerConfig>) => {
        const changes = diffObjectRows(rows, 'mcp.json', servers);
        applyRowChanges(rows, changes);
        if (changes.size) {
          queueWrite(() => documents.write(ownerId, changes));
        }
      }
    },
    oauth: createRowOAuthStore({ documents, cipher, ownerId, rows, queueWrite }),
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

/** Opens one user's lazy feature host backed by the startup-once data stores and active `requestScope`. */
async function openUserFeatureSide(
  parts: UserControlParts,
  ownerId: string,
  {
    startup,
    contributed,
    fetchFn,
    requestScope,
    requireScope,
    gitAuth
  }: {
    startup: StartupStores;
    contributed: readonly ReturnType<typeof createBuiltinProviders>[number][];
    fetchFn: typeof fetch;
    requestScope: AsyncLocalStorage<RequestScope>;
    requireScope: () => RequestScope;
    gitAuth: GitAuthService;
  }
): Promise<UserFeatureSide> {
  const { rootBlobs, cipher, documents } = parts;
  const frames = createHeadlessFrameServer();
  const rowsOf = (): Rows => requestScope.getStore()?.rows ?? new Map();
  const queue = (save: () => Promise<unknown>) => {
    const active = requestScope.getStore();
    if (active) {
      active.queueWrite(save);
    } else {
      void save().catch((error: unknown) => console.warn('[control] Background write failed:', error));
    }
  };

  const settingsOf = (featureId: string): ControlContext['settings'] => {
    const document = `${featureId}.json`;

    return {
      read: <Value extends object>(defaults: Value): Value => ({ ...defaults, ...readObjectRows(rowsOf(), document) }),
      write: (value: object) => {
        const rows = rowsOf();
        const changes = diffObjectRows(rows, document, value as Record<string, unknown>);
        applyRowChanges(rows, changes);
        if (changes.size) {
          queue(() => documents.write(ownerId, changes));
        }
      }
    };
  };

  const files: TextFiles = {
    read: (file) => readDocumentText(rowsOf(), basename(file)),
    write: (file, text) => {
      const rows = rowsOf();
      const changes = diffDocumentText(rows, basename(file), text);
      applyRowChanges(rows, changes);
      if (changes.size) {
        queue(() => documents.write(ownerId, changes));
      }
    }
  };

  const openExternal = (url: string) => parts.sendToWindows(ownerId, null, 'app:openExternal', url);
  const host = await runAsOwner(ownerId, () =>
    createControlFeatureHost({
      ownerId,
      features: parts.features,
      databases: parts.featureDatabases,
      rootBlobs,
      frames,
      settingsOf,
      files,
      core: {
        appData: parts.core,
        settings: forwardTo(() => requireScope().settings),
        threads: startup.threads,
        artifacts: startup.stores.artifacts
      },
      skills: forwardTo(() => requireScope().skills),
      fetch: fetchFn,
      secretsOf: (feature) => ({
        get: (name) => requireScope().settings.featureSecrets(feature).get(name),
        has: (name) => requireScope().settings.featureSecrets(feature).has(name),
        set: (name, value) =>
          void queue(() =>
            mutateUserSettings({ documents, ownerId, cipher, contributed, localRows: rowsOf() }, (locked) => locked.featureSecrets(feature).set(name, value))
          ),
        remove: (name) =>
          void queue(() =>
            mutateUserSettings({ documents, ownerId, cipher, contributed, localRows: rowsOf() }, (locked) => locked.featureSecrets(feature).remove(name))
          )
      }),
      gitAuth: createFeatureGitAuth(ownerId, parts.git.credentials, gitAuth, () => parts.sendToWindows(ownerId, null, 'gitCredentials:changed', null)),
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
}

/** Builds the control plane's window-call side ONCE at server startup. */
export function openControlSide(parts: UserControlParts) {
  const { records, rootBlobs, cipher, documents } = parts;
  const fetchFn = parts.fetch ?? checkedFetch(parts.addresses);
  const contributed = [...parts.features.flatMap((feature) => feature.providers?.() ?? []), ...(parts.managedProviders ?? [])];
  const requestScope = new AsyncLocalStorage<RequestScope>();
  const requireScope = (): RequestScope => {
    const scope = requestScope.getStore();
    if (!scope) {
      throw new Error('No call is being answered.');
    }

    return scope;
  };

  // All 7 core data stores are stateless / owner-scoped via `runAsOwner` and built once at server boot.
  const threads = new ThreadStore(records.threads, records.threads, MAX_CACHED_THREADS);
  const transcripts = new TranscriptStore(records.transcripts, threads);
  const stores = createUserStores(
    { rootBlobs, blobs: rootBlobs.scope('blobs') },
    { appDb: parts.appDb, appData: records },
    { projects: new ControlProjectStore(records.projects, NO_PROJECT_FOLDERS), frames: { serve: () => undefined } }
  );
  const sessions = new SessionStore(threads, transcripts, 0);
  const startup: StartupStores = { threads, transcripts, sessions, stores };
  const seeded = new Set<string>();

  const mutateSettings: SettingsMutator = async (work) => {
    const active = requireScope();
    const result = await mutateUserSettings({ documents, ownerId: active.ownerId, cipher, contributed, localRows: active.rows }, work);
    active.settings.reload();

    return result;
  };

  const gitAuth = new GitAuthService({
    credentials: parts.git.credentials,
    policy: parts.git.policy ?? DEFAULT_EGRESS_POLICY,
    openExternal: (ownerId, url) => parts.sendToWindows(ownerId, null, 'app:openExternal', url),
    pushFlowEvent: (ownerId, event) => parts.sendToWindows(ownerId, null, 'gitCredentials:authFlow', event),
    pushChanged: (ownerId) => parts.sendToWindows(ownerId, null, 'gitCredentials:changed', null),
    changed: async (ownerId) => parts.git.changed(ownerId),
    fetchFn
  });

  const featureCache = new IdleCache<UserFeatureSide>({ now: parts.now, dispose: (side) => side.host.dispose() });
  const featuresOf = (ownerId: string) =>
    featureCache.get(ownerId, () => openUserFeatureSide(parts, ownerId, { startup, contributed, fetchFn, requestScope, requireScope, gitAuth }));
  const handlers = buildStartupHandlers(parts, { startup, requireScope, mutateSettings, featuresOf, gitAuth });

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

    /** Runs `work` for `ownerId` with the startup-built control handlers and stateless data stores. */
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

        const reader = new ExtensionReader(parts.archives, ownerId);
        await reader.load();

        const services = createRequestServices(parts, { ownerId, contributed, fetchFn, reader, rows, queueWrite, mutateSettings });
        const scope: RequestScope = { ownerId, rows, queueWrite, ...services };

        return requestScope.run(scope, async () => {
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
    close: async () => {
      await gitAuth.dispose();
      await featureCache.close();
    }
  };
}

export type ControlSideHost = ReturnType<typeof openControlSide>;
