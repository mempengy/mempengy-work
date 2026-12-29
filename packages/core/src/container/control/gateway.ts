// The gateway (docs/container-contract.md): a container's request to a service that needs a secret. The address says which secret and
// which target; the secret is added here, only for an origin it was saved for, and nothing of it comes back.
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { CHAT_HEADER, CONTAINER_PATHS, type GatewayKind } from '../protocol';
import type { ContainerIdentity } from './leases';
import { askForUsage, isGeneration, parseBody, requestedModel } from './model-request';
import type { AddressPolicy } from './network';
import { openOutbound } from './outbound';
import { Redactor } from './redact';
import { ContainerRefusal } from './refusal';
import { HOP_BY_HOP, relayAnswer, without } from './relay';
import { createUsageMeter, type TokenCounts } from './usage-meter';

export interface GatewayRequest {
  identity: ContainerIdentity;
  kind: GatewayKind;
  id: string;
  target: URL;
  /** The chat the request says it is for: a guide for usage and lent keys, never a proof. */
  chatId: string | null;
}

/** What a request says, for a secret that depends on it. */
export interface AskedRequest {
  method: string;
  target: URL;
  body: Record<string, unknown> | undefined;
}

/** A secret as one request may use it. */
export interface GatewaySecret {
  /** The origins it was saved for. */
  origins: readonly string[];
  /** Puts it on the request, whose own credentials are gone. */
  apply(headers: OutgoingHttpHeaders): void;
  /** Where the answer's tokens are recorded, for a model. */
  record?: (counts: TokenCounts, model: string) => void | Promise<void>;
  /** After the service answered 401: the secret renewed, or nothing when it cannot be. Given the headers of that answer. */
  renew?: (refusal: IncomingHttpHeaders) => Promise<GatewaySecret | undefined>;
  /**
   * For a secret whose use depends on what is asked: refuses the request or returns the secret for it. The request is then sent as it
   * was read here, so that the service reads in it what was checked.
   */
  admit?: (request: AskedRequest) => Promise<GatewaySecret>;
  /** When set, the only headers of the request that are passed on. */
  passedHeaders?: ReadonlySet<string>;
  /** The name a call is recorded under, when it is not the one the request gives. */
  modelName?: string;
  /** For a service whose errors are the operator's business: only the status is passed on. */
  isErrorHidden?: boolean;
}

/** Finds the secret for a request, having checked that the user may use it now. Throws `ContainerRefusal` when not. */
export type SecretSource = (request: GatewayRequest) => Promise<GatewaySecret | undefined>;

const KINDS: readonly string[] = ['provider', 'connector', 'feature', 'git-account'] satisfies GatewayKind[];
/** `TRACE` would echo the secret, and `CONNECT` is a tunnel. */
const METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
/** Headers that carry credentials or say whose account pays, whoever set them, and those that belong to the connection to us. */
const DROPPED_FROM_REQUEST: ReadonlySet<string> = new Set([
  ...HOP_BY_HOP,
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
  'x-subscription-token',
  'private-token',
  'openai-organization',
  'openai-project',
  'chatgpt-account-id',
  'host',
  'expect',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-original-url',
  'x-rewrite-url',
  'x-http-method-override',
  'x-method-override',
  CHAT_HEADER
]);
/** Headers a secret sets whose values are no secret. */
const OPEN_HEADERS: ReadonlySet<string> = new Set([
  'accept',
  'accept-language',
  'content-type',
  'user-agent',
  'referer',
  'http-referer',
  'x-title',
  'anthropic-version',
  'anthropic-beta',
  'openai-beta',
  'mcp-protocol-version'
]);
/** A JSON request up to this size is read whole: for the model it names, and to be sent again after a new sign-in. */
export const MAX_BUFFERED_BYTES = 32 * 1024 * 1024;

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

const hasBody = (headers: IncomingHttpHeaders) => Number(headers['content-length'] ?? 0) > 0 || !!headers['transfer-encoding'];

/** Reads a request up to `limit`. What is not read stays in the request, paused. */
function readUpTo(incoming: IncomingMessage, limit: number): Promise<{ read: Buffer; isWhole: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (isWhole: boolean) => {
      incoming.off('data', take);
      incoming.off('end', end);
      incoming.off('error', reject);
      incoming.off('aborted', abort);
      resolve({ read: Buffer.concat(chunks), isWhole });
    };

    const take = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > limit) {
        incoming.pause();
        finish(false);
      }
    };
    const end = () => finish(true);
    const abort = () => reject(new ContainerRefusal('unavailable', 'The request was cut off.'));
    incoming.on('data', take);
    incoming.on('end', end);
    incoming.on('error', reject);
    incoming.on('aborted', abort);
  });
}

interface Body {
  read: Buffer;
  isWhole: boolean;
}

interface Sending {
  incoming: IncomingMessage;
  response: ServerResponse;
  kind: GatewayKind;
  target: URL;
  body: Body;
}

export interface GatewayParts {
  secretOf: SecretSource;
  addresses: AddressPolicy;
  /** How long a service may take to begin its answer. */
  headerTimeoutMs?: number;
  maxBufferedBytes?: number;
}

/** Sends the request with `secret` on it. Also returns what was put on, which the answer must not hold. */
async function send(parts: GatewayParts, { incoming, response, kind, target, body }: Sending, secret: GatewaySecret) {
  let headers = without(incoming.headers, DROPPED_FROM_REQUEST);
  if (secret.passedHeaders) {
    headers = Object.fromEntries(Object.entries(headers).filter(([name]) => secret.passedHeaders!.has(name)));
  }

  const own = { ...headers };
  secret.apply(headers);
  const applied = Object.entries(headers)
    .filter(([name, value]) => own[name] !== value && !OPEN_HEADERS.has(name))
    .map(([, value]) => String(value));
  // The answer is read, so it is asked for as it is.
  headers['accept-encoding'] = 'identity';
  if (body.isWhole && (body.read.length || hasBody(incoming.headers))) {
    headers['content-length'] = body.read.length;
  }

  const address = new URL(target);
  if (kind === 'provider' && address.searchParams.has('key')) {
    // Google takes a key in the address too.
    address.searchParams.delete('key');
  }

  const { addresses, headerTimeoutMs } = parts;
  const { upstream, answer, keepWaiting } = await openOutbound({ target: address, method: incoming.method!, headers, addresses, headerTimeoutMs });
  const stop = () => upstream.destroy();
  response.once('close', stop);
  if (response.destroyed) {
    stop();
  } else if (body.isWhole) {
    upstream.end(body.read);
  } else {
    if (body.read.length) {
      upstream.write(body.read);
    }

    incoming.once('aborted', stop);
    incoming.on('data', keepWaiting);
    incoming.pipe(upstream);
  }

  return { answer: await answer, applied, stop };
}

export function createGateway(parts: GatewayParts) {
  const { secretOf, maxBufferedBytes = MAX_BUFFERED_BYTES } = parts;

  return async (incoming: IncomingMessage, response: ServerResponse, identity: ContainerIdentity): Promise<void> => {
    const { kind, id, target } = readGatewayPath(incoming.url ?? '');
    const method = incoming.method ?? 'GET';
    if (!METHODS.has(method)) {
      throw new ContainerRefusal('not_allowed', 'This kind of request is not passed on.');
    }

    const chatHeader = incoming.headers[CHAT_HEADER];
    const chatId = typeof chatHeader === 'string' && chatHeader.length <= 200 ? chatHeader : null;
    const checked = (found: GatewaySecret | undefined) => {
      if (!found || !found.origins.includes(target.origin)) {
        throw new ContainerRefusal('not_allowed', 'No secret of yours may be sent to that address.');
      }

      return found;
    };
    let secret = checked(await secretOf({ identity, kind, id, target, chatId }));

    const isRead = !!secret.record || !!secret.admit || /[/+]json\b/.test(incoming.headers['content-type'] ?? '');
    const body = isRead ? await readUpTo(incoming, maxBufferedBytes) : { read: Buffer.alloc(0), isWhole: !hasBody(incoming.headers) };
    const parsed = body.isWhole ? parseBody(body.read) : undefined;
    if ((secret.record || secret.admit) && incoming.headers['content-encoding']) {
      throw new ContainerRefusal('not_allowed', 'A request to a model is sent as it is, not compressed.');
    }

    if (secret.admit) {
      if (!body.isWhole) {
        throw new ContainerRefusal('over_limit', 'The request is too large.');
      }

      const { record } = secret;
      secret = { ...checked(await secret.admit({ method, target, body: parsed })), record };
      body.read = parsed ? Buffer.from(JSON.stringify(parsed)) : body.read;
    }

    if (secret.record) {
      body.read = askForUsage(target, parsed) ?? body.read;
    }

    const sending: Sending = { incoming, response, kind, target, body };
    try {
      let sent = await send(parts, sending, secret);
      let applied = sent.applied;
      // Renewed once, and sent again only when the whole request is at hand.
      const renewed = sent.answer.statusCode === 401 ? await secret.renew?.(sent.answer.headers) : undefined;
      if (renewed && body.isWhole) {
        response.off('close', sent.stop);
        sent.answer.destroy();
        secret = checked(renewed);
        sent = await send(parts, sending, secret);
        applied = [...applied, ...sent.applied];
      }

      const { answer } = sent;
      const isMetered = !!secret.record && (answer.statusCode ?? 500) < 300;
      const meter = isMetered ? createUsageMeter(answer.headers['content-type']) : undefined;
      await relayAnswer(answer, response, {
        redactor: new Redactor(applied),
        tap: meter && ((chunk) => meter.take(chunk)),
        isRefusalRewritten: true,
        isErrorHidden: secret.isErrorHidden,
        host: target.host
      });
      if (meter) {
        // Also when the answer was cut off: what was used until then was used.
        const { model, ...counts } = meter.finish();
        if (counts.reported || isGeneration(method, target)) {
          await secret.record!(counts, secret.modelName ?? requestedModel(target, parsed) ?? model ?? 'unknown');
        }
      }
    } catch (error) {
      // A container that went away is told nothing.
      if (!response.destroyed) {
        throw error;
      }
    } finally {
      incoming.resume();
    }
  };
}
