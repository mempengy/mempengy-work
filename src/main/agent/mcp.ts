import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Changed } from '../changes';
import { dirname, join } from 'node:path';
import { auth, ClientCredentialsProvider } from '@modelcontextprotocol/client';
import { MultiServerMCPClient } from '@langchain/mcp-adapters';
import type { McpServerInfo, McpServerInput } from '../../shared/ipc';
import type { Cipher } from '../settings';
import { listenForCallback, OAUTH_PORT, OAuthStore, PengyOAuthProvider, type McpAuth } from './mcp-auth';
import { writeJson } from '../json-file';
import { copy } from '../../themes/active';

/** One server in `mcp.json`, in the same shape other MCP clients use: a local command, or a URL. */
export type McpServerConfig =
  { command: string; args?: string[]; env?: Record<string, string> } | { url: string; headers?: Record<string, string>; auth?: McpAuth };

export interface McpStatus {
  server: string;
  ok: boolean;
  tools: string[];
  error?: string;
  /** The server wants the user to sign in; no browser was opened. */
  needsSignIn?: boolean;
}

/** Splits a command line on spaces, keeping "quoted parts" together. */
export function splitCommand(line: string): string[] {
  return (line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((p) => p.replace(/^(["'])(.*)\1$/, '$2'));
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function parseAuth(a: any): McpAuth | undefined {
  if (a?.type === 'oauth') {
    return { type: 'oauth', clientId: str(a.clientId), clientSecret: str(a.clientSecret), scope: str(a.scope) };
  }

  if (a?.type === 'client_credentials' && str(a.clientId) && str(a.clientSecret)) {
    return { type: 'client_credentials', clientId: str(a.clientId)!, clientSecret: str(a.clientSecret)!, scope: str(a.scope), issuer: str(a.issuer) };
  }

  return undefined;
}

/** Reads `{ "mcpServers": { name: config } }`. Anything malformed is dropped; a bad file means no servers. */
export function parseMcpConfig(raw: string): Record<string, McpServerConfig> {
  let j: any;
  try {
    j = JSON.parse(raw);
  } catch {
    return {};
  }

  const out: Record<string, McpServerConfig> = {};
  for (const [name, c] of Object.entries<any>(j?.mcpServers ?? {})) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name) || !c || typeof c !== 'object') {
      continue;
    }

    if (typeof c.command === 'string' && c.command) {
      out[name] = { command: c.command, args: Array.isArray(c.args) ? c.args.map(String) : [], env: c.env && typeof c.env === 'object' ? c.env : undefined };
    } else if (typeof c.url === 'string' && /^https?:\/\//.test(c.url)) {
      out[name] = { url: c.url, headers: c.headers && typeof c.headers === 'object' ? c.headers : undefined, auth: parseAuth(c.auth) };
    }
  }

  return out;
}

/** Turns a bare "401" into something the user can act on. */
function hint(cfg: McpServerConfig, msg: string) {
  if (!('url' in cfg) || !/\b40[13]\b|unauthori[sz]ed|forbidden/i.test(msg)) {
    return msg;
  }

  const what =
    cfg.auth?.type === 'client_credentials'
      ? copy.system.connectors.checkClient
      : cfg.auth?.type === 'oauth'
        ? copy.system.connectors.checkOauth
        : cfg.headers
          ? copy.system.connectors.checkToken
          : copy.system.connectors.checkAuth;

  return copy.system.connectors.refused(what, msg.slice(0, 160));
}

/**
 * Connects to the servers in `mcp.json` and hands their tools to the agent, named `<server>_<tool>`.
 * Loaded once, on first use; a server that fails to start is reported in `status` and skipped, never fatal.
 */
export class McpManager {
  /** The servers or their sign-in changed: agents built before now hold stale tools. */
  readonly changed = new Changed();
  private loaded?: Promise<any[]>;
  status: McpStatus[] = [];
  private oauth: OAuthStore;
  private open: (url: string) => void;
  private port: number;
  private extra: () => Record<string, McpServerConfig & { plugin: string }>;
  private flows = new Map<string, () => void>();

  /** `open` sends the user to a sign-in page (the system browser in the app). */
  constructor(
    private file: string,
    opts: {
      cipher?: Cipher;
      open?: (url: string) => void;
      port?: number;
      /** Connectors that installed plugins bring, with the plugin that owns each. */ extra?: () => Record<string, McpServerConfig & { plugin: string }>;
    } = {}
  ) {
    this.oauth = new OAuthStore(join(dirname(file), 'mcp-oauth.json'), opts.cipher ?? { available: () => false, encrypt: (x) => x, decrypt: (x) => x });
    this.open = opts.open ?? (() => {});
    this.port = opts.port ?? OAUTH_PORT;
    this.extra = opts.extra ?? (() => ({}));
  }

  /** What to put in the connection for a remote server: its headers, plus an auth provider for OAuth. */
  private connection(name: string, cfg: McpServerConfig): { conn: any; provider?: PengyOAuthProvider } {
    if (!('url' in cfg)) {
      return { conn: cfg };
    }

    const { auth: a, ...rest } = cfg;
    if (a?.type === 'oauth') {
      const provider = new PengyOAuthProvider(name, a, this.oauth, this.open, this.port);

      return { conn: { ...rest, authProvider: provider.asAuthProvider() }, provider };
    }

    if (a?.type === 'client_credentials') {
      return {
        conn: {
          ...rest,
          authProvider: new ClientCredentialsProvider({
            clientId: a.clientId,
            clientSecret: a.clientSecret,
            scope: a.scope,
            ...(a.issuer ? { expectedIssuer: a.issuer } : {})
          } as any)
        }
      };
    }

    return { conn: rest };
  }

  tools(): Promise<any[]> {
    return (this.loaded ??= this.load());
  }

  private async load(): Promise<any[]> {
    const servers = this.config();
    const all: any[] = [];
    this.status = [];
    for (const [name, cfg] of Object.entries(servers)) {
      // One client per server, so one failure cannot hide the others.
      const { conn, provider } = this.connection(name, cfg);
      const c = new MultiServerMCPClient({
        mcpServers: { [name]: conn },
        prefixToolNameWithServerName: true,
        additionalToolNamePrefix: '',
        throwOnLoadError: true
      });
      try {
        const t = await Promise.race([c.getTools(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error(copy.system.connectors.timedOut)), 20_000))]);
        all.push(...t);
        this.status.push({ server: name, ok: true, tools: t.map((x: any) => x.name) });
        (this.clients ??= []).push(c);
      } catch (e: any) {
        if (provider?.needsSignIn) {
          this.status.push({ server: name, ok: false, tools: [], needsSignIn: true });
        } else {
          this.status.push({ server: name, ok: false, tools: [], error: hint(cfg, String(e?.message ?? e)) });
        }

        void c.close().catch(() => {});
      }
    }

    return all;
  }

  private clients?: MultiServerMCPClient[];

  /** Only what the user added by hand: this is what gets written back to mcp.json. */
  private fileConfig(): Record<string, McpServerConfig> {
    return existsSync(this.file) ? parseMcpConfig(readFileSync(this.file, 'utf8')) : {};
  }

  /** Everything in use: the user's own, then those from enabled plugins (a plugin never replaces one of the user's). */
  private config(): Record<string, McpServerConfig> {
    const plugins = Object.fromEntries(Object.entries(this.extra()).map(([n, { plugin: _p, ...c }]) => [n, c as McpServerConfig]));

    return { ...plugins, ...this.fileConfig() };
  }

  private write(servers: Record<string, McpServerConfig>) {
    writeJson(this.file, { mcpServers: servers }, { pretty: true, mode: 0o600 }); // may hold tokens
  }

  /** What the interface may show: where each server points, and which env/header names are set, never their values. */
  async list(): Promise<McpServerInfo[]> {
    await this.tools();

    return Object.entries(this.config()).map(([name, c]) => {
      const st = this.status.find((x) => x.server === name);
      const url = 'url' in c;
      const kind = !url ? 'none' : (c.auth?.type ?? (Object.keys(c.headers ?? {}).length ? 'header' : 'none'));

      return {
        name,
        plugin: this.fileConfig()[name] ? undefined : this.extra()[name]?.plugin,
        kind: url ? 'url' : 'command',
        target: url ? c.url : [c.command, ...(c.args ?? [])].join(' '),
        secretNames: Object.keys((url ? c.headers : c.env) ?? {}),
        auth: kind,
        needsSignIn: st?.needsSignIn,
        signedIn: kind === 'oauth' ? !!this.oauth.get(name).tokens : undefined,
        ok: st?.ok,
        tools: st?.tools ?? [],
        error: st?.error
      } satisfies McpServerInfo;
    });
  }

  async save(name: string, input: McpServerInput): Promise<McpServerInfo[]> {
    if (!/^[A-Za-z0-9-]{1,32}$/.test(name)) {
      throw new Error(copy.system.connectors.nameRule);
    }

    const servers = this.fileConfig();
    if (servers[name] || this.config()[name]) {
      throw new Error(copy.system.connectors.exists(name));
    }

    const t = input.target.trim();
    if (!t) {
      throw new Error(copy.system.connectors.needTarget);
    }

    const pairs = Object.fromEntries(input.secrets.filter((p) => p.name.trim()).map((p) => [p.name.trim(), p.value]));
    const has = Object.keys(pairs).length > 0;
    if (/^https?:\/\//.test(t)) {
      const a = input.auth;
      let headers: Record<string, string> | undefined = has ? pairs : undefined;
      if (a?.type === 'bearer') {
        if (!a.token.trim()) {
          throw new Error(copy.system.connectors.needToken);
        }

        headers = { ...headers, Authorization: `Bearer ${a.token.trim().replace(/^Bearer\s+/i, '')}` };
      }

      let authCfg: McpAuth | undefined;
      if (a?.type === 'oauth') {
        authCfg = parseAuth({ type: 'oauth', clientId: a.clientId, clientSecret: a.clientSecret, scope: a.scope });
      }

      if (a?.type === 'client_credentials') {
        authCfg = parseAuth({ ...a });
        if (!authCfg) {
          throw new Error(copy.system.connectors.needCredentials);
        }
      }

      if (a?.type === 'oauth' && a.clientSecret?.trim() && !a.clientId?.trim()) {
        throw new Error(copy.system.connectors.needClientId);
      }

      servers[name] = { url: t, headers, ...(authCfg ? { auth: authCfg } : {}) };
    } else {
      const [command, ...args] = splitCommand(t);
      servers[name] = { command, args, env: has ? pairs : undefined };
    }

    this.write(servers);
    await this.reload();

    return this.list();
  }

  async remove(name: string): Promise<McpServerInfo[]> {
    const owner = this.extra()[name]?.plugin;
    if (owner && !this.fileConfig()[name]) {
      throw new Error(copy.system.connectors.fromPlugin(owner));
    }

    const servers = this.fileConfig();
    delete servers[name];
    this.write(servers);
    this.oauth.clear(name);
    await this.reload();

    return this.list();
  }

  /** Stop waiting for a sign-in that was started. */
  cancelSignIn(name: string) {
    this.flows.get(name)?.();
  }

  /** Forget a server's tokens; it asks for sign-in again. */
  async signOut(name: string): Promise<McpServerInfo[]> {
    this.oauth.clear(name);
    await this.reload();

    return this.list();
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

    const provider = new PengyOAuthProvider(name, cfg.auth, this.oauth, this.open, this.port);
    provider.interactive = true;
    if (this.flows.has(name)) {
      throw new Error(copy.system.connectors.waiting);
    }

    const listener = listenForCallback(this.port, () => provider.pendingState);
    this.flows.set(name, listener.cancel);
    try {
      await listener.ready;
      this.oauth.clearTokens(name);
      const first = await auth(provider, { serverUrl: cfg.url, scope: cfg.auth.scope });
      if (first === 'REDIRECT') {
        const cb = await listener.result;
        const second = await auth(provider, { serverUrl: cfg.url, authorizationCode: cb.code, iss: cb.iss, scope: cfg.auth.scope });
        if (second !== 'AUTHORIZED') {
          throw new Error(copy.system.connectors.incomplete);
        }
      }
    } finally {
      this.flows.delete(name);
      listener.close();
    }

    await this.reload();

    return this.list();
  }

  /** Forget what was loaded; the next run reconnects (after editing mcp.json). */
  async reload() {
    this.loaded = undefined;
    await this.close();
    this.changed.emit();
  }

  async close() {
    // Taken first, so a load that starts meanwhile keeps the clients it opens.
    const clients = this.clients ?? [];
    this.clients = undefined;
    await Promise.all(clients.map((c) => c.close().catch(() => {})));
  }
}
