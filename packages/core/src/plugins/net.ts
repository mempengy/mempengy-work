/** Downloads for plugins and skills. Tests replace it. */
import { withCallSignal } from '../call-signal';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { copy, theme } from '@mempengy/themes/active';

export interface Net {
  text(url: string, maxBytes: number): Promise<string>;
  download(url: string, dest: string, maxBytes: number): Promise<void>;
}

async function get(fetchFn: typeof fetch, url: string): Promise<Response> {
  const response = await fetchFn(url, {
    redirect: 'follow',
    signal: withCallSignal(AbortSignal.timeout(90_000)),
    headers: { 'user-agent': theme.brand.shortName }
  });
  if (!response.ok) {
    throw new Error(copy.system.plugins.answered(new URL(url).host, response.status));
  }

  return response;
}

/** Reads a body up to a limit; anything larger is refused rather than stored. */
async function limited(response: Response, max: number): Promise<NodeWebStream<Uint8Array>> {
  const len = Number(response.headers.get('content-length') ?? 0);
  if (len > max) {
    throw new Error(copy.system.plugins.tooLargeDownload);
  }

  if (!response.body) {
    throw new Error(copy.system.plugins.empty);
  }

  let seen = 0;

  return response.body.pipeThrough(
    new TransformStream({
      transform(chunk, ctl) {
        seen += chunk.byteLength;
        if (seen > max) {
          ctl.error(new Error(copy.system.plugins.tooLargeDownload));
        } else {
          ctl.enqueue(chunk);
        }
      }
    })
  ) as unknown as NodeWebStream<Uint8Array>; // the same stream; Node's types are the ones that know it can be iterated and piped
}

/** Downloads made with `fetchFn`, for a server that checks what it asks. */
export function netOver(fetchFn: typeof fetch): Net {
  return {
    async text(url, max) {
      const response = await get(fetchFn, url);
      const chunks: Uint8Array[] = [];
      for await (const chunk of await limited(response, max)) {
        chunks.push(chunk);
      }

      return Buffer.concat(chunks).toString('utf8');
    },
    async download(url, dest, max) {
      const response = await get(fetchFn, url);
      await pipeline(Readable.fromWeb(await limited(response, max)), createWriteStream(dest));
    }
  };
}

export const realNet: Net = netOver((input, init) => fetch(input, init));
