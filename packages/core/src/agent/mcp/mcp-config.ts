import type { McpServerInput } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import type { McpAuth } from './mcp-auth';

/** One server in `mcp.json`, in the same shape other MCP clients use: a local command, or a URL. */
export type McpServerConfig =
  { command: string; args?: string[]; env?: Record<string, string> } | { url: string; headers?: Record<string, string>; auth?: McpAuth };

/** Splits a command line on spaces, keeping "quoted parts" together. */
export function splitCommand(line: string): string[] {
  return (line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((part) => part.replace(/^(["'])(.*)\1$/, '$2'));
}

const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

export function parseAuth(raw: unknown): McpAuth | undefined {
  const auth = (raw ?? {}) as Record<string, unknown>;
  if (auth.type === 'oauth') {
    return { type: 'oauth', clientId: str(auth.clientId), clientSecret: str(auth.clientSecret), scope: str(auth.scope) };
  }

  if (auth.type === 'client_credentials' && str(auth.clientId) && str(auth.clientSecret)) {
    return {
      type: 'client_credentials',
      clientId: str(auth.clientId)!,
      clientSecret: str(auth.clientSecret)!,
      scope: str(auth.scope),
      issuer: str(auth.issuer)
    };
  }

  return undefined;
}

const asStrings = (value: unknown) => (value && typeof value === 'object' ? (value as Record<string, string>) : undefined);

/** One server's entry: a command to run, or an address. */
function parseServer(entry: Record<string, unknown> | null): McpServerConfig | undefined {
  if (!entry || typeof entry !== 'object') {
    return undefined;
  }

  if (typeof entry.command === 'string' && entry.command) {
    return { command: entry.command, args: Array.isArray(entry.args) ? entry.args.map(String) : [], env: asStrings(entry.env) };
  }

  if (typeof entry.url === 'string' && /^https?:\/\//.test(entry.url)) {
    return { url: entry.url, headers: asStrings(entry.headers), auth: parseAuth(entry.auth) };
  }

  return undefined;
}

/** Reads `{ "mcpServers": { name: config } }`. Anything malformed is dropped; a bad file means no servers. */
export function parseMcpConfig(raw: string): Record<string, McpServerConfig> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }

  const out: Record<string, McpServerConfig> = {};
  const entries = (parsed as { mcpServers?: Record<string, Record<string, unknown>> } | null)?.mcpServers ?? {};
  for (const [name, entry] of Object.entries(entries)) {
    const server = /^[A-Za-z0-9_-]{1,32}$/.test(name) ? parseServer(entry) : undefined;
    if (server) {
      out[name] = server;
    }
  }

  return out;
}

/** The sign-in an added server asks for, if any. */
function newAuth(auth: McpServerInput['auth']): McpAuth | undefined {
  if (auth?.type === 'oauth') {
    const config = parseAuth({ type: 'oauth', clientId: auth.clientId, clientSecret: auth.clientSecret, scope: auth.scope });
    if (auth.clientSecret?.trim() && !auth.clientId?.trim()) {
      throw new Error(copy.system.connectors.needClientId);
    }

    return config;
  }

  if (auth?.type === 'client_credentials') {
    const config = parseAuth({ ...auth });
    if (!config) {
      throw new Error(copy.system.connectors.needCredentials);
    }

    return config;
  }

  return undefined;
}

function withBearer(headers: Record<string, string> | undefined, auth: McpServerInput['auth']) {
  if (auth?.type !== 'bearer') {
    return headers;
  }

  if (!auth.token.trim()) {
    throw new Error(copy.system.connectors.needToken);
  }

  return { ...headers, Authorization: `Bearer ${auth.token.trim().replace(/^Bearer\s+/i, '')}` };
}

/** The `mcp.json` entry for what the user typed: an address, or a command line. */
export function newServer(input: McpServerInput, target: string): McpServerConfig {
  const pairs = Object.fromEntries(input.secrets.filter((secret) => secret.name.trim()).map((secret) => [secret.name.trim(), secret.value]));
  const given = Object.keys(pairs).length > 0 ? pairs : undefined;
  if (!/^https?:\/\//.test(target)) {
    const [command, ...args] = splitCommand(target);

    return { command, args, env: given };
  }

  const headers = withBearer(given, input.auth);
  const auth = newAuth(input.auth);

  return { url: target, headers, ...(auth ? { auth } : {}) };
}
