// The one way the control plane connects out for a user: to an address that was checked, with a limit on how long the answer may take
// to begin. An answer that has begun may go on for as long as it goes on. Redirects are never followed for a secret.
import { request as httpRequest, type ClientRequest, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { checkTarget, type AddressPolicy } from './network';
import { ContainerRefusal } from './refusal';

/** A model that thinks before an answer that is not streamed can take this long. */
export const HEADER_TIMEOUT_MS = 10 * 60_000;
/** How long a sign-in's own requests may take. */
const FETCH_TIMEOUT_MS = 15_000;
const MAX_FETCH_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;

export interface OutboundRequest {
  target: URL;
  method: string;
  headers: OutgoingHttpHeaders;
  addresses: AddressPolicy;
  headerTimeoutMs?: number;
}

export interface Outbound {
  /** To write the body to. */
  upstream: ClientRequest;
  /** The answer, when its headers arrive. Rejects with a sentence that is safe to pass on. */
  answer: Promise<IncomingMessage>;
  /** The body is still being sent: the limit on the answer starts anew. */
  keepWaiting: () => void;
}

export async function openOutbound({ target, method, headers, addresses, headerTimeoutMs = HEADER_TIMEOUT_MS }: OutboundRequest): Promise<Outbound> {
  const lookup = await checkTarget(target, addresses);
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const upstream = send(target, { method, headers, lookup, agent: false });
  let timer: NodeJS.Timeout | undefined;
  let isLate = false;
  let hasAnswered = false;
  const keepWaiting = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      isLate = true;
      upstream.destroy(new Error('timeout'));
    }, headerTimeoutMs);
  };
  keepWaiting();

  const answer = new Promise<IncomingMessage>((resolve, reject) => {
    upstream.once('response', (received) => {
      hasAnswered = true;
      clearTimeout(timer);
      resolve(received);
    });
    // Kept on: a later error must not end the process.
    upstream.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      // Only the code: a message may quote the address, and an address may hold a key.
      const reason = isLate
        ? `${target.host} did not answer within ${Math.round(headerTimeoutMs / 1000)} seconds.`
        : `Could not reach ${target.host}${error.code ? ` (${error.code})` : ''}.`;
      reject(new ContainerRefusal('unavailable', reason));
    });
    upstream.once('close', () => {
      clearTimeout(timer);
      reject(new ContainerRefusal('unavailable', `The request to ${target.host} was closed.`));
    });
  });
  // The caller may stop listening when its own client goes away.
  answer.catch(() => undefined);

  return { upstream, answer, keepWaiting: () => (hasAnswered ? undefined : keepWaiting()) };
}

async function readAll(incoming: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += (chunk as Buffer).length;
    if (size > MAX_FETCH_BYTES) {
      throw new ContainerRefusal('over_limit', 'The answer is too large.');
    }

    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks);
}

/**
 * A `fetch` under the same address rules, for the requests a sign-in makes: where they go can be named by a server a person entered.
 * Small answers only. A redirect of a read is followed, each step checked; a redirect of a request that carries something is not.
 */
export function createGuardedFetch(addresses: AddressPolicy, timeoutMs = FETCH_TIMEOUT_MS): typeof fetch {
  const send = async (request: Request, body: Buffer | undefined, redirects: number): Promise<Response> => {
    const target = new URL(request.url);
    const headers = Object.fromEntries(request.headers);
    const { upstream, answer } = await openOutbound({ target, method: request.method, headers, addresses, headerTimeoutMs: timeoutMs });
    const stop = () => upstream.destroy();
    request.signal.addEventListener('abort', stop, { once: true });
    const limit = setTimeout(stop, timeoutMs);
    try {
      upstream.end(body);
      const received = await answer;
      const status = received.statusCode ?? 502;
      const location = received.headers.location;
      if (location && status >= 300 && status < 400 && ['GET', 'HEAD'].includes(request.method) && redirects < MAX_REDIRECTS) {
        received.resume();
        const next = new Request(new URL(location, target), { method: request.method, headers: { accept: request.headers.get('accept') ?? '*/*' } });

        return send(next, undefined, redirects + 1);
      }

      const bytes = await readAll(received);
      const answered = new Headers();
      for (const [name, value] of Object.entries(received.headers)) {
        for (const each of [value ?? []].flat()) {
          answered.append(name, each);
        }
      }

      return new Response([101, 204, 205, 304].includes(status) ? null : new Uint8Array(bytes), { status, headers: answered });
    } finally {
      clearTimeout(limit);
      request.signal.removeEventListener('abort', stop);
    }
  };

  return async (input, init) => {
    const request = new Request(input, init);
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    if (body) {
      request.headers.set('content-length', String(body.length));
    }

    return send(request, body, 0);
  };
}
