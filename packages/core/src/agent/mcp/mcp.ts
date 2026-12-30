import { ConnectorSignIn } from './mcp-reauth';
import { Changed } from '../../changes';
import { dirname, join } from 'node:path';
import { auth, ClientCredentialsProvider } from '@modelcontextprotocol/client';
import { MultiServerMCPClient, type Connection } from '@langchain/mcp-adapters';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { McpServerInfo, McpServerInput } from '@mempengy/shared/ipc';
import type { Cipher } from '../../settings';
import {
  listenForCallback,
  offersSignIn,
  OAUTH_PORT,
  OAuthStore,
  PengyOAuthProvider,
  type CallbackListener,
  type McpAuth,
  type OAuthCallbackHub
} from './mcp-auth';
import { newServer, parseMcpConfig, type McpServerConfig } from './mcp-config';
import { DISK_FILES, type TextFiles } from '../../json-file';
import { copy } from '@mempengy/themes/active';

export { parseMcpConfig, splitCommand, type McpServerConfig } from './mcp-config';

export interface McpStatus {
  server: string;
  ok: boolean;
  tools: string[];
  error?: string;
  /** The server wants the user to sign in; no browser was opened. */
  needsSignIn?: boolean;
}

/** A connector an installed plugin brings. `revision` changes when the plugin's files do, so its server is started again. */
type PluginConnector = McpServerConfig & { plugin: string; revision?: number };

/** For a manager that only sets connectors up and signs in to them: it starts and connects to none. */
export interface McpAtRest {
  /** Every request of a sign-in is made with this. */
  fetch: typeof fetch;
  /** Whether a server at this address turns a request without a key away and offers a browser sign-in. */
  needsSignIn: (url: string) => Promise<boolean>;
}

/** What a live connection was made from, so a reload can tell whether it still holds. */
interface Connected {
  name: string;
  fingerprint: string;
  tools: StructuredToolInterface[];
}

/** What to tell the user to check, by how the server signs in. */
function refusedCheck(cfg: Extract<McpServerConfig, { url: string }>) {
  if (cfg.auth?.type === 'client_credentials') {
    return copy.system.connectors.checkClient;
  }

  if (cfg.auth?.type === 'oauth') {
    return copy.system.connectors.checkOauth;
  }

  return cfg.headers ? copy.system.connectors.checkToken : copy.system.connectors.checkAuth;
}

/** Turns a bare "401" into something the user can act on. */
function hint(cfg: McpServerConfig, msg: string) {
  if (!('url' in cfg) || !/\b40[13]\b|unauthori[sz]ed|forbidden/i.test(msg)) {
    return msg;
  }

  return copy.system.connectors.refused(refusedCheck(cfg), msg.slice(0, 160));
}

function authKind(cfg: McpServerConfig) {
  if (!('url' in cfg)) {
    return 'none';
  }

  return cfg.auth?.type ?? (Object.keys(cfg.headers ?? {}).length ? 'header' : 'none');
}

/** The command line or address, and which env or header names are set. */
function whereItPoints(cfg: McpServerConfig): Pick<McpServerInfo, 'kind' | 'target' | 'secretNames'> {
  if ('url' in cfg) {
    return { kind: 'url', target: cfg.url, secretNames: Object.keys(cfg.headers ?? {}) };
  }

  return { kind: 'command', target: [cfg.command, ...(cfg.args ?? [])].join(' '), secretNames: Object.keys(cfg.env ?? {}) };
}

/**
 * Connects to the servers in `mcp.json` and hands their tools to the agent, named `<server>_<tool>`.
 * Loaded once, on first use; a server that fails to start is reported in `status` and skipped, never fatal.
 */
export class McpManager {
  /** The servers or their sign-in changed: agents built before now hold stale tools. */
  readonly changed = new Changed();
  private loaded?: Promise<StructuredToolInterface[]>;
  status: McpStatus[] = [];
  private oauth: OAuthStore;
  private open: (url: string) => void;
  private port: number;
  private callbackUrl?: string;
  private callbackHub?: Pick<OAuthCallbackHub, 'waitForCallback'>;
  private onRedirect?: (redirect: {
    name: string;
    state: string;
    serverUrl: string;
    authConfig: Extract<McpAuth, { type: 'oauth' }>;
    verifier: string;
    discovery?: unknown;
  }) => Promise<void> | void;

  private onCancelSignIn?: (name: string) => Promise<void> | void;
  private canRunCommands: boolean;
  private extra: () => Record<string, PluginConnector>;
  private readonly servers?: () => Record<string, McpServerConfig>;
  private readonly files: TextFiles;
  private readonly configStorage?: { read(): Record<string, McpServerConfig>; write(servers: Record<string, McpServerConfig>): void };
  private readonly atRest?: McpAtRest;
  private readonly signIns = new ConnectorSignIn();
  private flows = new Map<string, () => void>();

  /** `open` sends the user to a sign-in page (the system browser in the app). */
  constructor(
    private file: string,
    opts: {
      cipher?: Cipher;
      open?: (url: string) => void;
      port?: number;
      callbackUrl?: string;
      callbackHub?: Pick<OAuthCallbackHub, 'waitForCallback'>;
      /** Persists a pending OAuth redirect state so another replica can finish the callback. */
      onRedirect?: (redirect: {
        name: string;
        state: string;
        serverUrl: string;
        authConfig: Extract<McpAuth, { type: 'oauth' }>;
        verifier: string;
        discovery?: unknown;
      }) => Promise<void> | void;
      onCancelSignIn?: (name: string) => Promise<void> | void;
      /** False for a user of a shared server: a command would run as the server itself, with its keys and everyone's files. Default true. */
      canRunCommands?: boolean;
      /** The servers to use instead of those in the file, where they are not the file's to say (a user's container). */
      servers?: () => Record<string, McpServerConfig>;
      /** Connectors that installed plugins bring, with the plugin that owns each. */ extra?: () => Record<string, PluginConnector>;
      /** Where `mcp.json` is read and written, when that is not the disk. */ files?: TextFiles;
      /** Direct object-level backing for `mcp.json`, avoiding virtual-file serialization when stored in database rows. */
      configStorage?: { read(): Record<string, McpServerConfig>; write(servers: Record<string, McpServerConfig>): void };
      /** Where sign-ins are kept, when that is not beside `mcp.json`. */ oauth?: OAuthStore;
      atRest?: McpAtRest;
    } = {}
  ) {
    this.files = opts.files ?? DISK_FILES;
    this.configStorage = opts.configStorage;
    this.atRest = opts.atRest;
    this.oauth =
      opts.oauth ??
      new OAuthStore(join(dirname(file), 'mcp-oauth.json'), opts.cipher ?? { available: () => false, encrypt: (plain) => plain, decrypt: (sealed) => sealed });
    this.open = opts.open ?? (() => {});
    this.port = opts.port ?? OAUTH_PORT;
    this.callbackUrl = opts.callbackUrl;
    this.callbackHub = opts.callbackHub;
    this.onRedirect = opts.onRedirect;
    this.onCancelSignIn = opts.onCancelSignIn;
    this.canRunCommands = opts.canRunCommands ?? true;
    this.extra = opts.extra ?? (() => ({}));
    this.servers = opts.servers;
  }

  /** What to put in the connection for a remote server: its headers, plus an auth provider for OAuth. */
  private connection(name: string, cfg: McpServerConfig): { conn: Record<string, unknown>; provider?: PengyOAuthProvider } {
    if (!('url' in cfg)) {
      return { conn: cfg };
    }

    const { auth, ...rest } = cfg;
    if (auth?.type === 'oauth') {
      const provider = new PengyOAuthProvider(name, auth, { store: this.oauth, open: this.open, port: this.port, callbackUrl: this.callbackUrl });

      const authProvider = provider.asAuthProvider();
      const refresh = authProvider.onUnauthorized!;
      authProvider.onUnauthorized = async (context) => {
        try {
          await refresh(context);
        } catch (error) {
          if (!provider.needsSignIn) {
            throw error;
          }

          await this.signIns.wait(name);
          provider.needsSignIn = false;
        }
      };

      return { conn: { ...rest, authProvider }, provider };
    }

    if (auth?.type === 'client_credentials') {
      return {
        conn: {
          ...rest,
          authProvider: new ClientCredentialsProvider({
            clientId: auth.clientId,
            clientSecret: auth.clientSecret,
            scope: auth.scope,
            ...(auth.issuer ? { expectedIssuer: auth.issuer } : {})
          } as ConstructorParameters<typeof ClientCredentialsProvider>[0])
        }
      };
    }

    return { conn: rest };
  }

  tools(): Promise<StructuredToolInterface[]> {
    return this.atRest ? Promise.resolve([]) : (this.loaded ??= this.load());
  }

  private async load(): Promise<StructuredToolInterface[]> {
    const servers = this.config();
    const all: StructuredToolInterface[] = [];
    this.status = [];
    for (const [name, server] of Object.entries(servers)) {
      if (this.isRefusedCommand(server)) {
        this.status.push({ server: name, ok: false, tools: [], error: copy.system.connectors.noCommands });
        continue;
      }

      const held = this.heldConnection(name, server);
      if (held) {
        all.push(...held.tools);
        this.status.push({ server: name, ok: true, tools: held.tools.map((tool) => tool.name) });
        continue;
      }

      // One client per server, so one failure cannot hide the others.
      const { conn, provider } = this.connection(name, server);
      const client = new MultiServerMCPClient({
        mcpServers: { [name]: conn as Connection },
        prefixToolNameWithServerName: true,
        additionalToolNamePrefix: '',
        throwOnLoadError: true,
        ...(provider ? { defaultToolTimeout: 330000 } : {})
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const loadedTools = await Promise.race([
          client.getTools(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(copy.system.connectors.timedOut)), 20_000);
          })
        ]);
        all.push(...loadedTools);
        this.status.push({ server: name, ok: true, tools: loadedTools.map((tool) => tool.name) });
        (this.clients ??= []).push(client);
        // Taken now, not before: connecting may itself have refreshed the sign-in.
        this.connections.set(client, { name, fingerprint: this.fingerprint(name, server), tools: loadedTools });
      } catch (e) {
        if (provider?.needsSignIn) {
          this.status.push({ server: name, ok: false, tools: [], needsSignIn: true });
        } else {
          this.status.push({ server: name, ok: false, tools: [], error: hint(server, String((e as { message?: unknown } | undefined)?.message ?? e)) });
        }

        void client.close().catch(() => {});
      } finally {
        clearTimeout(timer);
      }
    }

    return all;
  }

  /** Asked when a connector is saved and again before it is started: one may have been saved earlier, or come with a plugin. */
  private isRefusedCommand(server: McpServerConfig): boolean {
    return !this.canRunCommands && !('url' in server);
  }

  private clients?: MultiServerMCPClient[];
  private readonly connections = new WeakMap<MultiServerMCPClient, Connected>();

  private fingerprint(name: string, server: McpServerConfig): string {
    return JSON.stringify([server, this.extra()[name]?.revision, this.oauth.get(name)]);
  }

  private heldConnection(name: string, server: McpServerConfig): Connected | undefined {
    const fingerprint = this.fingerprint(name, server);

    return (this.clients ?? [])
      .map((client) => this.connections.get(client))
      .find((connection) => connection?.name === name && connection.fingerprint === fingerprint);
  }

  /** Connections that a reload replaced while runs still had their tools. */
  private retired: MultiServerMCPClient[] = [];
  private holds = 0;

  /** A run holds the connections while it lasts, so a change made meanwhile does not cut off its tools. Returns the release. */
  hold(): () => void {
    let isHeld = true;
    this.holds++;

    return () => {
      if (!isHeld) {
        return;
      }

      isHeld = false;
      this.holds--;
      if (!this.holds) {
        void this.closeRetired();
      }
    };
  }

  private async closeRetired() {
    const retired = this.retired;
    this.retired = [];
    await Promise.all(retired.map((client) => client.close().catch(() => {})));
  }

  /** Whether mcp.json has been there: from then on its absence is a file being replaced, not a user with no connectors. */
  private hasSeenFile = false;

  /** False while mcp.json is half written, or gone after having been there: what it holds then says nothing about what is wanted. */
  private isFileWhole(): boolean {
    if (this.configStorage) {
      return true;
    }

    const text = this.files.read(this.file);
    if (text === undefined) {
      return !this.hasSeenFile;
    }

    this.hasSeenFile = true;
    try {
      JSON.parse(text);

      return true;
    } catch {
      return false;
    }
  }

  /** Only what the user added by hand: this is what gets written back to mcp.json. */
  private fileConfig(): Record<string, McpServerConfig> {
    if (this.servers) {
      return this.servers();
    }

    if (this.configStorage) {
      return this.configStorage.read();
    }

    const text = this.files.read(this.file);
    if (text === undefined) {
      return {};
    }

    this.hasSeenFile = true;

    return parseMcpConfig(text);
  }

  /** Everything in use: the user's own, then those from enabled plugins (a plugin never replaces one of the user's). */
  private config(): Record<string, McpServerConfig> {
    const plugins = Object.fromEntries(
      Object.entries(this.extra()).map(([serverName, { plugin: _p, revision: _r, ...serverConfig }]) => [serverName, serverConfig as McpServerConfig])
    );

    return { ...plugins, ...this.fileConfig() };
  }

  private write(servers: Record<string, McpServerConfig>) {
    if (this.configStorage) {
      this.configStorage.write(servers);

      return;
    }

    this.files.write(this.file, JSON.stringify({ mcpServers: servers }, null, 2), 0o600); // may hold tokens
  }

  /** What the interface may show: where each server points, and which env/header names are set, never their values. */
  async list(): Promise<McpServerInfo[]> {
    await this.tools();

    return this.configured();
  }

  /** As `list`, without connecting to anything: a server not tried yet has no `ok`. */
  configured(): McpServerInfo[] {
    return Object.entries(this.config()).map(([name, serverConfig]) => this.describe(name, serverConfig));
  }

  private describe(name: string, serverConfig: McpServerConfig): McpServerInfo {
    const state = this.status.find((entry) => entry.server === name);
    const kind = authKind(serverConfig);

    return {
      name,
      plugin: this.fileConfig()[name] ? undefined : this.extra()[name]?.plugin,
      ...whereItPoints(serverConfig),
      auth: kind,
      needsSignIn: state?.needsSignIn,
      signedIn: kind === 'oauth' ? !!this.oauth.get(name).tokens : undefined,
      ok: state?.ok,
      tools: state?.tools ?? [],
      error: state?.error
    } satisfies McpServerInfo;
  }

  async save(name: string, input: McpServerInput): Promise<McpServerInfo[]> {
    if (!/^[A-Za-z0-9-]{1,32}$/.test(name)) {
      throw new Error(copy.system.connectors.nameRule);
    }

    const servers = this.fileConfig();
    if (servers[name] || this.config()[name]) {
      throw new Error(copy.system.connectors.exists(name));
    }

    const target = input.target.trim();
    if (!target) {
      throw new Error(copy.system.connectors.needTarget);
    }

    const server = newServer(input, target);
    if (this.isRefusedCommand(server)) {
      throw new Error(copy.system.connectors.noCommands);
    }

    servers[name] = server;
    this.write(servers);
    await this.reload();
    await this.useSignIn(name);

    return this.list();
  }

  /** An address added with no key that turns us away, and offers a browser sign-in, is saved as one that signs in. */
  private async useSignIn(name: string) {
    const servers = this.fileConfig();
    const server = servers[name];
    if (!server || !('url' in server) || server.auth || Object.keys(server.headers ?? {}).length) {
      return;
    }

    if (!(await this.asksForSignIn(name, server.url))) {
      return;
    }

    servers[name] = { ...server, auth: { type: 'oauth' } };
    this.write(servers);
    await this.reload();
  }

  private async asksForSignIn(name: string, url: string): Promise<boolean> {
    if (this.atRest) {
      return this.atRest.needsSignIn(url);
    }

    await this.tools();
    const error = this.status.find((entry) => entry.server === name)?.error;

    return !!error && /\b40[13]\b|unauthori[sz]ed|forbidden|refused access/i.test(error) && offersSignIn(url);
  }

  async remove(name: string): Promise<McpServerInfo[]> {
    const owner = this.extra()[name]?.plugin;
    if (owner && !this.fileConfig()[name]) {
      throw new Error(copy.system.connectors.fromPlugin(owner));
    }

    const servers = this.fileConfig();
    delete servers[name];
    this.write(servers);
    this.signIns.finish(name, new Error('Connector disconnected'));
    this.oauth.clear(name);
    await this.reload();

    return this.list();
  }

  /** Stop waiting for a sign-in that was started. */
  cancelSignIn(name: string) {
    this.flows.get(name)?.();
    void this.onCancelSignIn?.(name);
    this.signIns.finish(name, new Error('Connector sign-in cancelled'));
  }

  /** Forget a server's tokens; it asks for sign-in again. */
  async signOut(name: string): Promise<McpServerInfo[]> {
    this.signIns.finish(name, new Error('Connector disconnected'));
    this.oauth.clear(name);
    await this.reload();

    return this.list();
  }

  waitingFor(threadId: string) {
    return this.signIns.waitingFor(threadId);
  }

  /**
   * Sign in to an OAuth server: open its sign-in page in the browser, wait for the browser to return to a loopback
   * address, trade the code for tokens, then reconnect. Resolves once signed in; throws if refused or timed out.
   */
  async signIn(name: string): Promise<McpServerInfo[]> {
    const cfg = this.config()[name];
    if (!cfg || !('url' in cfg) || cfg.auth?.type !== 'oauth') {
      throw new Error(copy.system.connectors.noOauth);
    }

    if (this.callbackHub && !this.callbackUrl) {
      throw new Error('HTTPS is required for OAuth connectors on remote servers. Set PENGY_PUBLIC_URL=https://...');
    }

    const provider = new PengyOAuthProvider(name, cfg.auth, {
      store: this.oauth,
      open: (url) => {
        const persist = this.onRedirect?.({
          name,
          state: provider.pendingState,
          serverUrl: cfg.url,
          authConfig: cfg.auth as Extract<McpAuth, { type: 'oauth' }>,
          verifier: provider.codeVerifier(),
          discovery: provider.discoveryState()
        });
        void Promise.resolve(persist).then(() => this.open(url));
      },
      port: this.port,
      callbackUrl: this.callbackUrl
    });
    provider.interactive = true;
    if (this.flows.has(name)) {
      throw new Error(copy.system.connectors.waiting);
    }

    const listener: CallbackListener = this.callbackHub
      ? this.callbackHub.waitForCallback(() => provider.pendingState)
      : listenForCallback(this.port, () => provider.pendingState);
    this.flows.set(name, listener.cancel);
    try {
      await listener.ready;
      this.oauth.clearTokens(name);
      const fetchFn = this.atRest?.fetch;
      const first = await auth(provider, { serverUrl: cfg.url, scope: cfg.auth.scope, fetchFn });
      if (first === 'REDIRECT') {
        const cb = await listener.result;
        const second = cb.alreadyExchanged
          ? 'AUTHORIZED'
          : await auth(provider, { serverUrl: cfg.url, authorizationCode: cb.code, iss: cb.iss, scope: cfg.auth.scope, fetchFn });
        if (second !== 'AUTHORIZED') {
          throw new Error(copy.system.connectors.incomplete);
        }
      }
    } finally {
      this.flows.delete(name);
      listener.close();
    }

    this.signIns.finish(name);
    await this.reload();

    return this.list();
  }

  /**
   * Reads mcp.json, the plugins' connectors and the sign-ins again. A connection made from what is still there stays; the next run makes
   * the others. A mcp.json that is missing or half written leaves everything as it is.
   */
  async reload() {
    this.oauth.reload();
    if (!this.isFileWhole()) {
      return;
    }

    const servers = this.config();
    const keptNames = new Set<string>();
    await this.replace((connection) => {
      const server = servers[connection.name];
      if (!server || keptNames.has(connection.name) || connection.fingerprint !== this.fingerprint(connection.name, server)) {
        return false;
      }

      keptNames.add(connection.name);

      return true;
    });
  }

  /** Drops every connection, so the next run makes them all again: what the user asks for when a server has restarted or changed its tools. */
  async reconnect() {
    this.oauth.reload();
    await this.replace(() => false);
  }

  private async replace(isKept: (connection: Connected) => boolean) {
    this.loaded = undefined;
    // Taken first, so a load that starts meanwhile keeps the clients it opens.
    const clients = this.clients ?? [];
    const kept = clients.filter((client) => {
      const connection = this.connections.get(client);

      return !!connection && isKept(connection);
    });
    this.retired.push(...clients.filter((client) => !kept.includes(client)));
    this.clients = kept.length ? kept : undefined;
    if (!this.holds) {
      await this.closeRetired();
    }

    this.changed.emit();
  }

  async close() {
    this.signIns.close();
    const clients = this.clients ?? [];
    this.clients = undefined;
    await Promise.all([this.closeRetired(), ...clients.map((client) => client.close().catch(() => {}))]);
  }
}
