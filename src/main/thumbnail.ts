import { createRequire } from 'node:module';
import type * as Electron from 'electron';

const nodeRequire = createRequire(import.meta.url);

/** A small JPEG of a screenshot, for the transcript. */
export function thumbnail(base64: string): string | undefined {
  const electron = nodeRequire('electron') as typeof Electron;
  const image = electron.nativeImage.createFromBuffer(Buffer.from(base64, 'base64'));

  return image.isEmpty()
    ? undefined
    : `data:image/jpeg;base64,${image
        .resize({ width: Math.min(360, image.getSize().width) })
        .toJPEG(70)
        .toString('base64')}`;
}
