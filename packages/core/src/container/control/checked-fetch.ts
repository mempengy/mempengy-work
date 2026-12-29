// `fetch` for what the control plane itself asks of an address a person gave: a provider of their own, a connector, a git server. An
// internal address is refused, and the connection goes to the address that was checked, as at the gateway.
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { checkTarget, type AddressPolicy } from './network';

const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const BODILESS = new Set([101, 204, 205, 304]);

async function send(request: Request, body: Buffer | undefined, policy: AddressPolicy): Promise<IncomingMessage> {
  const target = new URL(request.url);
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    throw new TypeError('Only web addresses can be asked.');
  }

  const lookup = await checkTarget(target, policy);
  const headers = { ...Object.fromEntries(request.headers), 'accept-encoding': 'identity', ...(body ? { 'content-length': String(body.length) } : {}) };

  return new Promise((resolve, reject) => {
    const open = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const outgoing = open(target, { method: request.method, headers, lookup, agent: false, signal: request.signal }, resolve);
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

/** Where a redirect leads, as the request to make next. Credentials do not follow it to another origin. */
function redirected(request: Request, status: number, location: string, body: Buffer | undefined): { request: Request; body: Buffer | undefined } {
  const next = new URL(location, request.url);
  const headers = new Headers(request.headers);
  if (next.origin !== new URL(request.url).origin) {
    headers.delete('authorization');
    headers.delete('cookie');
    headers.delete('private-token');
    headers.delete('x-api-key');
  }

  const isGet = status === 303 || ((status === 301 || status === 302) && request.method === 'POST');
  const method = isGet ? 'GET' : request.method;

  return { request: new Request(next, { method, headers, signal: request.signal, redirect: request.redirect }), body: isGet ? undefined : body };
}

export function checkedFetch(policy: AddressPolicy): typeof fetch {
  return async (input, init) => {
    let request = new Request(input, init);
    let body: Buffer | undefined = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    for (let hop = 0; ; hop++) {
      const answer = await send(request, body, policy);
      const status = answer.statusCode ?? 502;
      const location = answer.headers.location;
      if (REDIRECTS.has(status) && location && request.redirect !== 'manual') {
        answer.resume();
        if (request.redirect === 'error' || hop >= MAX_REDIRECTS) {
          throw new TypeError('The address redirects and was not followed.');
        }

        ({ request, body } = redirected(request, status, location, body));
        continue;
      }

      const headers = Object.entries(answer.headers).flatMap(([name, value]) =>
        (Array.isArray(value) ? value : [value ?? '']).map((each): [string, string] => [name, each])
      );
      const isBodiless = BODILESS.has(status) || request.method === 'HEAD';
      if (isBodiless) {
        answer.resume();
      }

      return new Response(isBodiless ? null : (Readable.toWeb(answer) as ReadableStream<Uint8Array>), { status, headers });
    }
  };
}
