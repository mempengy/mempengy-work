// The gateway (docs/container-contract.md): a container's request to a service that needs a secret. The address says which secret and
// which target; the secret is added here, only for an origin it was saved for.
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { CHAT_HEADER, CONTAINER_PATHS, type GatewayKind } from '../protocol';
import type { ContainerIdentity } from './leases';
import { checkTarget, type AddressPolicy } from './network';
import { ContainerRefusal } from './refusal';
import { createUsageMeter, type TokenCounts } from './usage-meter';

export interface GatewayRequest {
  identity: ContainerIdentity;
  kind: GatewayKind;
  id: string;
  target: URL;
  /** The chat the request says it is for: a guide for usage and lent keys, never a proof. */
  chatId: string | null;
}

/** A secret as one request may use it. */
export interface GatewaySecret {
  /** The origins it was saved for. */
  origins: readonly string[];
  /** Puts it on the request, whose own credentials are gone. */
  apply(headers: OutgoingHttpHeaders): void;
  /** Where the answer's tokens are recorded, for a model. */
  record?: (counts: TokenCounts, model: string) => void | Promise<void>;
}

/** Finds the secret for a request, having checked that the user may use it now. Throws `ContainerRefusal` when not. */
export type SecretSource = (request: GatewayRequest) => Promise<GatewaySecret | undefined>;

const KINDS: readonly string[] = ['provider', 'connector', 'feature', 'git-account'] satisfies GatewayKind[];

const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
/** Headers that carry credentials, whoever set them, and those that belong to the connection to us. */
const DROPPED_FROM_REQUEST = new Set([
  ...HOP_BY_HOP,
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
  'x-subscription-token',
  'private-token',
  'host',
  'expect',
  'forwarded',
  'x-forwarded-for',
  CHAT_HEADER
]);
const DROPPED_FROM_ANSWER = new Set([...HOP_BY_HOP, 'set-cookie', 'set-cookie2']);
/** How much of a request is read to find the model it asks for. */
const MODEL_PEEK = 64 * 1024;

const without = (headers: IncomingHttpHeaders, dropped: ReadonlySet<string>): OutgoingHttpHeaders => {
  // Headers that `connection` names belong to that connection only.
  const named = new Set(
    String(headers.connection ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
  );

  return Object.fromEntries(Object.entries(headers).filter(([name]) => !dropped.has(name) && !named.has(name)));
};

/** The secret and target that a gateway address names. */
export function readGatewayPath(url: string): { kind: GatewayKind; id: string; target: URL } {
  const match = new RegExp(`^${CONTAINER_PATHS.gateway}/([a-z-]+)/([^/?#]+)/(https?)/([^/?#]+)([/?][^#]*)?$`).exec(url);
  if (!match || !KINDS.includes(match[1])) {
    throw new ContainerRefusal('not_allowed', 'This is not a gateway address.');
  }

  const [, kind, encodedId, scheme, host, rest] = match;
  let id: string;
  let target: URL;
  try {
    id = decodeURIComponent(encodedId);
    target = new URL(`${scheme}://${host}${rest ?? '/'}`);
  } catch {
    throw new ContainerRefusal('not_allowed', 'This is not a gateway address.');
  }

  // A host that reads as something else (a user name, a backslash) is not the host that was written.
  if (target.username || target.password || !/^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+)(:\d{1,5})?$/.test(host)) {
    throw new ContainerRefusal('not_allowed', 'The address of the target cannot be used.');
  }

  return { kind: kind as GatewayKind, id, target };
}

/** The model a request asks for: in its path (Google) or its body. */
function modelOf(target: URL, peeked: string): string {
  const inPath = /\/models\/([^/:]+)/.exec(target.pathname);

  return inPath ? decodeURIComponent(inPath[1]) : (/"model"\s*:\s*"([^"\\]{1,200})"/.exec(peeked)?.[1] ?? '');
}

export interface GatewayParts {
  secretOf: SecretSource;
  addresses: AddressPolicy;
}

export function createGateway({ secretOf, addresses }: GatewayParts) {
  return async (incoming: IncomingMessage, response: ServerResponse, identity: ContainerIdentity): Promise<void> => {
    const { kind, id, target } = readGatewayPath(incoming.url ?? '');
    const chatHeader = incoming.headers[CHAT_HEADER];
    const chatId = typeof chatHeader === 'string' && chatHeader.length <= 200 ? chatHeader : null;
    const secret = await secretOf({ identity, kind, id, target, chatId });
    if (!secret || !secret.origins.includes(target.origin)) {
      throw new ContainerRefusal('not_allowed', 'No secret of yours may be sent to that address.');
    }

    const lookup = await checkTarget(target, addresses);
    const headers = without(incoming.headers, DROPPED_FROM_REQUEST);
    if (secret.record) {
      // The answer is read for what it used, so it is asked for as it is.
      headers['accept-encoding'] = 'identity';
    }

    secret.apply(headers);
    await forward({ incoming, response, target, headers, lookup, record: secret.record });
  };
}

interface Forwarded {
  incoming: IncomingMessage;
  response: ServerResponse;
  target: URL;
  headers: OutgoingHttpHeaders;
  lookup: Awaited<ReturnType<typeof checkTarget>>;
  record?: GatewaySecret['record'];
}

/** Streams the request on and the answer back. A connection closed on one side closes the other. A redirect is given back, not followed. */
function forward({ incoming, response, target, headers, lookup, record }: Forwarded): Promise<void> {
  return new Promise((resolve) => {
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const meter = record ? createUsageMeter() : undefined;
    let peeked = '';
    let isCounted = false;
    const count = () => {
      if (record && meter && !isCounted) {
        isCounted = true;
        const counts = meter.finish();
        void Promise.resolve(record(counts, modelOf(target, peeked))).catch((error: unknown) => console.warn('[gateway] Could not record usage:', error));
      }
    };

    const upstream = send(target, { method: incoming.method, headers, lookup, agent: false }, (answer) => {
      response.writeHead(answer.statusCode ?? 502, without(answer.headers, DROPPED_FROM_ANSWER));
      response.flushHeaders();
      const isMetered = meter && (answer.statusCode ?? 500) < 300;
      if (isMetered) {
        answer.on('data', (chunk: Buffer) => meter.take(chunk));
      }

      answer.on('close', () => {
        // Also when it was cut off: what was used until then was used.
        if (isMetered) {
          count();
        }

        if (!answer.complete) {
          response.destroy();
        }
      });
      answer.pipe(response);
    });
    upstream.on('error', (error) => {
      if (!response.headersSent && !response.destroyed) {
        response.writeHead(502, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ code: 'unavailable', message: `Could not reach ${target.host}: ${error.message}` }));
      } else {
        response.destroy();
      }
    });
    response.on('close', () => {
      upstream.destroy();
      resolve();
    });
    incoming.on('data', (chunk: Buffer) => {
      if (record && peeked.length < MODEL_PEEK) {
        peeked += chunk.toString('utf8');
      }
    });
    incoming.on('aborted', () => upstream.destroy());
    incoming.pipe(upstream);
  });
}
