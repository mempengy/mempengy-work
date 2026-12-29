// The one way the control plane connects out for a user: to an address that was checked, with a limit on how long the answer may take
// to begin. An answer that has begun may go on for as long as it goes on. Redirects are never followed for a secret.
import { request as httpRequest, type ClientRequest, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { checkedFetch } from './checked-fetch';
import { checkTarget, type AddressPolicy } from './network';
import { ContainerRefusal } from './refusal';

/** A model that thinks before an answer that is not streamed can take this long. */
export const HEADER_TIMEOUT_MS = 10 * 60_000;
/** How long a sign-in's own requests may take. */
const FETCH_TIMEOUT_MS = 15_000;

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

/**
 * `fetch` for the requests a sign-in makes: under the same address rules, given up after a while, and never following a redirect of a
 * request that carries something, which may be a refresh token or a client secret.
 */
export function createSignInFetch(addresses: AddressPolicy, timeoutMs = FETCH_TIMEOUT_MS): typeof fetch {
  const send = checkedFetch(addresses);

  return (input, init) => {
    const request = new Request(input, init);
    const limit = AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]);

    return send(new Request(request, { signal: limit, redirect: request.body ? 'manual' : request.redirect }));
  };
}
