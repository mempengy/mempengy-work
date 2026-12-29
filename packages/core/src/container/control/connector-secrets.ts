// The secret of a request to a connector (an MCP server): the headers it was added with, and its sign-in, renewed the way the agent's
// own connections renew it. All of it goes to the connector's own origin and no other.
import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http';
import { auth, ClientCredentialsProvider, extractWWWAuthenticateParams, OAuthError, OAuthErrorCode } from '@modelcontextprotocol/client';
import { PengyOAuthProvider, type McpAuth, type OAuthRecords } from '../../agent/mcp-auth';
import { parseMcpConfig, type McpServerConfig } from '../../agent/mcp-config';
import type { TextFiles } from '../../json-file';
import { DOCUMENTS_DIR } from './documents';
import type { GatewayRequest, GatewaySecret } from './gateway';
import { ContainerRefusal } from './refusal';
import type { Renewals } from './renewals';
import type { ConnectorSignIn, StoredSecrets } from './stored-secrets';
import { originOf } from './user-settings';

/** A token is asked for anew this long before it runs out. */
const AHEAD_MS = 60_000;

type RemoteServer = Extract<McpServerConfig, { url: string }>;
type OAuthServer = Extract<McpAuth, { type: 'oauth' }>;
type Client = Extract<McpAuth, { type: 'client_credentials' }>;

export interface ConnectorSecretParts {
  stored: StoredSecrets;
  renewals: Renewals;
  signInFetch: typeof fetch;
}

interface Connector {
  ownerId: string;
  name: string;
  url: URL;
  server: RemoteServer;
}

const accessTokenOf = (signIn: ConnectorSignIn | undefined): string | undefined => {
  const token = (signIn?.tokens as { access_token?: unknown } | undefined)?.access_token;

  return typeof token === 'string' && token ? token : undefined;
};

const canRefresh = (signIn: ConnectorSignIn) => !!(signIn.tokens as { refresh_token?: unknown } | undefined)?.refresh_token;

/** What the refusal of the connector says about where to sign in. */
function refusalParams(refusal: IncomingHttpHeaders) {
  const challenge = refusal['www-authenticate'];

  return extractWWWAuthenticateParams(new Response(null, { status: 401, headers: challenge ? { 'www-authenticate': challenge } : {} }));
}

/** The connector's own headers, then the token. An address with a user name and password in it signs in with those. */
function putHeaders({ server, url }: Connector, token: string | undefined, headers: OutgoingHttpHeaders): void {
  if (url.username || url.password) {
    const pair = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
    headers.authorization = `Basic ${Buffer.from(pair).toString('base64')}`;
  }

  for (const [header, value] of Object.entries(server.headers ?? {})) {
    if (typeof value === 'string') {
      headers[header.toLowerCase()] = value;
    }
  }

  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
}

export class ConnectorSecrets {
  /** Tokens of connectors that sign in as this server's client, held in memory: asking again costs one request. */
  private readonly clientTokens = new Map<string, Promise<{ token: string; expiresAt: number }>>();

  constructor(private readonly parts: ConnectorSecretParts) {}

  async secretOf({ identity: { ownerId }, id }: GatewayRequest, files: TextFiles): Promise<GatewaySecret | undefined> {
    const servers = parseMcpConfig(files.read(`${DOCUMENTS_DIR}/mcp.json`) ?? '');
    const server = Object.hasOwn(servers, id) ? servers[id] : undefined;
    if (!server || !('url' in server) || !originOf(server.url)) {
      return undefined;
    }

    const connector = { ownerId, name: id, url: new URL(server.url), server };
    if (server.auth?.type === 'oauth') {
      const token = accessTokenOf(await this.parts.stored.connectorSignIn(ownerId, id));

      return this.signedIn(connector, server.auth, token);
    }

    if (server.auth?.type === 'client_credentials') {
      return this.asClient(connector, server.auth, false);
    }

    return this.secretWith(connector, undefined);
  }

  private secretWith(connector: Connector, token: string | undefined, renew?: GatewaySecret['renew']): GatewaySecret {
    return { origins: [connector.url.origin], apply: (headers) => putHeaders(connector, token, headers), renew };
  }

  private signedIn(connector: Connector, config: OAuthServer, token: string | undefined): GatewaySecret {
    return this.secretWith(
      connector,
      token,
      token
        ? async (refusal) => {
            const next = await this.refresh(connector, config, token, refusal);

            return next && next !== token ? this.signedIn(connector, config, next) : undefined;
          }
        : undefined
    );
  }

  /** The token that replaces the refused one. */
  private async refresh(connector: Connector, config: OAuthServer, refused: string, refusal: IncomingHttpHeaders) {
    const { stored, renewals } = this.parts;
    const { ownerId, name } = connector;
    const next = await renewals.run<ConnectorSignIn>(ownerId, `connector:${name}`, {
      read: () => stored.connectorSignIn(ownerId, name),
      isStale: (signIn) => accessTokenOf(signIn) === refused && canRefresh(signIn),
      renew: (signIn) => this.trade(connector, config, signIn, refusal)
    });

    return accessTokenOf(next);
  }

  /** The protocol's own refresh, on a copy of the record. It is saved only over the record it came from. */
  private async trade(connector: Connector, config: OAuthServer, signIn: ConnectorSignIn, refusal: IncomingHttpHeaders) {
    const { stored, signInFetch } = this.parts;
    const { ownerId, name, server } = connector;
    let record = signIn;
    const records: OAuthRecords = {
      get: () => record,
      set: (_name, patch) => void (record = { ...record, ...patch }),
      clearTokens: () => void (record = { clientInfo: record.clientInfo }),
      refreshing: (_name, work) => work()
    };
    // Never interactive: where only a person can help, it throws.
    const provider = new PengyOAuthProvider(name, config, { store: records, open: () => undefined });
    try {
      await auth(provider, { serverUrl: server.url, ...refusalParams(refusal), fetchFn: signInFetch });
    } catch (error) {
      if (error instanceof OAuthError && error.code !== OAuthErrorCode.ServerError) {
        records.clearTokens(name);
      } else {
        console.warn(`[gateway] Connector "${name}" could not renew its sign-in.`);
      }
    }

    if (record === signIn) {
      return signIn;
    }

    const isSaved = await stored.replaceConnectorSignIn(ownerId, name, signIn, record);

    return isSaved ? record : stored.connectorSignIn(ownerId, name);
  }

  private async asClient(connector: Connector, config: Client, isRefused: boolean): Promise<GatewaySecret> {
    const { ownerId, name, server } = connector;
    // A changed address or client gets its own token.
    const key = createHash('sha256')
      .update(JSON.stringify([ownerId, name, server.url, config]))
      .digest('hex');
    const held = this.clientTokens.get(key);
    let found = held && !isRefused ? await held : undefined;
    if (!found || found.expiresAt - Date.now() < AHEAD_MS) {
      // Somebody else may have asked for a new one while we looked.
      let asked = this.clientTokens.get(key);
      if (!asked || asked === held) {
        asked = this.askToken(server, config);
        this.clientTokens.set(key, asked);
        asked.catch(() => this.clientTokens.delete(key));
      }

      found = await asked;
    }

    const renew = isRefused ? undefined : () => this.asClient(connector, config, true);

    return this.secretWith(connector, found.token, renew);
  }

  private async askToken(server: RemoteServer, config: Client) {
    const provider = new ClientCredentialsProvider({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      scope: config.scope,
      ...(config.issuer ? { expectedIssuer: config.issuer } : {})
    } as ConstructorParameters<typeof ClientCredentialsProvider>[0]);
    try {
      await auth(provider, { serverUrl: server.url, scope: config.scope, fetchFn: this.parts.signInFetch });
    } catch (error) {
      if (error instanceof ContainerRefusal) {
        throw error;
      }

      // Its own message may quote what was sent.
      throw new ContainerRefusal('unavailable', `The connector at ${new URL(server.url).host} did not give a sign-in to this server’s client.`);
    }

    const tokens = provider.tokens();
    if (!tokens?.access_token) {
      throw new ContainerRefusal('unavailable', 'The connector gave no token.');
    }

    return { token: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000 };
  }
}
