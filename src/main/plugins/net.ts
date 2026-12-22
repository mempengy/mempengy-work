/** Downloads for plugins and skills. Tests replace it. */
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { copy, theme } from '../../themes/active';

export interface Net {
  text(url: string, maxBytes: number): Promise<string>;
  download(url: string, dest: string, maxBytes: number): Promise<void>;
}

async function get(url: string): Promise<Response> {
  const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(90_000), headers: { 'user-agent': theme.brand.shortName } });
  if (!r.ok) {
    throw new Error(copy.system.plugins.answered(new URL(url).host, r.status));
  }

  return r;
}

/** Reads a body up to a limit; anything larger is refused rather than stored. */
async function limited(r: Response, max: number): Promise<NodeWebStream<Uint8Array>> {
  const len = Number(r.headers.get('content-length') ?? 0);
  if (len > max) {
    throw new Error(copy.system.plugins.tooLargeDownload);
  }

  if (!r.body) {
    throw new Error(copy.system.plugins.empty);
  }

  let seen = 0;

  return r.body.pipeThrough(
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

export const realNet: Net = {
  async text(url, max) {
    const r = await get(url);
    const chunks: Uint8Array[] = [];
    for await (const c of await limited(r, max)) {
      chunks.push(c);
    }

    return Buffer.concat(chunks).toString('utf8');
  },
  async download(url, dest, max) {
    const r = await get(url);
    await pipeline(Readable.fromWeb(await limited(r, max)), createWriteStream(dest));
  }
};
