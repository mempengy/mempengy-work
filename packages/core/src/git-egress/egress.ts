import { request as httpsRequest } from 'node:https';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import type { Duplex } from 'node:stream';
import { TLSSocket, createSecureContext } from 'node:tls';
import type { GitUse } from '../git-hosting/accounts';
import type { GitHosting } from '../git-hosting/hosting';
import type { CertificateAuthority } from './ca';
import type { GitApprovals } from './approvals';
import { pushRefusal, readPushCommands } from './push-refs';

/** What the administrator allows. Left out of the Hub configuration, credentials are allowed for every host and each chat is asked. */
export interface EgressPolicy {
  allowUserCredentials: boolean;
  /** When not empty, the only hosts a credential may be sent to. */
  allowedHosts: string[];
  requireApproval: boolean;
  /** When set, a push may only create, move or delete branches whose names start with this (`pengy/`). Without it, a credential's own rights decide. */
  pushBranchPrefix?: string;
}

export const DEFAULT_EGRESS_POLICY: EgressPolicy = { allowUserCredentials: true, allowedHosts: [], requireApproval: true };

export type { GitUse } from '../git-hosting/accounts';

export interface TunnelRequest {
  ownerId: string;
  /**
   * The chat whose command opened it, or null for the core's own git commands on the person's behalf (a feature's cache of clones). Those
   * need no running chat and no approval, and may only read: a push is refused.
   */
  chatId: string | null;
  host: string;
  port: number;
}

/** What the egress asks of git hosting. */
export type EgressAccounts = Pick<GitHosting, 'find' | 'use' | 'authorizationFor' | 'markNeedsSignIn' | 'hostsOf'>;

export interface GitEgressOptions {
  accounts: EgressAccounts;
  authority: Pick<CertificateAuthority, 'leafFor'>;
  approvals: GitApprovals;
  policy?: EgressPolicy;
  /** Whether this chat belongs to this owner: a computer may only act for its owner's chats. */
  ownsChat(chatId: string, ownerId: string): boolean | Promise<boolean>;
  /** Whether a run of this chat is in flight: a command left behind after a run ended gets nothing. */
  isRunning(chatId: string): boolean;
  record?(use: GitUse): void;
  /** Where requests really go. Tests point it at a server of their own. */
  upstream?: { host?: string; port?: number; ca?: string };
  requestsPerMinute?: number;
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'authorization'
]);

/**
 * The part of the server that answers a git host's HTTPS for a computer. A computer's connection to a host with a credential ends here
 * rather than there: this answers with a certificate its computer trusts, reads each request, adds the credential that applies (if the
 * chat may use it), and sends the request on to the real host. The secret goes only to its own host, and never to the computer.
 */
export class GitEgress {
  private readonly policy: EgressPolicy;
  private readonly server: Server;
  private readonly recent = new Map<string, number[]>();

  constructor(private readonly options: GitEgressOptions) {
    this.policy = options.policy ?? DEFAULT_EGRESS_POLICY;
    this.server = createServer((incoming, response) => void this.forward(incoming, response));
  }

  /** Why this connection is not for the server, or null when it is: the host has one of the owner's credentials, and the chat is theirs and running. */
  async refusal(request: TunnelRequest): Promise<string | null> {
    if (!this.policy.allowUserCredentials) {
      return 'This server does not let chats use personal git credentials.';
    }

    if (request.chatId !== null && !(await this.options.ownsChat(request.chatId, request.ownerId))) {
      return 'That chat is not yours.';
    }

    if (request.chatId !== null && !this.options.isRunning(request.chatId)) {
      return 'No run of that chat is going.';
    }

    const hosts = await this.options.accounts.hostsOf(request.ownerId);
    if (!hosts.includes(request.host.toLowerCase())) {
      if (this.policy.allowedHosts.length && !this.policy.allowedHosts.includes(request.host.toLowerCase())) {
        return `This server does not let credentials be used with ${request.host}.`;
      }

      return 'You have no account for that host.';
    }

    return null;
  }

  /** Serves one connection a computer opened to `request.host`. Call after `refusal` returned null. */
  async serve(request: TunnelRequest, connection: Duplex): Promise<void> {
    const leaf = await this.options.authority.leafFor(request.host.toLowerCase());
    const socket = new TLSSocket(connection, {
      isServer: true,
      secureContext: createSecureContext({ cert: leaf.cert, key: leaf.key }),
      ALPNProtocols: ['http/1.1']
    });
    socket.on('error', () => socket.destroy());
    Object.assign(socket, { pengyTunnel: request });
    this.server.emit('connection', socket);
  }

  private isOverLimit(ownerId: string): boolean {
    const now = Date.now();
    const times = (this.recent.get(ownerId) ?? []).filter((time) => now - time < 60_000);
    times.push(now);
    this.recent.set(ownerId, times);

    return times.length > (this.options.requestsPerMinute ?? 1200);
  }

  private async forward(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const tunnel = (incoming.socket as unknown as { pengyTunnel: TunnelRequest }).pengyTunnel;
    const path = incoming.url ?? '/';
    const pathOnly = path.split('?')[0];
    const method = incoming.method ?? 'GET';
    const recordOutcome = (outcome: GitUse['outcome'], accountId: string | null, status: number | null) =>
      this.options.record?.({ ownerId: tunnel.ownerId, accountId, chatId: tunnel.chatId, host: tunnel.host, method, path: pathOnly, outcome, status });
    const stop = (status: number, outcome: GitUse['outcome'], accountId: string | null, message: string) => {
      recordOutcome(outcome, accountId, status);
      response.writeHead(status, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(message) });
      response.end(message);
      incoming.resume();
    };

    try {
      const account = await this.options.accounts.find(tunnel.ownerId, tunnel.host, pathOnly);
      if (tunnel.chatId === null && isWrite(method, pathOnly)) {
        return stop(403, 'rejected', account?.id ?? null, 'Only reading is allowed here.\n');
      }

      const held = account ? this.heldBack(tunnel, account) : null;
      if (account && held) {
        return stop(held.status, held.outcome, account.id, held.message);
      }

      // A push is read as far as its commands, and stopped before the credential is used when it changes a branch it may not.
      const push = await this.readPush(incoming, method, pathOnly);
      if (push?.refusal) {
        return stop(403, 'rejected', account?.id ?? null, `${push.refusal}\n`);
      }

      const secret = account ? await this.options.accounts.use(tunnel.ownerId, account.id) : null;
      const headers = Object.fromEntries(Object.entries(incoming.headers).filter(([name]) => !HOP_BY_HOP.has(name)));
      if (account && secret) {
        headers.authorization = this.options.accounts.authorizationFor(account, pathOnly, secret, tunnel.host);
      }

      const upstream = this.upstreamRequest(tunnel, { method, path, headers });
      upstream.on('response', (answer) => {
        if (account && answer.statusCode === 401) {
          void this.options.accounts.markNeedsSignIn(tunnel.ownerId, account.id);
          recordOutcome('rejected', account.id, 401);
        } else {
          recordOutcome(account ? 'sent' : 'anonymous', account?.id ?? null, answer.statusCode ?? null);
        }

        response.writeHead(answer.statusCode ?? 502, withoutHopByHop(answer.headers));
        answer.pipe(response);
      });
      upstream.on('error', (failure) => {
        recordOutcome('failed', account?.id ?? null, null);
        if (!response.headersSent) {
          response.writeHead(502, { 'content-type': 'text/plain' });
        }

        response.end(`Could not reach ${tunnel.host}: ${failure.message}\n`);
      });
      response.on('close', () => upstream.destroy());
      if (push) {
        upstream.write(push.buffered);
      }

      incoming.pipe(upstream);
    } catch (failure) {
      stop(502, 'failed', null, `The server could not complete the request: ${(failure as Error).message}\n`);
    }
  }

  /** The start of a push, read and checked against the branch prefix, when there is a prefix and this is a push. Nothing for any other request. */
  private async readPush(incoming: IncomingMessage, method: string, path: string): Promise<{ buffered: Buffer; refusal: string | null } | null> {
    const prefix = this.policy.pushBranchPrefix;
    if (!prefix || method !== 'POST' || !path.endsWith('/git-receive-pack')) {
      return null;
    }

    const { buffered, refs } = await readPushCommands(incoming);

    return { buffered, refusal: incoming.headers['content-encoding'] ? 'A push cannot be checked when it is compressed.' : pushRefusal(refs, prefix) };
  }

  /** Why a request with this account may not go yet, if so: too many of them, or this chat was not allowed to use it. */
  private heldBack(
    tunnel: TunnelRequest,
    account: { id: string; label: string; host: string; isAutoApproved: boolean }
  ): { status: number; outcome: GitUse['outcome']; message: string } | null {
    if (this.isOverLimit(tunnel.ownerId)) {
      return { status: 429, outcome: 'rate-limited', message: 'Too many requests with your git account. Wait a minute.\n' };
    }

    // The core's own commands for the person need no chat's yes: the person asked for them.
    const isAsked = tunnel.chatId !== null && this.policy.requireApproval && !account.isAutoApproved;
    if (isAsked && !this.options.approvals.isAllowed(tunnel.chatId ?? undefined, account.id)) {
      return {
        status: 403,
        outcome: 'needs-approval',
        message: `This chat may not use your ${account.label} account for ${account.host} yet. Ask the user with the credential_access tool, then try again.\n`
      };
    }

    return null;
  }

  /** The request to the real host. Tests point `upstream` at a server of their own. */
  private upstreamRequest(tunnel: TunnelRequest, request: { method: string; path: string; headers: Record<string, string | string[] | undefined> }) {
    const host = this.options.upstream?.host ?? tunnel.host;

    return httpsRequest({
      host,
      port: this.options.upstream?.port ?? tunnel.port,
      servername: isIP(host) ? '' : host,
      ...request,
      ca: this.options.upstream?.ca,
      agent: false
    });
  }

  close(): void {
    this.server.close();
  }
}

/** Whether a request changes something on the host: a push, or any API call that is not a read. */
function isWrite(method: string, path: string): boolean {
  return path.endsWith('/git-receive-pack') || (method !== 'GET' && method !== 'HEAD' && !path.endsWith('/git-upload-pack'));
}

const withoutHopByHop = (headers: IncomingMessage['headers']) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !['connection', 'keep-alive', 'transfer-encoding'].includes(name)));
