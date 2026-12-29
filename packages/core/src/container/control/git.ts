// The git address of the control plane (docs/container-contract.md): git's own requests for a host, passed on with the user's
// credential, under the same rules for hosts, pushes and approvals, and in the same audit, as the intercepting proxy of the old design.
import { request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { GitCredential, GitCredentials } from '../../git-credentials';
import type { GitApprovals } from '../../git-egress/approvals';
import { authorizationFor, DEFAULT_EGRESS_POLICY, type EgressPolicy, type GitUse } from '../../git-egress/egress';
import { pushRefusal, readPushCommands } from '../../git-egress/push-refs';
import { readPushCapabilities, refusedPushReport } from '../../git-egress/refusal-report';
import { CHAT_HEADER, CONTAINER_PATHS } from '../protocol';
import type { ContainerIdentity } from './leases';
import { checkTarget, type AddressPolicy } from './network';
import { ContainerRefusal } from './refusal';

const REQUESTS_PER_MINUTE = 1200;
const SERVICE = /^git-(upload|receive)-pack$/;
/** Git over HTTP and large files, and nothing else a host answers. */
const ALLOWED: readonly { method: string; path: RegExp }[] = [
  { method: 'GET', path: /\/info\/refs$/ },
  { method: 'POST', path: /\/git-upload-pack$/ },
  { method: 'POST', path: /\/git-receive-pack$/ },
  { method: 'POST', path: /\/info\/lfs\/objects\/batch$/ },
  { method: 'GET', path: /\/info\/lfs\/locks$/ },
  { method: 'POST', path: /\/info\/lfs\/locks(\/verify|\/[A-Za-z0-9_-]+\/unlock)?$/ }
];
const PASSED_HEADERS = ['accept', 'accept-encoding', 'content-type', 'content-length', 'content-encoding', 'git-protocol', 'user-agent'];

export interface GitAddressParts {
  credentials: Pick<GitCredentials, 'find' | 'use' | 'markNeedsSignIn' | 'recordUse'>;
  approvals: GitApprovals;
  policy?: EgressPolicy;
  addresses: AddressPolicy;
  /** The user's chats that are running in their container. */
  runningChats: (ownerId: string) => readonly string[];
  ownsChat: (ownerId: string, chatId: string) => Promise<boolean>;
  /** Where a host is reached. Tests point it at a server of their own. */
  upstreamOf?: (host: string) => URL;
}

/** The host, path and query a git address names. */
export function readGitPath(method: string, url: string): { host: string; path: string; query: string } {
  const match = new RegExp(`^${CONTAINER_PATHS.git}/([A-Za-z0-9.-]+(?::\\d{1,5})?)(/[^?#]*)(\\?[^#]*)?$`).exec(url);
  const [, host, path, query = ''] = match ?? [];
  // Dots and encoded characters would let a path mean another one on the host.
  if (!match || /(^|\/)\.\.?(\/|$)|%2e|%2f|%5c|\\|\/\//i.test(path)) {
    throw new ContainerRefusal('not_allowed', 'This is not a git address.');
  }

  const isAllowed = ALLOWED.some((entry) => entry.method === method && entry.path.test(path));
  const service = new URLSearchParams(query).get('service');
  if (!isAllowed || (path.endsWith('/info/refs') && !SERVICE.test(service ?? ''))) {
    throw new ContainerRefusal('not_allowed', 'Only git’s own requests are passed on.');
  }

  return { host: host.toLowerCase(), path, query };
}

/** One git request on its way through, and what the audit says of it. */
interface GitRequest {
  ownerId: string;
  method: string;
  host: string;
  path: string;
  query: string;
  namedChatId: string | null;
  credential: GitCredential | null;
  /** The running chat the credential is used for. */
  chatId: string | undefined;
}

const PASSED_BACK_NOT = ['connection', 'keep-alive', 'transfer-encoding', 'set-cookie', 'www-authenticate'];

class GitAddress {
  private readonly policy: EgressPolicy;
  private readonly upstreamOf: (host: string) => URL;
  private readonly recent = new Map<string, number[]>();

  constructor(private readonly parts: GitAddressParts) {
    this.policy = parts.policy ?? DEFAULT_EGRESS_POLICY;
    this.upstreamOf = parts.upstreamOf ?? ((host) => new URL(`https://${host}`));
  }

  async serve(incoming: IncomingMessage, response: ServerResponse, identity: ContainerIdentity): Promise<void> {
    const request = await this.read(incoming, identity.ownerId);
    const { credential, chatId, method, path } = request;
    if (credential && !chatId) {
      const message = `No running chat may use your ${credential.label} credential for ${credential.host} yet. Ask the user with the credential_access tool, then try again.`;

      return this.stop(incoming, response, request, { status: 403, outcome: 'needs-approval', message });
    }

    let buffered: Buffer | undefined;
    if (this.policy.pushBranchPrefix && method === 'POST' && path.endsWith('/git-receive-pack')) {
      if (incoming.headers['content-encoding']) {
        return this.stop(incoming, response, request, { status: 403, outcome: 'rejected', message: 'A push cannot be checked when it is compressed.' });
      }

      const push = await readPushCommands(incoming);
      buffered = push.buffered;
      // Before a large push git sends an empty request to see that it may: it changes nothing.
      const isProbe = buffered.equals(Buffer.from('0000'));
      const refusal = isProbe ? null : pushRefusal(push.refs, this.policy.pushBranchPrefix);
      if (refusal) {
        this.record(request, 'rejected', 200);

        return refusePush(incoming, response, refusedPushReport(push.refs, refusal, readPushCapabilities(buffered)));
      }
    }

    await this.forward(incoming, response, request, buffered);
  }

  /** What is asked, of which host and with whose credential, once the rules for hosts and rate allow it. */
  private async read(incoming: IncomingMessage, ownerId: string): Promise<GitRequest> {
    const method = incoming.method ?? 'GET';
    const { host, path, query } = readGitPath(method, incoming.url ?? '');
    const namedChatId = typeof incoming.headers[CHAT_HEADER] === 'string' ? (incoming.headers[CHAT_HEADER] as string) : null;
    if (this.policy.allowedHosts.length && !this.policy.allowedHosts.includes(host)) {
      throw new ContainerRefusal('not_allowed', `This server does not let containers use git with ${host}.`);
    }

    if (this.isOverLimit(ownerId)) {
      throw new ContainerRefusal('over_limit', 'Too many git requests. Wait a minute.');
    }

    const credential = this.policy.allowUserCredentials ? await this.parts.credentials.find(ownerId, host, path) : null;
    const chatId = credential ? await this.chatThatMay(ownerId, credential, namedChatId) : undefined;

    return { ownerId, method, host, path, query, namedChatId, credential, chatId };
  }

  private isOverLimit(ownerId: string): boolean {
    const now = Date.now();
    const times = (this.recent.get(ownerId) ?? []).filter((time) => now - time < 60_000);
    times.push(now);
    this.recent.set(ownerId, times);

    return times.length > REQUESTS_PER_MINUTE;
  }

  /** The running chat that may use the credential: the one the request names, if it may, else any of the user's. */
  private async chatThatMay(ownerId: string, credential: GitCredential, named: string | null): Promise<string | undefined> {
    const running = this.parts.runningChats(ownerId);
    for (const chatId of named && running.includes(named) ? [named, ...running] : running) {
      const isApproved = !this.policy.requireApproval || credential.isAutoApproved || this.parts.approvals.isAllowed(chatId, credential.id);
      if (isApproved && (await this.parts.ownsChat(ownerId, chatId))) {
        return chatId;
      }
    }

    return undefined;
  }

  private record({ ownerId, credential, chatId, namedChatId, host, method, path }: GitRequest, outcome: GitUse['outcome'], status: number | null): void {
    const credentialId = credential?.id ?? null;
    void this.parts.credentials.recordUse({ ownerId, credentialId, chatId: chatId ?? namedChatId ?? '', host, method, path, outcome, status });
  }

  private stop(
    incoming: IncomingMessage,
    response: ServerResponse,
    request: GitRequest,
    { status, outcome, message }: { status: number; outcome: GitUse['outcome']; message: string }
  ): void {
    this.record(request, outcome, status);
    response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(`${message}\n`);
    incoming.resume();
  }

  private async headersFor(incoming: IncomingMessage, { ownerId, credential, path }: GitRequest): Promise<OutgoingHttpHeaders> {
    const headers: OutgoingHttpHeaders = Object.fromEntries(
      PASSED_HEADERS.flatMap((name) => (incoming.headers[name] === undefined ? [] : [[name, incoming.headers[name]]]))
    );
    const secret = credential ? await this.parts.credentials.use(ownerId, credential.id) : null;
    if (credential && secret) {
      headers.authorization = authorizationFor(credential.kind, path, secret);
    }

    return headers;
  }

  private takeStatus(request: GitRequest, status: number | undefined): void {
    const { ownerId, credential } = request;
    if (credential && status === 401) {
      void this.parts.credentials.markNeedsSignIn(ownerId, credential.id);
      this.record(request, 'rejected', 401);
    } else {
      this.record(request, credential ? 'sent' : 'anonymous', status ?? null);
    }
  }

  private async forward(incoming: IncomingMessage, response: ServerResponse, request: GitRequest, buffered: Buffer | undefined): Promise<void> {
    const headers = await this.headersFor(incoming, request);
    const target = new URL(`${request.path}${request.query}`, this.upstreamOf(request.host));
    const lookup = await checkTarget(target, this.parts.addresses);
    await new Promise<void>((resolve) => {
      const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
      const upstream = send(target, { method: request.method, headers, lookup, agent: false }, (answer) => {
        this.takeStatus(request, answer.statusCode);
        const passed = Object.entries(answer.headers).filter(([name]) => !PASSED_BACK_NOT.includes(name));
        response.writeHead(answer.statusCode ?? 502, Object.fromEntries(passed));
        answer.pipe(response);
      });
      upstream.on('error', (error) => {
        this.record(request, 'failed', null);
        if (!response.headersSent) {
          response.writeHead(502, { 'content-type': 'text/plain' });
        }

        response.end(`Could not reach ${request.host}: ${error.message}\n`);
      });
      response.on('close', () => {
        upstream.destroy();
        resolve();
      });
      if (buffered) {
        upstream.write(buffered);
      }

      incoming.pipe(upstream);
    });
  }
}

/** Read to the end first: git does not look at an answer while it is still sending. */
async function refusePush(incoming: IncomingMessage, response: ServerResponse, report: Buffer): Promise<void> {
  incoming.resume();
  await new Promise<void>((resolve) => (incoming.readableEnded ? resolve() : incoming.once('end', resolve)));
  response.writeHead(200, { 'content-type': 'application/x-git-receive-pack-result', 'cache-control': 'no-cache' });
  response.end(report);
}

export function createGitAddress(parts: GitAddressParts) {
  const address = new GitAddress(parts);

  return (incoming: IncomingMessage, response: ServerResponse, identity: ContainerIdentity) => address.serve(incoming, response, identity);
}
