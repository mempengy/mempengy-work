// Whether a connector's server wants a browser sign-in, asked without connecting to it: the control plane holds no connector open.
import { discoverOAuthServerInfo } from '@modelcontextprotocol/client';

const TIMEOUT_MS = 10_000;

export async function needsSignIn(url: string, fetchFn: typeof fetch): Promise<boolean> {
  const bounded: typeof fetch = (input, init) => fetchFn(input, { signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
  try {
    const answer = await bounded(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    await answer.body?.cancel();
    if (answer.status !== 401 && answer.status !== 403) {
      return false;
    }

    const found = await discoverOAuthServerInfo(url, { fetchFn: bounded });
    const metadata = found.authorizationServerMetadata as { registration_endpoint?: string; client_id_metadata_document_supported?: boolean } | undefined;

    return !!(metadata?.registration_endpoint || metadata?.client_id_metadata_document_supported);
  } catch {
    return false;
  }
}
