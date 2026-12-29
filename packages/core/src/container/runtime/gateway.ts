// Every request that needs a secret goes to the gateway: the address says which secret and which target, and the container's own
// credential says whose.
import { getCurrentThreadId } from '../../agent/providers/thread-context';
import type { ProviderRequestContext } from '../../agent/providers/types';
import { lentProviderOf } from '@mempengy/shared/model-lend';
import { CHAT_HEADER, CONTAINER_PATHS, gatewayUrl, LENT_KEY_HEADER, type GatewayKind } from '../protocol';
import type { ControlSession } from './session';

/** What a client may have put a key in. The gateway drops these anyway; they are not sent at all. */
const CREDENTIAL_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key', 'cookie'];

/** What a request says of the chat it is made for: which it is, and the encrypted key where a Desktop lent one for this provider. */
function chatHeaders({ lends }: ControlSession, kind: GatewayKind, id: string): Record<string, string> {
  const chatId = getCurrentThreadId();
  const lend = chatId && kind === 'provider' && lentProviderOf(`${id}:`) ? lends.lendOf(chatId) : undefined;

  return { ...(chatId ? { [CHAT_HEADER]: chatId } : {}), ...(lend?.token ? { [LENT_KEY_HEADER]: lend.token } : {}) };
}

export function createGatewayFetch(session: ControlSession, kind: GatewayKind, id: string, send: typeof fetch = fetch): typeof fetch {
  const gateway = session.url(`${CONTAINER_PATHS.gateway}/`).href;

  return async (input, init) => {
    const request = new Request(input, init);
    const url = request.url.startsWith(gateway) ? request.url : gatewayUrl(session.serverUrl, kind, id, request.url);
    const headers = new Headers(request.headers);
    CREDENTIAL_HEADERS.forEach((name) => headers.delete(name));
    headers.set('authorization', session.authorization);
    Object.entries(chatHeaders(session, kind, id)).forEach(([name, value]) => headers.set(name, value));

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
      headers: { authorization: session.authorization },
      requestHeaders: () => chatHeaders(session, 'provider', providerId)
    })
  });
}
