/** Pictures of a page for the model: what is visible, one element, or the whole page. */
import { nativeImage, type NativeImage, type Rectangle, type WebContents } from 'electron';
import type { Send } from './input';

/** The longest side of a screenshot sent to the model. */
const MAX_SHOT = 1568;

export interface Shot {
  /** A JPEG. */
  base64: string;
  width: number;
  height: number;
  /** Whether x and y in it can be clicked. */
  isClickable: boolean;
}

export async function boxOf(send: Send, backendNodeId: number): Promise<Rectangle> {
  await send('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(() => {});
  const { model } = await send<{ model: { border: number[] } }>('DOM.getBoxModel', { backendNodeId });
  const [left, top, right, , , bottom] = model.border;

  return { x: Math.floor(left), y: Math.floor(top), width: Math.ceil(right - left), height: Math.ceil(bottom - top) };
}

/** As far down as a few screens: further would be too small to read. */
async function wholePage(send: Send, width: number, fullHeight: number): Promise<NativeImage> {
  // oxlint-disable-next-line id-denylist -- the field name in the DevTools protocol's reply
  const { data } = await send<{ data: string }>('Page.captureScreenshot', {
    format: 'jpeg',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width, height: Math.min(fullHeight, width * 4), scale: 1 }
  });

  return nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
}

export interface ShotRequest {
  /** One element's box, in the viewport. */
  element?: Rectangle;
  isFullPage?: boolean;
  /** The viewport and the page’s full height, in CSS pixels. */
  width: number;
  height: number;
  fullHeight: number;
}

/** The picture at no more than CSS size, so its pixels are close to the page’s. `scale` is image pixels per CSS pixel. */
export async function takeShot(contents: WebContents, send: Send, { element, isFullPage, width, height, fullHeight }: ShotRequest) {
  const image = isFullPage ? await wholePage(send, width, fullHeight) : await contents.capturePage(element);
  if (image.isEmpty()) {
    throw new Error('The page could not be drawn.');
  }

  const taken = image.getSize();
  const css = element ?? { width, height: isFullPage ? (taken.height * width) / taken.width : height };
  const scale = Math.min(1, MAX_SHOT / Math.max(css.width, css.height));
  const size = { width: Math.round(css.width * scale), height: Math.round(css.height * scale) };
  const shot: Shot = { base64: image.resize(size).toJPEG(80).toString('base64'), ...size, isClickable: !element && !isFullPage };

  return { shot, scale: size.width / css.width };
}
