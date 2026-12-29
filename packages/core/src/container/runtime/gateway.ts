// Every request that needs a secret goes to the gateway: the address says which secret and which target, and the container's own
// credential says whose.
import { getCurrentThreadId } from '../../agent/providers/thread-context';
import type { ProviderRequestContext } from '../../agent/providers/types';
import { CHAT_HEADER, CONTAINER_PATHS, gatewayUrl, type GatewayKind } from '../protocol';
import type { ControlSession } from './session';

/** What a client may have put a key in. The gateway drops these anyway; they are not sent at all. */
const CREDENTIAL_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key', 'cookie'];

export function createGatewayFetch(session: ControlSession, kind: GatewayKind, id: string, send: typeof fetch = fetch): typeof fetch {
  const gateway = session.url(`${CONTAINER_PATHS.gateway}/`).href;

  return async (input, init) => {
    const request = new Request(input, init);
    const url = request.url.startsWith(gateway) ? request.url : gatewayUrl(session.serverUrl, kind, id, request.url);
    const headers = new Headers(request.headers);
    CREDENTIAL_HEADERS.forEach((name) => headers.delete(name));
    headers.set('authorization', session.authorization);
    const chatId = getCurrentThreadId();
    if (chatId) {
      headers.set(CHAT_HEADER, chatId);
    }

    const response = await send(url, {
      method: request.method,
      headers,
      body: request.body ? await request.arrayBuffer() : undefined,
      // A redirect is given back: following it would send the credential elsewhere.
      redirect: 'manual',
      signal: request.signal
    });
    const refused = response.status === 409 ? await response.clone().text() : '';
    if (refused.includes('"replaced"')) {
      session.replaced();
    }

    return response;
  };
}

/** How a model provider's requests are sent from a container (`ProviderRegistryOptions.transport`). */
export function providerTransport(session: ControlSession) {
  return (providerId: string): Pick<ProviderRequestContext, 'fetch' | 'through'> => ({
    fetch: createGatewayFetch(session, 'provider', providerId),
    through: (target) => ({
      baseUrl: gatewayUrl(session.serverUrl, 'provider', providerId, target).replace(/\/+$/, ''),
      headers: { authorization: session.authorization }
    })
  });
}
