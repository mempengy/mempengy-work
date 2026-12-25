import electron from 'electron';

/** A small JPEG of a screenshot, for the transcript. */
export function thumbnail(base64: string): string | undefined {
  const image = electron.nativeImage.createFromBuffer(Buffer.from(base64, 'base64'));

  return image.isEmpty()
    ? undefined
    : `data:image/jpeg;base64,${image
        .resize({ width: Math.min(360, image.getSize().width) })
        .toJPEG(70)
        .toString('base64')}`;
}
