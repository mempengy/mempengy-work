// A control plane with one user's custom provider at a stand-in vendor, and a container that asks through the gateway.
import { request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { mutateUserSettings, openSettingsFromRows } from '@mempengy/core/container/control/user-settings';
import type { ControlPlaneParts } from '@mempengy/core/container/control/control-plane';
import { gatewayUrl } from '@mempengy/core/container/protocol';
import { runAsOwner } from '@mempengy/core/ownership';
import { joinContainer, listen, startControlPlane, testCipher } from './control-plane';

export const VENDOR_KEY = 'sk-vendor-0123456789abcdefghijklmnop';

type Handler = (incoming: IncomingMessage, response: ServerResponse) => void;

export async function startVendorPlane(database: string, handle: Handler, overrides: Partial<ControlPlaneParts> = {}) {
  const vendor = await listen(handle);
  const plane = await startControlPlane(database, overrides);
  await mutateUserSettings(
    { documents: plane.documents, ownerId: 'alice', cipher: testCipher },
    (settings) => void settings.addCustomProvider('mine', `${vendor.url}/v1`, VENDOR_KEY)
  );
  const [provider] = openSettingsFromRows(await plane.documents.rows('alice'), testCipher).customProviders;
  const alice = await joinContainer(plane, 'alice');
  const through = (path: string) => new URL(gatewayUrl(plane.url, 'provider', provider.id, `${vendor.url}${path}`)).pathname;

  /** A request whose answer is read by hand, for tests of pacing and closing. */
  const open = (path: string, { method = 'GET', headers = {} as OutgoingHttpHeaders, body = '' as string | Buffer } = {}) => {
    const request = httpRequest(`${plane.url}${through(path)}`, { method, headers: { ...alice.headers, ...headers }, agent: false });
    const answer = new Promise<IncomingMessage>((resolve, reject) => {
      request.once('response', resolve);
      request.on('error', reject);
    });
    answer.catch(() => undefined);
    request.end(body);

    return { request, answer };
  };

  /** What was recorded of the user's calls, once `count` rows are there. */
  const usageRows = async (count = 1) => {
    for (let tries = 0; ; tries++) {
      const rows = await runAsOwner('alice', () => plane.appDb.selectFrom('token_usage').selectAll().execute());
      if (rows.length >= count || tries > 300) {
        return rows.map((row) => ({
          provider: row.provider,
          model: row.model,
          input: Number(row.input),
          output: Number(row.output),
          cacheRead: Number(row.cache_read),
          cacheWrite: Number(row.cache_write),
          reported: !!Number(row.reported)
        }));
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  return { plane, alice, vendor, providerId: provider.id, through, open, usageRows };
}

/** Resolves when `test` holds, and rejects after two seconds. */
export async function until(test: () => boolean, what = 'the condition'): Promise<void> {
  for (let tries = 0; !test(); tries++) {
    if (tries > 200) {
      throw new Error(`Waited in vain for ${what}.`);
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
