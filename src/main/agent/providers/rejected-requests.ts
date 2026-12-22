import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** How many rejected requests are kept; older ones are deleted. */
export const KEEP_REJECTED = 5;

/**
 * Fetch wrapper that saves what was sent whenever a provider answers 400, since the error alone ("malformed JSON") does not say
 * what was wrong with it. Each rejection is two files: `<time>.request.json`, the body as sent, and `<time>.response.json`, the
 * answer. Headers and the URL's query are left out, as they can carry API keys. The body holds the conversation.
 */
export function createRejectedRequestFetch(dir: string, baseFetch: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const res = await baseFetch(input, init);
    if (res.status === 400 && typeof init?.body === 'string') {
      try {
        await save(dir, String(input instanceof Request ? input.url : input), init.body, res.clone());
      } catch {
        /* diagnostics must never break a model request */
      }
    }

    return res;
  };
}

async function save(dir: string, url: string, body: string, res: Response) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const at = new Date().toISOString();
  const name = at.replace(/[:.]/g, '-');
  const info = { at, url: url.split('?')[0], status: res.status, response: await res.text() };
  await writeFile(join(dir, `${name}.request.json`), body, { mode: 0o600 });
  await writeFile(join(dir, `${name}.response.json`), JSON.stringify(info, null, 2), { mode: 0o600 });
  const requests = (await readdir(dir)).filter((f) => f.endsWith('.request.json')).sort();
  for (const old of requests.slice(0, -KEEP_REJECTED)) {
    await rm(join(dir, old), { force: true });
    await rm(join(dir, old.replace(/request\.json$/, 'response.json')), { force: true });
  }
}
